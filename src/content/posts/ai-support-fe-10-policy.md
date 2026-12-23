---
title: "前端 10 · 管理商品、服务知识和可执行的售后期限"
published: 2026-12-23T21:22:00+08:00
description: "用统一表单提交不同运营命令，验证商品描述、检索内容和规则字段各自的生效位置。"
tags: [项目实战, AI全栈, React, TypeScript]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

运营把帮助文案里的「七天」改成「十四天」后，买家还是无法申请。原因往往是只改了解释文字。项目把商品资料、一般问答和影响业务判断的配置分到三处，让修改有明确的验证方法。

## 编辑商品与知识

在商品管理中，edit 接收 product 命令、SKU、标题和说明，规格与订单金额保持原值。消费者再次点商品咨询，就能看到更新后的描述。知识库则独立查询文章，切到对应页面时才请求。

```tsx
const kb = useQuery({
  queryKey: ["articles", "admin"],
  queryFn: () => api<Article[]>("articles", "admin", "B01"),
  enabled: tab === 4,
});
```

```tsx
<Button
  onClick={() =>
    edit({
      op: "article",
      id: k.id,
      title: k.title,
      text: k.content,
    })
  }
>
  编辑知识
</Button>
```

编辑时带文章标识，新建时省略标识。后端会重算特征。保存后使文章缓存失效，回买家端提一个接近标题的问题。若验证发票内容，使用「电子发票怎么开」，避免同时问物流触发更高优先级的订单查询。

## 把可执行规则与补充说明一起提交

```tsx
<h3>售后规则</h3>
<label>
  下单后{" "}
  <InputNumber
    value={days}
    min={1}
    max={30}
    precision={0}
    onChange={(v) => windowDays(v || 1)}
  />{" "}
  天内可申请
</label>
<p>按样本日 2026-12-22 计算，包含最后一天。修改仅影响新申请。</p>
<Input.TextArea
  rows={4}
  maxLength={300}
  value={policy}
  onChange={(e) => rule(e.target.value)}
/>
<Button
  className="mt-4"
  type="primary"
  loading={busy}
  onClick={() =>
    submit({ op: "settings", value: days, enabled, text: policy })
  }
>
  保存设置
</Button>
```

天数是 1 到 30 的整数，从固定样本日计算。文字可写明确认流程。服务端模型开关只在 health.live 为真时可操作。管理页只接收模型名和可用状态，网关口令保留在服务进程。

## 用超期订单验收

选林夏的咖啡 QJ21827，12 月 9 日下单，距业务日 13 天。先保持七天，只改说明并保存，应仍显示超期。把数字改成 13 后重新打开弹窗，输入原因应能提交。恢复七天后，已进入待审的记录仍可处理。这个实验可以及时发现界面提示、服务端规则和历史申请之间的差异。

---

[上一篇](/blog/posts/ai-support-fe-09-admin/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-ops-01-docker/)
