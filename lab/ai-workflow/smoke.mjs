import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";

const base = new URL(process.argv[2] || "http://127.0.0.1:8796/");
assert.ok(base.pathname.endsWith("/"), "地址最后须保留 /");
const workspace = randomUUID();
const headers = {
  "Content-Type": "application/json",
  "X-Workspace": workspace,
  "X-Access-Key": process.env.FLOW_ACCESS_KEY || "",
};
async function request(path, body, expected = 200, owner = workspace) {
  const response = await fetch(new URL("api/" + path, base), {
    headers: { ...headers, "X-Workspace": owner },
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  assert.equal(
    response.status,
    expected,
    path + " " + JSON.stringify(result).slice(0, 200),
  );
  return result;
}
const page = await (await fetch(base)).text();
const asset = page.match(/src="(\.\/assets\/[^"]+\.js)"/)?.[1];
assert.ok(asset);
assert.match(
  (await fetch(new URL(asset, base))).headers.get("content-type"),
  /javascript/,
);
const health = await request("health");
assert.equal(health.status, "ok");
assert.equal(health.live, false, "固定断言需要演练模式");
const address = new URL("api/events", base);
address.protocol = base.protocol === "https:" ? "wss:" : "ws:";
const ws = new WebSocket(address);
const changes = new Set();
ws.onmessage = (event) => changes.add(event.data);
const watchdog = setTimeout(() => {
  ws.close();
  throw Error("WebSocket 连接超时");
}, 10000);
await new Promise((resolve, reject) => {
  ws.onopen = () => {
    ws.send(workspace);
    resolve();
  };
  ws.onerror = () => reject(new Error("WebSocket 握手失败"));
});
clearTimeout(watchdog);
function node(id, kind, text = "{{prev}}") {
  return { id, kind, label: id, text, x: 0, y: 0 };
}
function edge(source, target, port = "out") {
  return { source, target, port };
}
async function run(version, input, resume) {
  const { id } = await request("runs", { version, input, resume });
  for (let i = 0; i < 100; i++) {
    const snapshot = await request("runs/" + id);
    if (snapshot.state !== "running") return snapshot;
    await pause(150);
  }
  throw Error("执行未及时完成");
}
try {
  const graph = {
    name: "订单分流",
    nodes: [
      node("s", "start", ""),
      node("priority", "ai"),
      node("gate", "condition", "紧急"),
      node("yes", "end", "升级 {{input}}"),
      node("no", "end", "普通"),
    ],
    edges: [
      edge("s", "priority"),
      edge("priority", "gate"),
      edge("gate", "yes", "yes"),
      edge("gate", "no", "no"),
    ],
  };
  const { id } = await request("versions", graph);
  assert.deepEqual(await request("versions/" + id), graph);
  await request("versions/" + id, null, 404, randomUUID());
  const urgent = await run(id, "无法支付");
  assert.equal(urgent.state, "success");
  assert.equal(urgent.steps[3].output, "升级 无法支付");
  assert.equal(urgent.steps[4].state, "skipped");
  const normal = await run(id, "咨询操作");
  assert.equal(normal.steps[3].state, "skipped");
  assert.equal(normal.steps[4].output, "普通");
  await request("runs/" + urgent.id, null, 404, randomUUID());
  console.log("PASS 版本回读、工作区隔离、紧急与常规分支");
  await request(
    "versions",
    { ...graph, edges: [...graph.edges, edge("gate", "priority", "yes")] },
    400,
  );
  await request(
    "versions",
    {
      ...graph,
      nodes: graph.nodes.map((n) =>
        n.id === "gate" ? { ...n, text: "{{missing}}" } : n,
      ),
    },
    400,
  );
  await request("versions", { ...graph, edges: graph.edges.slice(0, -1) }, 400);
  const parallel = {
    name: "并行查询",
    nodes: [
      node("s", "start", ""),
      node("policy", "http"),
      node("lines", "map", "- {{item}}"),
      node("finish", "end", "{{policy}}\n{{lines}}"),
    ],
    edges: [
      edge("s", "policy"),
      edge("s", "lines"),
      edge("lines", "finish"),
      edge("policy", "finish"),
    ],
  };
  const second = await request("versions", parallel);
  const success = await run(second.id, "紧急\n退货");
  assert.equal(success.state, "success", JSON.stringify(success.steps));
  assert.match(success.steps[3].output, /P1.*\n- 紧急\n- 退货/);
  const long = "item\n".repeat(21);
  const failed = await run(second.id, long);
  assert.equal(failed.state, "failed");
  const retry = await run(second.id, long, failed.id);
  assert.notEqual(retry.id, failed.id);
  assert.equal(retry.state, "failed");
  assert.deepEqual(retry.steps[1], failed.steps[1]);
  await request("runs", { version: id, input: long, resume: failed.id }, 400);
  await request(
    "runs",
    { version: second.id, input: "changed", resume: failed.id },
    400,
  );
  assert.ok((await request("runs")).some((r) => r.id === retry.id));
  assert.ok((await request("versions")).some((v) => v.id === id));
  for (let i = 0; i < 20 && !changes.has(success.id); i++) await pause(100);
  assert.ok(changes.has(success.id), "未收到本次运行的 WebSocket 通知");
  console.log("PASS 非法图拒绝、并行汇合、HTTP、循环、失败续跑与 WebSocket");
} finally {
  ws.close();
}
