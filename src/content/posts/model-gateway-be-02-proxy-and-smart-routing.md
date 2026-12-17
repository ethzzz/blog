---
title: '后端 02 · 多协议代理、SSE 透传、故障冷却与智能自动调度'
published: 2026-12-17T13:25:00+08:00
description: '拆解模型网关核心转发管线：统一适配 OpenAI 与 Anthropic 协议、安全边界内的首包前故障切换、主备/轮询冷却状态机，以及基于 24 小时生产样本的智能自动调度与决策留痕。'
tags: [后端, 模型网关, SSE, 路由调度, 高可用, AI应用]
category: 模型网关实战
draft: false
---

> [!NOTE]
> [上一篇：后端 01 底座与安全](/blog/posts/model-gateway-be-01-foundation-and-auth/) · [下一篇：后端 03 限流、成本与审计](/blog/posts/model-gateway-be-03-quota-cost-and-audit/) · [对应前端 02](/blog/posts/model-gateway-fe-02-routing-cost-and-audit-ui/) · [项目合集](/blog/model-gateway/)

转发管线是模型网关的心脏。每一笔 `/v1/*` 请求都要在毫秒级完成：**校验别名与协议匹配 → 执行限流预算钩子 → 计算候选上游顺序 → 发起上游转发或 SSE 透传 → 遇可重试故障时安全切换备选 → 采集 TTFT、Token 用量与调度决策落盘**。

### 代理层文件地图

| 文件 | 职责 |
| --- | --- |
| `server/proxy/pipeline.ts` | 核心转发编排、重试边界控制、错误归类、调用与监控落盘 |
| `server/proxy/adapters/` | OpenAI（Chat / Responses / Embeddings）与 Anthropic Messages 协议适配器 |
| `server/proxy/sse.ts` | 上游流式分块转发、首字延迟（TTFT）与流尾用量提取、客户端断连中止 |
| `server/proxy/health.ts` | 进程内上游失败计数、冷却窗口管理与池内轮询游标（生产与调试隔离） |
| `server/proxy/smart-routing.ts`、`server/route-preview.ts` | 智能排序编排与前后端共用的纯函数排序规则 |

## 1. 协议解耦与接口防错配

一个模型别名在创建时就固定绑定一种接口协议（`chat/completions`、`responses`、`embeddings` 或 `messages`），对应主上游及最多 5 个有序备用上游。

`proxyModel()` 在触达任何上游前先过三道校验：
1. **权限与别名解析**：`store.resolveRoute(alias, project)` 核对当前项目是否获准访问该别名；
2. **协议严格匹配**：如果把绑在 `messages` 的别名错打到 `/v1/chat/completions`，直接返回 `400 model_endpoint_mismatch` 并指明正确端点；`embeddings` 传入 `stream: true` 也当场拦截；
3. **调试态乐观路由锁**：前端调试台可附带 `expectedTargets`（发起请求时看到的供应商与模型列表），若后台路由刚被别人改过，服务端立刻返回 `409 debug_route_changed` 阻止错打上游。

随后通过 `resolveAdapter(provider)` 分发给对应协议适配器，自动注入该供应商解密后的 API Key（Anthropic 支持 `x-api-key` 与 `Bearer` 兼容）与自定义上游请求头（如 `HTTP-Referer`、`X-Title`、`anthropic-beta`），并将请求体里的业务别名改写为该候选目标的真实 `upstreamModel`。

## 2. 首包前安全重试边界与 SSE 透传

流式代理最容易踩的坑是「上游已经吐了一半数据然后断开，网关擅自重试把第二份回答拼在后面」。`pipeline.ts` 立了一条硬红线：

```ts
const NON_RETRYABLE_CODES = new Set(["upstream_invalid_request"]);

function isRetryableFailure(failure: HttpError, response: ServerResponse) {
  if (response.headersSent) return false;
  return !NON_RETRYABLE_CODES.has(failure.code);
}
```

