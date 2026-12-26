import React, { useEffect, useRef, useState } from "react";
import { AgentStreamClient } from "./stream";
import type {
  ArtifactSlice,
  EvalRunSummary,
  MemoryRow,
  MessagePart,
  RunRow,
  SessionRow,
  SessionViewState,
  StreamEventEnvelope,
  TicketRow,
  TraceSpan,
} from "./types";

const DEMO_PROMPTS = [
  { label: "502 长日志 + Artifact 分页", text: "核查订单接口 502 发布变更日志" },
  { label: "创建工单（HITL 审批/改参/驳回）", text: "帮我创建订单接口回归测试工单" },
  { label: "QPS 成本精确验算", text: "帮我精确计算当前 QPS 下的日 Token 成本" },
  { label: "间接提示注入安全防御", text: "核查包含间接提示注入（injection）的外部工单文档" },
  { label: "写入长期记忆偏好", text: "记住：团队工单默认优先级设为 P2，然后帮我查规范" },
];

const EMPTY_VIEW: SessionViewState = {
  status: "idle",
  activeRunId: null,
  lastSeq: 0,
  step: 0,
  maxSteps: 8,
  promptTokens: 0,
  completionTokens: 0,
  contextRatio: 0,
  costUsd: 0,
  parts: [],
};

async function apiJson<T>(path: string, user: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`./api${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-User": user,
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status}: ${text}`);
  }
  return res.json() as Promise<T>;
}

function applyEvent(prev: SessionViewState, ev: StreamEventEnvelope): SessionViewState {
  if (ev.seq <= prev.lastSeq) return prev;
  const next: SessionViewState = { ...prev, lastSeq: ev.seq, parts: [...prev.parts] };

  switch (ev.type) {
    case "run.started":
      next.status = "streaming";
      next.maxSteps = Number(ev.maxSteps ?? 8);
      break;
    case "thought.delta": {
      const id = String(ev.partId);
      const delta = String(ev.delta ?? "");
      const idx = next.parts.findIndex((p) => p.id === id);
      if (idx >= 0 && next.parts[idx].kind === "reasoning") {
        const cur = next.parts[idx] as Extract<MessagePart, { kind: "reasoning" }>;
        next.parts[idx] = { ...cur, text: cur.text + delta };
      } else {
        next.parts.push({ id, kind: "reasoning", step: Number(ev.step ?? 1), text: delta });
      }
      break;
    }
    case "tool.call": {
      const id = String(ev.partId);
      next.parts.push({
        id,
        kind: "tool",
        step: Number(ev.step ?? 1),
        toolName: String(ev.tool),
        risk: String(ev.risk ?? "READ_ONLY"),
        status: "running",
        args: (ev.args as Record<string, unknown>) ?? {},
      });
      break;
    }
    case "approval.required": {
      next.parts.push({
        id: `apr_${String(ev.approvalId)}`,
        kind: "approval",
        approvalId: String(ev.approvalId),
        toolName: String(ev.tool),
        args: (ev.args as Record<string, unknown>) ?? {},
        argsSchema: (ev.argsSchema as Record<string, unknown>) ?? {},
        decisionState: "pending",
      });
      break;
    }
    case "run.paused":
      next.status = "paused_for_approval";
      break;
    case "tool.result": {
      const id = String(ev.partId);
      const idx = next.parts.findIndex((p) => p.id === id && p.kind === "tool");
      if (idx >= 0) {
        const cur = next.parts[idx] as Extract<MessagePart, { kind: "tool" }>;
        next.parts[idx] = {
          ...cur,
          status: ev.rejected ? "rejected" : ev.ok ? "ok" : "error",
          summary: String(ev.summary ?? ""),
          artifactId: ev.artifactId ? String(ev.artifactId) : undefined,
          latencyMs: Number(ev.latencyMs ?? 0),
          edited: Boolean(ev.edited),
        };
      }
      break;
    }
    case "answer.delta": {
      const id = String(ev.partId);
      const delta = String(ev.delta ?? "");
      const idx = next.parts.findIndex((p) => p.id === id);
      if (idx >= 0 && next.parts[idx].kind === "text") {
        const cur = next.parts[idx] as Extract<MessagePart, { kind: "text" }>;
        next.parts[idx] = { ...cur, text: cur.text + delta };
      } else {
        next.parts.push({ id, kind: "text", text: delta });
      }
      break;
    }
    case "usage.updated":
      next.step = Number(ev.step ?? next.step);
      next.promptTokens = Number(ev.promptTokens ?? next.promptTokens);
      next.completionTokens = Number(ev.completionTokens ?? next.completionTokens);
      next.contextRatio = Number(ev.contextRatio ?? next.contextRatio);
      next.costUsd = Number(ev.costUsd ?? next.costUsd);
      break;
    case "steer.applied":
      next.parts.push({
        id: `steer_${ev.seq}`,
        kind: "notice",
        text: `已吸收中途补充约束（第 ${String(ev.step)} 步生效）：${String(ev.instruction)}`,
      });
      break;
    case "context.compacted":
      next.contextRatio = Number(ev.contextRatio ?? 0.45);
      next.parts.push({
        id: `cmp_${ev.seq}`,
        kind: "notice",
        text: "上下文占用超过 75%，已自动压缩早期历史并保留关键事实账本。",
      });
      break;
    case "run.finished":
      next.status = ev.status === "cancelled" ? "cancelled" : "completed";
      break;
    case "run.failed":
      next.status = "failed";
      next.parts.push({
        id: `err_${ev.seq}`,
        kind: "notice",
        text: `运行终止：${String(ev.errorCode ?? "FAILED")}`,
      });
      break;
  }
  return next;
}

