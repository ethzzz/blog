---
title: '后端 03 · 评测基线、配额限流、可观测与生产发布回滚'
published: 2026-11-27T09:10:00+08:00
updated: 2026-12-15T21:00:00+08:00
description: '完成知识库助手后端第 5 阶段：用独立评测库建回归门禁，实现 MySQL 同事务分钟/日配额与请求 ID 脱敏日志，并打通 Nginx SSE 反代、备份恢复与版本回滚演练。'
tags: [后端, AI应用, AI评测, 网关, 部署, 安全]
category: AI应用开发学习路线
draft: false
---

> [!NOTE]
> [上一篇：后端 02 Agent、MCP 与多模态](/blog/posts/ai-app-workshop-be-02-agent-mcp-media/) · [工作坊总览](/blog/posts/ai-app-workshop-00-overview/) · [对应前端 02](/blog/posts/ai-app-workshop-fe-02-rag-agent-media-ops/) · [毕业验收](/blog/posts/ai-app-roadmap-13-project-ai-app/)

把功能跑通只是演示版，能放进团队内测靠四道后端防线：**可复跑的独立评测集、防刷与控成本的事务配额、按请求 ID 可定位且不泄密的日志、以及不缓冲 SSE 且可回滚的生产部署**。

### 后端文件地图

| 文件 | 职责 |
| --- | --- |
| `eval-cases.json`、`evaluate.mjs` | 固定评测样本、指标统计（通过率/引用命中率/拒答准确率/平均耗时）与失败非零退出码 |
| `ops.mjs` | 分钟级与 UTC 日配额事务扣减、耗时与 token 统计、用户反馈持久化 |
| `config.env.example` | 生产模式配置模板（`APP_MODE=production`、`APP_USERS`、模型与 SSL 数据库配置） |
| `server.mjs`、`smoke.mjs` | `X-Request-Id` 贯穿全链路与全 5 阶段冒烟测试 |

## 1. 独立评测库与可复跑质量门禁

升级到第 5 阶段，新建 `eval.env` 写入 `DB_NAME=kb_workshop_eval`，用独立评测库启动服务，防止日常演示文档干扰召回分数：

```bash
node setup.mjs 5
node --env-file=.env --env-file=eval.env server.mjs 5
```

另开终端执行回归评测与全量冒烟：

```bash
node evaluate.mjs
node --env-file=.env smoke.mjs 5
```

`evaluate.mjs` 自动导入测试文档，依次验证「发布流程」「负责人」「库外拒答」与「跨用户隔离」四条基线，跑完自动清理文档。如修改了端口或密钥，可配置 `EVAL_ORIGIN`、`EVAL_KEY` 与 `EVAL_OTHER_KEY`。

质量调优遵守两条纪律：
- **一次只改一个变量**：把第 2 阶段积累的同义改写、缺证据和易误召回样本补进 `eval-cases.json`，每次只调整分块、召回阈值或 Prompt 中的一项，对比通过率、期望引用命中率、拒答准确率与平均耗时。
- **区分自动门禁与人工抽检**：CI 用确定性 `mock` 守住逻辑回归（配 `smoke.mjs 5`）；发版前再用真实模型复跑独立测试集，人工抽查引用是否真的支撑结论、视觉/转写与函数调用是否退化。

## 2. 同事务配额限流、反馈归属与脱敏日志

`ops.mjs` 把成本控制和排障证据直接焊进请求入口：

1. **分钟与 UTC 日配额原子扣减**：请求进入模型调用前，MySQL 在同一个事务里锁住当前用户行、核对并占用额度。超过 `REQUESTS_PER_MINUTE` 返回 `429 RATE_LIMIT`，超过 `REQUESTS_PER_DAY` 返回 `429 DAILY_REQUEST_LIMIT`，**直接拦截在访问上游模型之前**。失败和中途取消的请求同样计入次数，避免刷取消绕过限流。
2. **区分请求配额与真实账单**：日志记录每条请求的路径、结果、耗时与上游回传的 token（缺失用量时通过 `usageSamples` 标记区分）。请求数限流不等同于费用封顶，仍需在模型供应商侧设独立预算，并严禁在流式停止后自动重放整轮请求。
3. **请求 ID 与脱敏红线**：每个响应都带 `X-Request-Id` 并在服务端控制台输出结构化日志，但**绝不打印访问密钥、文档原文或完整消息正文**。`POST /api/feedback` 校验请求 ID 必须归属当前登录用户，Bob 给 Alice 的请求打分直接返回 `404`。

## 3. 单实例生产配置与 Nginx SSE 反代

在测试机复制源码执行 `npm ci`，把 `config.env.example` 复制为 `.env`，为每位测试成员生成独立随机访问密钥写入 `APP_USERS` JSON，并限制 `.env` 仅运行账号可读：

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
node --env-file=.env server.mjs 5
```

设置 `APP_MODE=production` 后，服务端会强制检查自定义密钥与阶段配置，禁止带着默认练习密钥上线。数据库使用专用库与最小权限账号，跨机连接配置 `DB_SSL_CA_FILE`。

Nginx 反代到 `127.0.0.1:8787` 时，**必须关掉代理缓冲和 gzip 压缩**，否则 SSE 会被攒到整轮结束才一次性吐出： [Nginx 代理配置](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_buffering)

```nginx
location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_read_timeout 40s;
    client_max_body_size 2m;
    gzip off;
}
```

## 4. 备份恢复与版本回滚演练

上线前在测试环境走一遍冷恢复与回滚流程： [MySQL 备份工具](https://dev.mysql.com/doc/refman/8.4/en/mysqldump.html)

```bash
mysqldump -h 127.0.0.1 -P 3306 -u workshop -p --single-transaction --no-tablespaces --set-gtid-purged=OFF --result-file=kb-workshop.sql kb_workshop
mysql -h 127.0.0.1 -P 3306 -u workshop -p kb_workshop_restore -e "SOURCE kb-workshop.sql"
```

将应用的 `DB_NAME` 切到 `kb_workshop_restore` 重启，验证导入过的合成文档与会话记录完整可读；回滚应用源码前先确认表结构向后兼容，确保出问题时能按演练步骤切回上一版。

## 后端交付验收

- [ ] `node evaluate.mjs` 与 `node --env-file=.env smoke.mjs 5` 全部通过并保留输出报告。
- [ ] 把 `REQUESTS_PER_MINUTE` 设为 `2`，连续 3 次问答第 3 次稳定命中 `429 RATE_LIMIT` 且不打上游。
- [ ] HTTPS 反代下 `curl -N` 实测 `/api/chat` 逐帧到达，而非结束时整段输出。
- [ ] 通过 `X-Request-Id` 能定位日志，日志不含密钥或原文，并完成一次 `mysqldump` 恢复与回滚记录。

参考实现：[ops.mjs](/blog/ai-app-workshop/ops.mjs) · [evaluate.mjs](/blog/ai-app-workshop/evaluate.mjs) · [eval-cases.json](/blog/ai-app-workshop/eval-cases.json) · [运行配置模板](/blog/ai-app-workshop/config.env.example)

延伸阅读：[产品化](/blog/posts/ai-app-roadmap-09-product-integration/) · [评估方法](/blog/posts/ai-app-roadmap-10-eval-and-quality/) · [网关与用量](/blog/posts/ai-app-roadmap-11-gateway-and-infra/) · [安全与合规](/blog/posts/ai-app-roadmap-12-security-and-compliance/)

[继续阅读前端系列 · 前端 01：工作台外壳、SSE 增量解码与可中断会话状态](/blog/posts/ai-app-workshop-fe-01-shell-and-streaming/)
