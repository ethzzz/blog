import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
const url = new URL(process.argv[2] || "http://127.0.0.1:8797/");
assert.ok(url.pathname.endsWith("/"));
const workspace = randomUUID();
async function req(
  path,
  source = "mall",
  body = undefined,
  code = 200,
  owner = workspace,
  key = process.env.BI_ACCESS_KEY || "",
) {
  const r = await fetch(new URL("api/" + path + "?source=" + source, url), {
    headers: {
      "Content-Type": "application/json",
      "X-Workspace": owner,
      "X-Access-Key": key,
    },
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(50000),
  });
  const data = await r.text();
  assert.equal(r.status, code, path + " " + data.slice(0, 180));
  if (code !== 200) return;
  if (!body) return JSON.parse(data);
  assert.match(r.headers.get("content-type"), /event-stream/);
  assert.match(data, /event:progress/);
  const payload = data.match(/event:result\r?\ndata:(.+)/);
  if (payload) return JSON.parse(payload[1]);
  assert.match(data, /event:problem/);
  return null;
}
const ask = (question, parent) => req("ask", "mall", { question, parent });
const health = await req("health");
if (health.live) {
  assert.equal(
    process.env.MOCK_TEST,
    "yes",
    "模拟测试只应在 tests/mock.yaml 实例运行",
  );
  await req("catalog", "mall", undefined, 401, workspace, "");
  const reply = await ask("MOCK_REPAIR");
  assert.equal(reply.report.plan.metric, "net");
  assert.equal(reply.report.plan.days, 7);
  assert.equal(await ask("MOCK_INVALID"), null);
  console.log("PASS 私有入口、模型调用、一次纠错、拒绝越界计划");
  process.exit(0);
}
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
console.log("PASS SSE、地区与城市分解、追问、边界、历史回查与工作区隔离");
