---
title: "00 · 05 AI 电商智能客服平台，从一副耳机的售后开始"
published: 2026-12-23T21:00:00+08:00
description: "用同一笔订单串起消费者、客服与运营，先完成一次三端演练，再沿着真实请求拆解前后端。"
tags: [项目实战, AI全栈, Java, React, Docker]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

林夏下单三天了，耳机还在上海转运中心。她先问「今天能到吗」，随后说「颜色选错了，能退吗」。机器人能查到最近一次扫描，却无法保证派送时间。第二句话也只是咨询。真正创建申请之前，还差一次带有商品、金额和原因的确认。

## 先把店铺放到本机

解压源码，进入 `ai-support`，准备 Docker Compose v2。首次构建需要联网，镜像内会执行前端类型检查、打包和 Java 单元测试。

```bash
docker compose up -d --build --wait
docker compose ps
curl http://127.0.0.1:8798/api/health
```

打开 `http://127.0.0.1:8798/`。返回的 `live` 为 false 时可以完整演练查单、知识检索、人工和售后。想走模型工具调用，请读[后端第七篇](/blog/posts/ai-support-be-07-model/)。公开体验使用虚构数据，请勿输入真实地址或账号。

## 在同一个浏览器里打开三端

| 标签页 | 执行动作 | 应该观察到什么 |
| --- | --- | --- |
| [消费者](https://haolo.cloud/ai-support/#buyer) | 选择林夏的 QJ23454，查物流、咨询退款、转人工 | 最近节点是上海，售后仍未申请 |
| [客服](https://haolo.cloud/ai-support/#agent) | 搜订单号，接管、生成建议、编辑发送，另存备注 | 买家只看到正式回复 |
| 消费者 | 申请退款，填写「颜色选错」，确认 ¥829.23 | 两个处理端都能看到待审核 |
| [管理员](https://haolo.cloud/ai-support/#admin) | 售后审核中按单号搜索并通过 | 处理完成后买家可以打分 |

新工作区已有一笔其他买家的待审申请。操作前核对单号。只有同源标签页共享本地工作区，浏览器的不同用户配置能独立复演。

## 沿着一条请求阅读源码

前端从 `ui/src/Chat.tsx` 的提交函数出发，经过 `api.ts` 将买家消息送进 Java 的 `Api.chat`。SSE 传进度，MySQL 保存对话。Spring AI 可调用两个只读工具，知识库由 pgvector 检索。另一端收到 WebSocket 刷新信号后重新读取自己有权查看的内容。

批准退款走另一条路径。`Desk.review` 进入处理中，`Store.decide` 在同一事务登记任务。RabbitMQ 消费者完成模拟到账。即使省略所有模型配置，这条资金状态链仍然成立。项目没有连接真实支付、物流或发票系统。

## 选一条学习路线

从[后端造数](/blog/posts/ai-support-be-01-data/)开始，可以练习从数据建模到并发验收。想先改界面，保留 Docker 后端，从[前端入口](/blog/posts/ai-support-fe-01-shell/)启动 Vite。最后用[上线检查](/blog/posts/ai-support-ops-02-check/)确认代理后的长连接与本地一致。

---

[回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-be-01-data/)
