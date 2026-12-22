import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";

const base = "http://127.0.0.1:18796/api/";
const headers = {
  "X-Workspace": crypto.randomUUID(),
  "Content-Type": "application/json",
};
async function api(path, data) {
  const res = await fetch(base + path, {
    headers, method: data ? "POST" : "GET", body: JSON.stringify(data),
  });
  if (!res.ok) throw Error(await res.text());
  return res.json();
}
const health = await api("health");
assert.ok(health.private && health.live && health.customLookup);
assert.equal((await fetch(base + "versions", { headers })).status, 401);
headers["X-Access-Key"] = "local-contract-test-only-2026";
const kinds = ["start", "ai", "http", "end"];
const version = await api("versions", {
  name: "私有连接器测试",
  nodes: kinds.map((kind, x) => ({
    kind, x, y: 0, label: kind, id: kind,
    text: kind === "ai" ? "test {{prev}}" : "{{prev}}",
  })),
  edges: kinds.slice(1).map((target, i) => ({ source: kinds[i], target, port: "out" })),
});
async function run(input) {
  const { id } = await api("runs", { version: version.id, input });
  for (let i = 0; i < 120; i++) {
    const snapshot = await api("runs/" + id);
    if (snapshot.state !== "running") return snapshot;
    await pause(150);
  }
  throw Error("timeout");
}
const input = "中文 A&B + " + crypto.randomUUID();
const ok = await run(input);
assert.equal(ok.state, "success");
assert.equal(ok.steps.at(-1).output, "echo test " + input);
assert.equal(ok.steps[2].attempts, 2);
const fail = await run("EMPTY");
assert.equal(fail.state, "failed");
assert.equal(fail.steps.at(-1).id, "ai");
assert.equal(fail.steps.at(-1).attempts, 1);
console.log("PASS 私有访问校验、模型请求与空输出、GET 编码和 503 自动重试");