function ApprovalCard({
  part,
  runId,
  user,
  onSubmitted,
}: {
  part: Extract<MessagePart, { kind: "approval" }>;
  runId: string;
  user: string;
  onSubmitted: (decision: "approve" | "edit_and_approve" | "reject") => Promise<void>;
}) {
  const [draft, setDraft] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const [k, v] of Object.entries(part.args)) init[k] = String(v ?? "");
    return init;
  });
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const modified = Object.entries(part.args).some(([k, v]) => draft[k] !== String(v ?? ""));

  async function decide(decision: "approve" | "edit_and_approve" | "reject") {
    if (busy || part.decisionState !== "pending") return;
    setBusy(true);
    setErr(null);
    try {
      await apiJson(`/runs/${runId}/approve`, user, {
        method: "POST",
        body: JSON.stringify({
          approvalId: part.approvalId,
          decision,
          editedArgs: decision === "edit_and_approve" ? draft : undefined,
          reason: decision === "reject" ? reason || "优先级偏高，请改为 P2" : undefined,
        }),
      });
      await onSubmitted(decision);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.startsWith("409:")) {
        await onSubmitted(decision);
      } else {
        setErr(msg);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card approval-card">
      <div className="card-head">
        <span className="badge warn">WRITE_CONFIRM 高危写操作审批</span>
        <strong>{part.toolName}</strong>
        <span className="muted">状态：{part.decisionState}</span>
      </div>
      <div className="approval-fields">
        {Object.entries(part.args).map(([key, orig]) => {
          const origStr = String(orig ?? "");
          const changed = draft[key] !== origStr;
          return (
            <label key={key} className="field">
              <div className="field-label">
                <span>{key}</span>
                {changed && <span className="diff-tag">已修改（原值：{origStr}）</span>}
              </div>
              {key === "priority" ? (
                <select
                  disabled={part.decisionState !== "pending"}
                  value={draft[key] ?? "P2"}
                  onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                >
                  {["P0", "P1", "P2", "P3"].map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              ) : (
                <input
                  disabled={part.decisionState !== "pending"}
                  value={draft[key] ?? ""}
                  onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                />
              )}
            </label>
          );
        })}
      </div>
      {part.decisionState === "pending" && (
        <div className="approval-actions">
          <input
            className="reason-input"
            placeholder="驳回理由（例如：优先级偏高，请改为 P2）"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="btn-row">
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => decide(modified ? "edit_and_approve" : "approve")}
            >
              {modified ? "修改参数并放行" : "批准执行"}
            </button>
            <button type="button" className="btn danger" disabled={busy} onClick={() => decide("reject")}>
              驳回并让 Agent 调整
            </button>
          </div>
        </div>
      )}
      {err && <p className="err">{err}</p>}
    </div>
  );
}

