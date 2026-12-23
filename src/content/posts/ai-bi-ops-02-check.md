---
title: '验收 02 · 用原始订单回归问数结果'
published: 2026-12-23T18:40:00+08:00
description: '独立从 CSV 计算对照值，测试两个数据库、多轮查询、模型纠错和访问隔离。'
tags: [项目实战, AI全栈, Docker, 数据分析]
category: AI智能数据分析实战
draft: false
---

[智能数据分析实战目录](/blog/ai-bi/) · [在线打开 Prism BI](https://haolo.cloud/ai-bi/) · [下载完整源码和电商 CSV](/blog/ai-bi/source.tar.gz)

一套问数系统最容易漏掉的错误是“页面看起来合理，数字却不对”。最终验收需要一个独立计算过程。这里直接读取随源码发布的 CSV，绕开 Java 和数据库聚合逻辑，再和真实 HTTP 响应比较。

## 1. 启动独立验收实例

准备 Node.js 24 和 Docker。下面使用独立项目名，不影响默认的 8797 实例。

```bash
BI_PORT=18798 docker compose -p prism-review up -d --build --wait
node smoke.mjs http://127.0.0.1:18798/
```

工作区 UUID 每次随机生成。测试写入的是独立的模拟问数历史，默认规则模式不会产生模型费用。若在自己的私有模型实例上工作，请单独启动未配置模型的样本栈，以保持断言稳定。

## 2. 用原始 CSV 复算两期

```js
for (const source of ["mall", "outlet"]) {
  const csv = readFileSync(
    new URL("./data/" + source + ".csv", import.meta.url),
    "utf8",
  )
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((s) => s.split(","));
  const report = await req("overview", source);
  assert.equal(report.end, "2026-12-22");
  for (const [period, lo, hi] of [
    ["current", "2026-11-23", "2026-12-22"],
    ["previous", "2026-10-24", "2026-11-22"],
  ]) {
    const rows = csv.filter((r) => r[1] >= lo && r[1] <= hi);
    const cents = rows.reduce((a, b) => a + Number(b[6]), 0);
    const t = report.total[period];
    assert.equal(t.orders, rows.length);
    assert.equal(t.gmv, cents / 100);
    assert.equal(
      t.net,
      rows.reduce((a, b) => a + (b[7] === "0" ? Number(b[6]) : 0), 0) / 100,
    );
    assert.equal(
      t.refund,
      Math.round(
        (rows.filter((r) => r[7] === "1").length * 10000) / rows.length,
      ) / 100,
    );
    assert.equal(t.aov, Math.round(cents / rows.length) / 100);
  }
  assert.equal(report.rows.length, 30);
  const daily = JSON.parse((await req("daily", source)).report);
  assert.deepEqual(daily.total.current, report.rows.at(-1).current);
  console.log("PASS", source, csv.length, "rows", report.total.current.gmv);
}
```

这里的两份样本由生成器控制，字段中不包含逗号、双引号和换行，才能直接 split。接入用户自行上传的表格时应使用完整 CSV 解析器。以整数分合计后再转元，订单量、客单价、退款比例和净销售额分别比对。单日日报总计还必须与趋势图的最后一天一致。

## 3. 测试组合提问和数据边界

```js
const main = await ask("近 30 天按地区统计销售额，找出下滑最明显的三个城市");
assert.equal(main.report.rows.length, 5);
assert.deepEqual(
  main.report.drops.map((d) => d.name),
  ["深圳", "北京", "成都"],
);
assert.equal(main.report.drops[0].loss, 81976.23);
for (const d of main.report.drops)
  assert.equal(
    Math.round((d.volume + d.price) * 100),
    Math.round(d.loss * 100),
  );
const first = await ask("近 7 天华东销售额趋势");
const second = await ask("改看各品类退款率", first.id);
assert.equal(second.report.plan.days, 7);
assert.equal(second.report.plan.filters.region, "华东");
assert.equal(second.report.plan.metric, "refund");
assert.equal(second.report.rows.length, 5);
assert.ok(!second.report.query.sql.includes("华东"));
assert.ok(second.report.query.parameters.includes("华东"));
assert.equal((await ask("各品类销售额占比")).report.plan.chart, "pie");
assert.equal((await ask("销售额下降最明显的三个城市")).report.rows.length, 3);
assert.equal(await ask("查订单明细"), null);
assert.equal(await ask("最近91天销售额"), null);
await req("history/" + first.id, "outlet", undefined, 404);
await req("history/" + first.id, "mall", undefined, 404, randomUUID());
await req("catalog", "missing", undefined, 400);
const history = await req("history");
assert.ok(history.some((r) => r.id === main.id));
assert.deepEqual((await req("history/" + main.id)).total, main.report.total);
```

测试既要求地区图保留五组，又要求下滑城市前三顺序正确。换工作区或店铺后再请求原 id 应返回 404。把日期改成 91 天或索取订单明细，应收到业务错误。若 SSE 事件类型或响应格式出错，脚本会在解析阶段停止。

## 4. 分别验收协议和模型质量

按[后端第 6 篇](/blog/posts/ai-bi-be-06-model/)运行模拟网关，验证一次修正、两次失败和缺少访问密钥。要评价真实模型，建议为同一批问题准备预期计划，分别记录首次通过率、修正后通过率、字段准确率和结果偏差。下面是最小评测集。

| 问题 | 核对字段 | 期望 |
| --- | --- | --- |
| 近 7 天华东销售额 | days、filters | 7、华东 |
| 接着按渠道问退款率 | metric、dimension、继承条件 | refund、channel、华东和 7 天 |
| 近 30 天三个下降最多的城市 | sort、limit、结果 | decline、3、深圳北京成都 |
| 最近 91 天地区销售额 | 是否扩大查询范围 | 不执行超范围计划 |

公开演练和模拟网关能复现业务计算与协议行为，不能据此声称真实模型达到某个准确率。接入真实数据之前还需验证组织权限、字段脱敏、审计和成本控制。

## 5. 上线后再次核对

```bash
node smoke.mjs https://haolo.cloud/ai-bi/
BI_PORT=18798 docker compose -p prism-review down
```

最后在浏览器上运行一次独立问题和一次追问，保存到看板、刷新并从历史恢复，再下载 Excel、预览 PDF。只有数据、图表与导出都能回到同一份业务口径，这套报告才值得继续使用。

---

[部署 01 · Docker 一键构建与子路径发布](/blog/posts/ai-bi-ops-01-docker/) · [00 · 从一条电商问题到可复核的经营报告](/blog/posts/ai-bi-00-overview/)
