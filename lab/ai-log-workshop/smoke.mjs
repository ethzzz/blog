import assert from "node:assert/strict";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:8794/");

async function call(path, question) {
  return fetch(new URL(path, base), question === undefined ? undefined : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question }),
  });
}

async function investigate(question) {
  const response = await call("api/investigations", question);
  assert.equal(response.status, 200, await response.clone().text());
  const report = await response.json();
  const ids = new Set(report.logs.map((entry) => entry.id));
  assert.ok(report.finding.evidenceIds.every((id) => ids.has(id)));
  return report;
}

assert.ok(base.pathname.endsWith("/"), "工作台地址须以 / 结尾");
assert.deepEqual(await (await call("api/health")).json(), { status: "ok" });
assert.equal((await (await call("api/metadata")).json()).mode, "demo");

const page = await (await call("")).text();
assert.match(page, /AI 日志排障工作台/);
const asset = page.match(/src="(\.\/assets\/[^"]+\.js)"/)?.[1];
assert.ok(asset, "页面应引用相对路径的 JS 产物");
const js = await call(asset);
assert.equal(js.status, 200);
assert.match(js.headers.get("content-type") ?? "", /javascript/);

const timeout = await investigate("最近 30 分钟，创建订单接口为什么返回 502？");
assert.equal(timeout.finding.status, "likely");
assert.equal(timeout.steps[0].query.service, "gateway");
assert.equal(timeout.steps[1].query.traceId, "demo-order-502");
assert.ok(timeout.logs.some((entry) => entry.code === "INVENTORY_TIMEOUT"));
assert.ok(timeout.logs.every((entry) => entry.traceId === "demo-order-502"));
assert.deepEqual(timeout.finding.evidenceIds.map((id) => timeout.logs.find((row) => row.id === id).code),
  ["INVENTORY_TIMEOUT", "HTTP_502"]);
console.log("通过：502 查询、关联追查和证据引用");

const byRequest = await investigate("查一下 requestId: req-4001，创建订单为什么失败？");
assert.equal(byRequest.steps[0].query.requestId, "req-4001");
assert.match(byRequest.finding.title, /参数校验/);
assert.ok(byRequest.logs.every((entry) => entry.requestId === "req-4001"));
console.log("通过：requestId 直查");

const incomplete = await investigate("最近 30 分钟，订单查询为什么返回 504？");
assert.equal(incomplete.finding.status, "insufficient");
assert.equal(incomplete.finding.evidenceIds.length, 1);
const noMatch = await investigate("最近 30 分钟，关键词：EXAMPLE_NOT_PRESENT");
assert.equal(noMatch.finding.status, "no_match");
assert.equal(noMatch.logs.length, 0);
assert.equal((await call("api/investigations", " ")).status, 400);
console.log("通过：证据不足、无匹配和请求校验");
