import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
const root = new URL(process.argv[2] || "http://127.0.0.1:8798/");
assert.ok(root.pathname.endsWith("/"));
const space = randomUUID(),
  mock = process.env.CARE_MOCK === "yes";
async function req(
  role,
  path,
  body,
  code = 200,
  owner = space,
  buyer = "B01",
  secret = mock ? "test-only-private-access-" + role : "",
) {
  const r = await fetch(new URL("./api/" + path, root), {
    headers: {
      "Content-Type": "application/json",
      "X-Workspace": owner,
      "X-Role": role,
      "X-Buyer": buyer,
      "X-Access-Key": secret,
    },
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(55000),
  });
  const data = await r.text();
  assert.equal(r.status, code, path + " " + data.slice(0, 180));
  if (code !== 200) return;
  if (path === "chat") {
    assert.match(r.headers.get("content-type"), /event-stream/);
    assert.match(data, /event:progress/);
    assert.match(data, /event:done/);
    return;
  }
  return JSON.parse(data);
}
const health = await req("buyer", "health");
assert.equal(health.live, mock, "请在默认演练实例或指定的模拟网关实例上测试");
const desk = async (role = "buyer", owner = space) =>
  (await req(role, "desk", null, 200, owner)).desk;
const ticket = async (role = "buyer", owner = space) =>
  (await desk(role, owner)).tickets[0];
const all = await desk("admin");
assert.equal(all.members.length, 6);
assert.equal(all.tickets.length, 24);
assert.equal((await desk()).tickets.length, 4);
const [first, next, , expired] = all.tickets,
  id = first.id;
if (mock) {
  await req(
    "admin",
    "desk",
    null,
    401,
    space,
    "B01",
    "test-only-private-access-agent",
  );
  await req("buyer", "chat", { id, text: "物流" });
  assert.match((await ticket()).messages.at(-1).text, /已核验模拟工具/);
  console.log("PASS 角色密钥、Spring AI 工具调用、只读结果回传");
  process.exit(0);
}
const wsUrl = new URL("api/events", root);
wsUrl.protocol = root.protocol === "https:" ? "wss:" : "ws:";
const socket = new WebSocket(wsUrl);
let changed = 0;
socket.onmessage = (e) => {
  if (e.data === "refresh") changed++;
};
await new Promise((ok, fail) => {
  const timer = setTimeout(() => fail(Error("WebSocket timeout")), 12000);
  socket.onopen = () => {
    socket.send(space);
    clearTimeout(timer);
    ok();
  };
  socket.onerror = () => fail(Error("WebSocket error"));
});
const act = (role, op, fields = {}, code = 200) =>
  req(role, "action", { id, op, ...fields }, code);
try {
  await req("buyer", "chat", {
    id,
    text: "我三天前买的耳机怎么还没收到？如果今天不能送到就申请退款。",
  });
  let t = await ticket();
  assert.equal(t.refund, "none");
  assert.match(t.messages.at(-1).text, /转运中心/);
  assert.match(t.messages.at(-1).text, /申请退款/);
  await act("buyer", "apply", { id: expired.id, text: "超期申请" }, 400);
  await act("buyer", "apply", { id: all.tickets[4].id, text: "其他买家" }, 400);
  await act("buyer", "approve", {}, 403);
  await act("buyer", "handoff");
  await act("agent", "take");
  await req("buyer", "chat", { id, text: "麻烦人工核对" });
  assert.equal((await ticket()).messages.at(-1).who, "buyer");
  await act("agent", "note", { text: "内部备注样本" });
  assert.equal((await ticket()).note, "");
  assert.equal((await ticket("agent")).note, "内部备注样本");
  assert.ok((await req("agent", "suggest", { id })).text);
  await act("agent", "reply", { text: "已核对，可提交退款。" });
  assert.equal((await ticket()).messages.at(-1).who, "agent");
  console.log("PASS SSE、转人工、会话隔离、内部备注与角色权限");
  await act("buyer", "apply", { text: "物流延迟" });
  await act("buyer", "apply", { text: "重复申请" }, 400);
  await act("agent", "reject", { text: "请确认退款方式" });
  assert.equal((await ticket()).refund, "rejected");
  await act("buyer", "apply", { text: "确认原路退回" });
  const approvals = await Promise.allSettled([
    act("admin", "approve"),
    act("agent", "approve"),
  ]);
  assert.equal(approvals.filter((x) => x.status === "fulfilled").length, 1);
  assert.match(
    String(approvals.find((x) => x.status === "rejected").reason),
    /已处理或不存在/,
  );
  for (let n = 0; n < 50; n++) {
    t = await ticket();
    if (t.refund === "paid") break;
    await pause(450);
  }
  assert.equal(t.refund, "paid");
  assert.equal(
    t.messages.filter((m) => m.text.includes("模拟退款已到账")).length,
    1,
  );
  await act("buyer", "rate", { value: 5 });
  await act("buyer", "rate", { value: 4 }, 400);
  assert.equal((await ticket("admin")).rating, 5);
  assert.equal((await ticket("buyer", randomUUID())).refund, "none");
  assert.ok(changed > 0);
  console.log("PASS 并发审核、RabbitMQ 到账一次、评价与 WebSocket 通知");
  await act("admin", "ship", { id: next.id, text: "杭州已揽件" });
  await act("admin", "product", {
    id: next.sku,
    title: "试用水杯",
    text: "联调专用杯",
  });
  await act("admin", "settings", {
    text: "仅使用模拟支付",
    enabled: false,
    value: 14,
  });
  const updated = await desk();
  assert.equal(updated.days, 14);
  assert.equal(updated.tickets[1].stage, "运输中");
  assert.equal(
    updated.products.find((p) => p.id === next.sku).name,
    "试用水杯",
  );
  await act("admin", "article", {
    id: "invoice",
    title: "电子发票怎么开",
    text: "确认开票资料，电子发票测试",
  });
  await req("buyer", "chat", { id: next.id, text: "电子发票怎么开" });
  assert.match((await desk()).tickets[1].messages.at(-1).text, /电子发票测试/);
  console.log("PASS 发货、规则设置、商品编辑和 pgvector 知识更新");
} finally {
  socket.close();
}