两条判据清晰明了：
- **响应头一旦发给客户端（`response.headersSent === true`），永不重试**：流式首包已经送出后发生中途断流，只能如实结束并记录错误，绝不拼接脏流。
- **参数错误不重试**：上游返回 400 类业务参数错误（`upstream_invalid_request`）说明请求本身有问题，切到备用上游同样会失败，直接透出错误；只有 `429`、5xx、超时或连接故障才在首包前自动切换到下一个候选目标，并在响应头打上 `X-Gateway-Fallback: 1`。

在 `sse.ts` 流式转发期间，网关边透传边做两件轻量观测：
- 从发送请求到收到首段可见文本或工具调用片段计时，算出真实的 **TTFT（Time To First Token）**；
- 在不破坏原始流格式的前提下解析流末的 usage 事件（区分输入/输出 Token），用于后续计费和项目配额记账；若客户端提前断开连接，立即触发 `AbortSignal` 取消上游请求避免白烧 Token。

## 3. 三类调度策略与独立冷却隔离

网关提供「主备优先（`priority`）」「池内轮询（`round_robin`）」「智能自动调度（`availability` / `latency` / `cost`）」三类策略，且**生产流量与调试台分别维护独立的冷却表和轮询游标**，避免在调试台测坏一个模型把生产路由也打进冷却：

- **故障冷却（`health.ts`）**：连续出现可重试失败、或遇到 `429`（立即触发）时，该 `(providerId, upstreamModel)` 节点进入短暂冷却窗口；冷却中的目标自动排到未冷却目标之后，直到冷却到期自然恢复探测。
- **池内轮询**：健康的候选目标按顺序轮流承接请求，正常轮询不计为故障切换（`fallback = 0`），只有单次请求内发生失败重试才计入切换。

## 4. 前后端共用纯函数的智能自动调度

智能路由很容易写成一个「谁也不知道为什么今天突然切去 B 供应商」的黑盒。模型网关用两招把它做透明：

1. **核心排序收进零副作用纯函数 `server/route-preview.ts`**：后端实时调度（`smartOrder`）和前端管理台的「策略预览」调用的是**完全同一份函数 `previewRoute()`**，规则一目了然：
   - 样本门槛：基于近 24 小时最多 50,000 条生产尝试（按需刷新、缓存 30 秒），候选必须满足**未冷却**、**有效尝试 ≥ 20 次**、**可用率 ≥ 95%** 且存在成功请求的 P95 延迟；
   - 排序打破平局规则：
     - `availability`（可用率优先）：可用率降序 → P95 升序；
     - `latency`（低延迟优先）：P95 升序 → 可用率降序；
     - `cost`（低成本优先）：固定按输入 1000 / 输出 500 Token（向量接口输出为 0）估算单次成本升序 → 可用率降序 → P95 升序，缺单价的目标自动排除；
   - **Fail-open 回退**：如果没有任何候选达标，或监控查询异常，自动退回原主备顺序，绝不因调度模块拖垮主代理。

2. **每次智能调度生成可读决策轨迹**：`smartOrder` 把样本时间戳、候选排名、被排除原因（如「冷却中」「样本不足」「可用率偏低」「缺少单价」）拼成结构化文本随调用记录入库，在管理台「调用记录 → 调度决策」即可逐条复盘。

## 验收

- [ ] 分别通过 OpenAI SDK（`/v1/chat/completions`、`/v1/responses`、`/v1/embeddings`）与 Anthropic SDK（`/v1/messages`）调用同一网关，非流式与 SSE 流式均正常返回。
- [ ] 模拟主上游返回 429 或 503，验证响应在首包前自动切换到备选并返回 `X-Gateway-Fallback: 1`；模拟 400 参数错误验证不触发无意义重试。
- [ ] 模拟流式输出中途上游断开，验证不会拼接第二份响应。
- [ ] 构造满足与不满足 20 次样本 / 95% 可用率门槛的测试数据，验证智能路由按目标正确排序、不达标时回退主备顺序并在调用记录留存完整决策轨迹。

[下一篇 · 后端 03：滑动窗口限流、成本预算拦截、同事务审计与无密钥拓扑](/blog/posts/model-gateway-be-03-quota-cost-and-audit/)
