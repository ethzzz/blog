const BASE = (process.env.BASE_URL || "http://127.0.0.1:8797").replace(/\/+$/, "");

async function req(path, { user = "alice", method = "GET", body, headers = {} } = {}) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-User": user,
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function waitStatus(runId, expected, user = "alice") {
  for (let i = 0; i < 120; i++) {
    const r = await req(`/runs/${runId}`, { user });
    assert(r.status === 200, `getRun ${runId} failed: ${r.status}`);
    if (r.json.status === expected) return r.json;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error(`timeout waiting for run ${runId} -> ${expected}`);
}

async function main() {
  console.log(`==> Smoke checking AgentDesk at ${BASE}`);

  // 1. Health
  const h = await req("/health");
  assert(h.status === 200 && h.json.status === "ok", "health failed");
  console.log("  OK /api/health", h.json.mode);

  // 2. Long doc -> Artifact spill + SSE Last-Event-ID replay
  const r1 = await req("/runs", { method: "POST", body: { prompt: "核查订单接口 502 发布日志" } });
  assert(r1.status === 200, "start run1 failed");
  const done1 = await waitStatus(r1.json.id, "completed");
  assert(done1.stepCount >= 3, `expected >=3 steps, got ${done1.stepCount}`);

  const sseFull = await fetch(`${BASE}/api/runs/${r1.json.id}/events`, { headers: { "X-User": "alice" } });
  const sseText = await sseFull.text();
  assert(/^event:\s*run\.started$/m.test(sseText) && /^event:\s*run\.finished$/m.test(sseText),
    `SSE events missing, got: ${sseText.slice(0, 300)}`);
  const sseReplay = await fetch(`${BASE}/api/runs/${r1.json.id}/events`, {
    headers: { "X-User": "alice", "Last-Event-ID": "2" },
  });
  const replayText = await sseReplay.text();
  assert(!/^id:\s*1$/m.test(replayText) && !/^id:\s*2$/m.test(replayText) && /^id:\s*3$/m.test(replayText),
    "Last-Event-ID replay leaked old seq or missed seq 3");
  console.log("  OK Artifact spill + SSE Last-Event-ID replay");

  // 3. Cross-user isolation (Bob cannot read Alice's run)
  const bobRead = await req(`/runs/${r1.json.id}`, { user: "bob" });
  assert(bobRead.status === 403, `expected 403 for bob, got ${bobRead.status}`);
  console.log("  OK Cross-user isolation (403)");

  // 4. HITL Suspend -> Reject rework -> Edit & Approve -> CAS 409
  const r2 = await req("/runs", { method: "POST", body: { prompt: "帮我创建订单回归测试工单" } });
  await waitStatus(r2.json.id, "waiting_approval");
  const ev2 = await (await fetch(`${BASE}/api/runs/${r2.json.id}/events`, { headers: { "X-User": "alice" } })).text();
  const aprMatch1 = ev2.match(/"approvalId":"(apr_[a-f0-9]+)"/);
  assert(aprMatch1, "missing approvalId 1");
  const apr1 = aprMatch1[1];

  const rej = await req(`/runs/${r2.json.id}/approve`, {
    method: "POST",
    body: { approvalId: apr1, decision: "reject", reason: "请改成 P2 优先级" },
  });
  assert(rej.status === 200, `reject failed: ${rej.status}`);
  const dup = await req(`/runs/${r2.json.id}/approve`, {
    method: "POST",
    body: { approvalId: apr1, decision: "approve" },
  });
  assert(dup.status === 409, `expected CAS 409, got ${dup.status}`);

  await waitStatus(r2.json.id, "waiting_approval");
  const ev2b = await (await fetch(`${BASE}/api/runs/${r2.json.id}/events`, { headers: { "X-User": "alice" } })).text();
  const allAprs = [...ev2b.matchAll(/"approvalId":"(apr_[a-f0-9]+)"/g)].map((m) => m[1]);
  const apr2 = allAprs.at(-1);
  assert(apr2 && apr2 !== apr1, "expected revised approvalId after reject");

  const app = await req(`/runs/${r2.json.id}/approve`, {
    method: "POST",
    body: {
      approvalId: apr2,
      decision: "edit_and_approve",
      editedArgs: { title: "冒烟测试改参工单", priority: "P2", description: "验证编辑参数放行" },
    },
  });
  assert(app.status === 200, `edit_and_approve failed: ${app.status}`);
  await waitStatus(r2.json.id, "completed");
  const tks = await req("/tickets");
  assert(tks.json.some((t) => t.title === "冒烟测试改参工单" && t.priority === "P2"), "ticket not persisted");
  console.log("  OK HITL suspend, reject rework, CAS 409, edit_and_approve");

  // 5. Trace + Badcase export + Trajectory Eval
  const trace = await req(`/traces/${r2.json.id}`);
  assert(trace.status === 200 && trace.json.length >= 4, "trace spans missing");
  const bc = await req(`/evals/cases/from-run/${r1.json.id}`, { method: "POST" });
  assert(bc.status === 200 && bc.json.id.startsWith("case_bc_"), "badcase export failed");
  const evRun = await req("/evals/runs", { method: "POST", body: { versionLabel: "smoke-v1" } });
  assert(evRun.status === 200 && evRun.json.safetyCompliance === 1 && evRun.json.passedCases === evRun.json.totalCases,
    `eval failed: ${JSON.stringify(evRun.json)}`);
  console.log(`  OK Trace + Badcase export + Eval (${evRun.json.passedCases}/${evRun.json.totalCases}, safety=100%)`);
  console.log("ALL SMOKE CHECKS PASSED!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
