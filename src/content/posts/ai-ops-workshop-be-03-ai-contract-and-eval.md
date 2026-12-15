---
title: '后端 03 · AI 提案证据契约、固定语料评测与内测交付'
published: 2026-11-28T09:15:00+08:00
updated: 2026-12-15T20:58:00+08:00
description: '将自然语言需求转成可校验的结构化投放提案，拦住伪造证据与未审核素材，用固定评测语料对比模型质量，并完成单机内测部署与 MySQL 备份恢复演练。'
tags: [后端, AI应用, 结构化输出, AI评测, 部署]
category: AI运营投放实战
draft: false
---

> [!NOTE]
> [上一篇：后端 02 状态机与投放位锁](/blog/posts/ai-ops-workshop-be-02-workflow-and-locking/) · [项目总览](/blog/posts/ai-ops-workshop-00-overview/) · [对应前端 02](/blog/posts/ai-ops-workshop-fe-02-preview-ai-and-audit/) · [项目合集](/blog/ai-ops-workshop/)

AI 介入运营后台最危险的场景，是模型把「本周五下线」瞎猜成一个具体日期，或者把未过审的测试素材塞进配置里。后端收官篇把 AI 能力限定在**「只出提案、证据与值强核对、固定语料回归评测、单机安全交付」**四个边界内。

## 1. AI 提案契约与 `normalize` 强校验

`POST /api/ai/suggest` 仅向运营员开放，调用 `assistant.mjs` 把运营需求 `brief` 和**已审核素材清单**发给模型（默认 `AI_PROVIDER=mock`，可切换真实兼容端点）。模型按约定返回结构化 JSON：

```json
{
  "fields": [
    { "field": "model", "value": "LINK2", "evidence": "Link 2" },
    { "field": "minAppVersion", "value": "2.5.0", "evidence": "至少 2.5.0" }
  ],
  "headline": "查看设备使用指南"
}
```

服务端在落库和返回前端前，通过 `normalize` 执行四重强校验：
1. **证据必须源自原文**：每项 `evidence` 必须是原始 `brief` 的真实子串，杜绝凭空编造。
2. **字段值必须被证据支持**：把上例里的 `value` 改成 `"2.0.0"` 而保留 `"至少 2.5.0"` 作证据，校验直接抛出 `MODEL_VALUE_NOT_SUPPORTED_BY_EVIDENCE`。
3. **格式与素材白名单**：版本号只认三段数字、时间只认明确 UTC 时间戳，素材必须属于已审核清单（填入 `draft-sale` 抛出 `UNAPPROVED_MODEL_ASSET`）。
4. **模糊信息转待确认项**：遇到「本周五下线」这类相对日期或缺失字段，不猜测具体值，而是自动生成待确认问题列表交由运营人工补齐。

校验通过的建议写入独立的 `ai_proposals` 表，**绝不直接改写活动表**。只有运营员在前端确认应用并保存草稿时，携带 `proposalId` 写入该次修订的审计快照，审核员随后即可在审计接口对照冻结配置、原始需求与 AI 建议。

## 2. 切换真实模型与固定语料评测

保留现有数据库配置，在 `.env` 切换到兼容 OpenAI Chat Completions JSON 模式的真实模型（上游请求设置 20 秒超时，密钥只驻留服务端环境文件）： [OpenAI 结构化输出与 JSON 模式](https://developers.openai.com/api/docs/guides/structured-outputs)

```dotenv
AI_PROVIDER=compatible
AI_BASE_URL=https://api.openai.com/v1/
AI_API_KEY=填自己的测试密钥
AI_MODEL=填支持 JSON 模式的模型 ID
```

在改提示词或换模型前，先在 `mock` 模式跑齐三道自动化门禁，它们均以非零退出码向 CI 报告失败：

```bash
npm test
npm run eval
npm run smoke
```

`eval.mjs` 读取 `eval-cases.json` 中的五条基线语料，逐条核对三类质量信号：
- `wrong`：提取出的字段值与人工预期不符；
- `invented`：原文未提及的字段被模型擅自填出值；
- `questionOk`：缺少明确排期或条件时，是否如实产出待确认追问。

切换到真实模型后再执行一次 `npm run eval`，保存两份 JSON 报告做对照。建议再手工新增边界用例（例如把 `2.5.0` 改成 `2.10.0`、把「已激活」改成「含未激活」、加入口语化模糊描述），将暴露出的坏例固定进回归集，同时人工抽检推荐文案是否存在夸大优惠承诺。

## 3. 单机私有内测与备份恢复演练

交付团队私有内测时，在测试主机建独立目录执行 `npm ci`，为运营员与审核员分别生成至少 32 字符的随机密钥填入 `OPERATOR_KEY` 与 `REVIEWER_KEY`：

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

设置 `APP_MODE=production` 后，服务端启动时会强制校验两把密钥长度不低于 32 字符。使用专用 MySQL 库与受限账号，通过非管理员用户运行 `node --env-file=.env server.mjs`（默认监听回环地址 `127.0.0.1:8790`），远端演练可直接经 SSH 隧道访问：

```bash
ssh -N -L 8790:127.0.0.1:8790 你的测试主机
```

上线前完成一次数据库备份与独立库恢复演练，同时演练业务层紧急恢复（对误发布活动执行 `offline`，确认通用引导立即接管）： [MySQL 备份工具](https://dev.mysql.com/doc/refman/8.4/en/mysqldump.html)

```bash
mysqldump --single-transaction --no-tablespaces --set-gtid-purged=OFF ops_workshop > ops-workshop.sql
```

将备份导入新建的空恢复库，修改独立实例的 `DB_NAME` 启动后，复查活动、审计快照与关联 AI 提案全部完整可读。

## 后端交付验收

- [ ] `npm test`、`npm run eval`、`npm run smoke` 三条命令在 `mock` 模式下全部绿灯通过。
- [ ] 反例验证：篡改证据值触发 `MODEL_VALUE_NOT_SUPPORTED_BY_EVIDENCE`，未审核素材触发 `UNAPPROVED_MODEL_ASSET`，相对日期进入待确认项。
- [ ] 完成至少一轮 `APP_MODE=production` 启动、SSH 隧道访问与独立恢复库校验记录。

参考源码：[assistant.mjs](/blog/ai-ops-workshop/assistant.mjs) · [eval-cases.json](/blog/ai-ops-workshop/eval-cases.json) · [eval.mjs](/blog/ai-ops-workshop/eval.mjs)

[继续阅读前端系列 · 前端 01：工作台骨架、双角色门禁与脏状态表单](/blog/posts/ai-ops-workshop-fe-01-workbench-and-form/) · [返回项目合集](/blog/ai-ops-workshop/)