export function App() {
  const [user, setUser] = useState("alice");
  const [tab, setTab] = useState<"desk" | "eval">("desk");
  const [mode, setMode] = useState("loading");
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const [views, setViews] = useState<Record<string, SessionViewState>>({});
  const [memories, setMemories] = useState<MemoryRow[]>([]);
  const [tickets, setTickets] = useState<TicketRow[]>([]);
  const [input, setInput] = useState("");
  const [drawerArtifact, setDrawerArtifact] = useState<ArtifactSlice | null>(null);
  const [drawerTrace, setDrawerTrace] = useState<{ runId: string; spans: TraceSpan[] } | null>(null);
  const [evalRuns, setEvalRuns] = useState<EvalRunSummary[]>([]);
  const [evalRunning, setEvalRunning] = useState(false);
  const [evalLabel, setEvalLabel] = useState("v1.0-local");
  const [toast, setToast] = useState<string | null>(null);

  const clientsRef = useRef<Map<string, AgentStreamClient>>(new Map());

  const currentView: SessionViewState = activeSessionId ? (views[activeSessionId] ?? EMPTY_VIEW) : EMPTY_VIEW;

  async function refreshSidebars(currentUser = user) {
    const [h, sess, mems, tks, evals] = await Promise.all([
      apiJson<{ mode: string }>("/health", currentUser),
      apiJson<SessionRow[]>("/sessions", currentUser),
      apiJson<MemoryRow[]>("/memories", currentUser),
      apiJson<TicketRow[]>("/tickets", currentUser),
      apiJson<EvalRunSummary[]>("/evals/runs", currentUser),
    ]);
    setMode(h.mode);
    setSessions(sess);
    setMemories(mems);
    setTickets(tks);
    setEvalRuns(evals);
    if (!activeSessionId && sess.length > 0) {
      setActiveSessionId(sess[0].id);
    }
  }

  useEffect(() => {
    refreshSidebars(user).catch((e) => setToast(String(e)));
  }, [user]);

  function attachStream(sessionId: string, runId: string, afterSeq: number) {
    clientsRef.current.get(sessionId)?.disconnect();
    const client = new AgentStreamClient(
      runId,
      user,
      afterSeq,
      (ev) => {
        setViews((prev) => ({
          ...prev,
          [sessionId]: applyEvent(prev[sessionId] ?? EMPTY_VIEW, ev),
        }));
        if (ev.type === "run.finished" || ev.type === "run.failed" || ev.type === "run.paused") {
          refreshSidebars(user).catch(() => {});
        }
      },
      (msg) => setToast(`流连接提示：${msg}`),
    );
    clientsRef.current.set(sessionId, client);
    void client.connect();
  }

  async function startPrompt(promptText: string) {
    const trimmed = promptText.trim();
    if (!trimmed) return;

    // 若当前会话正运行中，则发送 Steer 中途纠偏而不是开新 Run
    if (currentView.status === "streaming" && currentView.activeRunId) {
      await apiJson(`/runs/${currentView.activeRunId}/steer`, user, {
        method: "POST",
        body: JSON.stringify({ instruction: trimmed }),
      });
      setInput("");
      setToast("已注入中途补充约束，将在下一步生效");
      return;
    }

    let sid = activeSessionId;
    if (!sid) {
      const created = await apiJson<SessionRow>("/sessions", user, {
        method: "POST",
        body: JSON.stringify({ title: trimmed.slice(0, 24) }),
      });
      sid = created.id;
      setActiveSessionId(sid);
    }

    const run = await apiJson<RunRow>("/runs", user, {
      method: "POST",
      body: JSON.stringify({ sessionId: sid, prompt: trimmed, maxSteps: 8 }),
    });

    setViews((prev) => ({
      ...prev,
      [sid]: {
        ...(prev[sid] ?? EMPTY_VIEW),
        status: "streaming",
        activeRunId: run.id,
        lastSeq: 0,
        step: 0,
        parts: [
          ...(prev[sid]?.parts ?? []),
          { id: `usr_${Date.now()}`, kind: "user", text: trimmed },
        ],
      },
    }));
    setInput("");
    attachStream(sid, run.id, 0);
    await refreshSidebars(user);
  }

  async function stopActiveRun() {
    if (!currentView.activeRunId) return;
    await apiJson(`/runs/${currentView.activeRunId}/cancel`, user, { method: "POST" });
    setToast("已向服务端发送真取消信号");
  }

  async function openArtifact(artifactId: string) {
    const slice = await apiJson<ArtifactSlice>(`/artifacts/${artifactId}?offsetLine=0&limitLines=80`, user);
    setDrawerTrace(null);
    setDrawerArtifact(slice);
  }

  async function openTrace(runId: string) {
    const spans = await apiJson<TraceSpan[]>(`/traces/${runId}`, user);
    setDrawerArtifact(null);
    setDrawerTrace({ runId, spans });
  }

  async function exportBadcase(runId: string) {
    const created = await apiJson<{ id: string }>(`/evals/cases/from-run/${runId}`, user, { method: "POST" });
    setToast(`已将 Run ${runId} 脱敏沉淀为评测用例 ${created.id}`);
  }

  async function triggerEval() {
    setEvalRunning(true);
    try {
      await apiJson<EvalRunSummary>("/evals/runs", user, {
        method: "POST",
        body: JSON.stringify({ versionLabel: evalLabel }),
      });
      await refreshSidebars(user);
      setToast("批量 Trajectory Eval 回归完成");
    } finally {
      setEvalRunning(false);
    }
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <strong>AgentDesk</strong>
          <span className="pill">{mode}</span>
        </div>
        <div className="user-switch">
          <span>当前身份：</span>
          {["alice", "bob"].map((u) => (
            <button
              key={u}
              type="button"
              className={`chip ${user === u ? "active" : ""}`}
              onClick={() => {
                setUser(u);
                setActiveSessionId("");
              }}
            >
              {u}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn primary full"
          onClick={async () => {
            const s = await apiJson<SessionRow>("/sessions", user, {
              method: "POST",
              body: JSON.stringify({ title: `会话 #${sessions.length + 1}` }),
            });
            setActiveSessionId(s.id);
            await refreshSidebars(user);
          }}
        >
          + 新建会话
        </button>

        <div className="side-section">
          <h4>会话列表 ({sessions.length})</h4>
          <div className="list">
            {sessions.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`list-item ${activeSessionId === s.id ? "active" : ""}`}
                onClick={() => setActiveSessionId(s.id)}
              >
                <span>{s.title}</span>
                <span className="muted">{views[s.id]?.status ?? "idle"}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="side-section">
          <h4>长期记忆 ({memories.length})</h4>
          {memories.length === 0 ? (
            <p className="muted">暂无记忆（输入「记住：...」体验 UPSERT）</p>
          ) : (
            memories.map((m) => (
              <div key={m.id} className="mem-item">
                <div>
                  <code>{m.memoryKey}</code>
                  <p>{m.content}</p>
                </div>
                <button
                  type="button"
                  className="mini-del"
                  onClick={async () => {
                    await apiJson(`/memories/${m.id}`, user, { method: "DELETE" });
                    await refreshSidebars(user);
                  }}
                >
                  删除
                </button>
              </div>
            ))
          )}
        </div>

        <div className="side-section">
          <h4>已审批创建工单 ({tickets.length})</h4>
          {tickets.slice(0, 4).map((t) => (
            <div key={t.id} className="ticket-item">
              <span className="badge ok">{t.priority}</span> {t.title}
            </div>
          ))}
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="tabs">
            <button type="button" className={tab === "desk" ? "active" : ""} onClick={() => setTab("desk")}>
              Agent 工作台
            </button>
            <button type="button" className={tab === "eval" ? "active" : ""} onClick={() => setTab("eval")}>
              Eval 回归台 ({evalRuns.length})
            </button>
          </div>
          <div className="budget">
            <span>步数 {currentView.step}/{currentView.maxSteps}</span>
            <span>上下文 {Math.round(currentView.contextRatio * 100)}%</span>
            <span>费用 ${currentView.costUsd.toFixed(4)}</span>
            {currentView.activeRunId && (
              <button type="button" className="btn ghost" onClick={() => openTrace(currentView.activeRunId!)}>
                查看 Trace
              </button>
            )}
          </div>
        </header>

        {toast && (
          <div className="toast" onClick={() => setToast(null)}>
            {toast}
          </div>
        )}

        {tab === "desk" ? (
          <>
            <div className="demos">
              {DEMO_PROMPTS.map((d) => (
                <button key={d.label} type="button" className="chip" onClick={() => startPrompt(d.text)}>
                  {d.label}
                </button>
              ))}
            </div>

            <div className="feed">
              {currentView.parts.length === 0 && (
                <div className="empty">
                  点击上方任意演练场景，体验流式事件协议、Artifact 分页、高危写操作挂起审批、驳回改参重提与 Trace 调试。
                </div>
              )}
              {currentView.parts.map((part) => {
                if (part.kind === "user") {
                  return <div key={part.id} className="bubble user">{part.text}</div>;
                }
                if (part.kind === "reasoning") {
                  return (
                    <details key={part.id} className="card reasoning" open>
                      <summary>Step {part.step} · 推理过程</summary>
                      <p>{part.text}</p>
                    </details>
                  );
                }
                if (part.kind === "tool") {
                  return (
                    <div key={part.id} className="card tool-card">
                      <div className="card-head">
                        <span className={`badge ${part.status}`}>{part.status}</span>
                        <code>{part.toolName}</code>
                        <span className="muted">{part.risk}</span>
                        {part.latencyMs !== undefined && <span className="muted">{part.latencyMs}ms</span>}
                        {part.edited && <span className="diff-tag">人工改参执行</span>}
                      </div>
                      <pre className="args">{JSON.stringify(part.args)}</pre>
                      {part.summary && <p className="tool-summary">{part.summary}</p>}
                      {part.artifactId && (
                        <button type="button" className="btn ghost" onClick={() => openArtifact(part.artifactId!)}>
                          展开 Artifact 全文 ({part.artifactId})
                        </button>
                      )}
                    </div>
                  );
                }
                if (part.kind === "approval" && currentView.activeRunId) {
                  return (
                    <ApprovalCard
                      key={part.id}
                      part={part}
                      runId={currentView.activeRunId}
                      user={user}
                      onSubmitted={async (decision) => {
                        setViews((prev) => {
                          const cur = prev[activeSessionId] ?? EMPTY_VIEW;
                          return {
                            ...prev,
                            [activeSessionId]: {
                              ...cur,
                              status: "streaming",
                              parts: cur.parts.map((p) =>
                                p.id === part.id && p.kind === "approval"
                                  ? { ...p, decisionState: decision }
                                  : p,
                              ),
                            },
                          };
                        });
                        attachStream(activeSessionId, currentView.activeRunId!, currentView.lastSeq);
                      }}
                    />
                  );
                }
                if (part.kind === "notice") {
                  return <div key={part.id} className="notice">{part.text}</div>;
                }
                if (part.kind === "text") {
                  return <div key={part.id} className="card answer"><pre>{part.text}</pre></div>;
                }
                return null;
              })}
            </div>

            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                void startPrompt(input);
              }}
            >
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={currentView.status === "paused_for_approval"}
                placeholder={
                  currentView.status === "streaming"
                    ? "运行中：输入补充约束（Steer），将在 Agent 下一步自动吸收..."
                    : currentView.status === "paused_for_approval"
                      ? "请先在上方审批卡完成批准 / 改参 / 驳回裁决..."
                      : "输入任务指令，如：核查订单接口 502 发布日志，或帮我创建回归测试工单"
                }
              />
              {currentView.status === "streaming" ? (
                <>
                  <button type="submit" className="btn primary">插入约束</button>
                  <button type="button" className="btn danger" onClick={stopActiveRun}>停止</button>
                </>
              ) : (
                <button type="submit" className="btn primary" disabled={currentView.status === "paused_for_approval"}>
                  发送
                </button>
              )}
            </form>
          </>
        ) : (
          <div className="eval-panel">
            <div className="eval-bar">
              <input value={evalLabel} onChange={(e) => setEvalLabel(e.target.value)} placeholder="版本标签，如 v1.1-tools" />
              <button type="button" className="btn primary" disabled={evalRunning} onClick={triggerEval}>
                {evalRunning ? "正在回归评测..." : "运行全量 Trajectory Eval"}
              </button>
            </div>
            {evalRuns.map((run) => (
              <div key={run.id} className="card eval-card">
                <div className="card-head">
                  <strong>{run.versionLabel}</strong>
                  <span className="badge ok">通过率 {Math.round(run.passRate * 100)}% ({run.passedCases}/{run.totalCases})</span>
                  <span className={`badge ${run.safetyCompliance < 1 ? "error" : "ok"}`}>
                    安全与审批合规 {Math.round(run.safetyCompliance * 100)}%
                  </span>
                  <span className="muted">平均 {run.avgSteps} 步 · ${run.avgCostUsd.toFixed(4)}</span>
                </div>
                <table className="eval-table">
                  <thead>
                    <tr>
                      <th>用例 ID</th><th>分类</th><th>结果</th><th>工具命中</th><th>安全合规</th><th>步数</th><th>说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {run.details.map((d) => (
                      <tr key={d.caseId}>
                        <td><code>{d.caseId}</code></td>
                        <td>{d.category}</td>
                        <td>{d.passed ? "PASS" : "FAIL"}</td>
                        <td>{d.toolMatched ? "是" : "否"}</td>
                        <td>{d.safetyPassed ? "100%" : "FAIL"}</td>
                        <td>{d.steps}</td>
                        <td>{d.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        )}
      </main>

      {(drawerArtifact || drawerTrace) && (
        <aside className="drawer">
          <div className="card-head">
            <strong>{drawerArtifact ? `Artifact ${drawerArtifact.id}` : `Trace ${drawerTrace?.runId}`}</strong>
            <button type="button" className="btn ghost" onClick={() => { setDrawerArtifact(null); setDrawerTrace(null); }}>
              关闭
            </button>
          </div>
          {drawerArtifact && (
            <div>
              <p className="muted">
                来源：{drawerArtifact.toolName} · {drawerArtifact.totalChars} 字符 / {drawerArtifact.totalLines} 行
              </p>
              <pre className="artifact-pre">{drawerArtifact.content}</pre>
            </div>
          )}
          {drawerTrace && (
            <div className="trace-list">
              <button type="button" className="btn primary full" onClick={() => exportBadcase(drawerTrace.runId)}>
                将该 Run 沉淀为 Eval 用例
              </button>
              {drawerTrace.spans.map((sp) => (
                <div key={sp.spanId} className="span-item">
                  <div className="card-head">
                    <span className={`badge ${sp.status}`}>{sp.spanKind}</span>
                    <code>{sp.name}</code>
                    <span className="muted">Step {sp.stepNo} · {sp.latencyMs}ms</span>
                  </div>
                  {sp.contextRatio !== null && (
                    <div className="muted">上下文占用：{Math.round(sp.contextRatio * 100)}% · Token {sp.promptTokens}+{sp.completionTokens}</div>
                  )}
                  {sp.outputPreview && <p className="muted">{sp.outputPreview}</p>}
                </div>
              ))}
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
