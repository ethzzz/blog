import { useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

type Scope = {
  from: string;
  to: string;
  service: string;
  level: string;
  keyword: string;
  traceId: string;
  requestId: string;
};

type LogEntry = {
  id: string;
  timestamp: string;
  service: string;
  level: string;
  code: string;
  traceId: string;
  requestId: string;
  message: string;
};

type Metadata = {
  environment: string;
  mode: "demo" | "local" | "loki";
  modelConfigured: boolean;
  referenceTime: string;
  services: string[];
};

type Investigation = {
  modelStatus: "used" | "fallback" | "disabled";
  steps: { title: string; query: Scope; returned: number; partial: boolean }[];
  logs: LogEntry[];
  finding: {
    status: "likely" | "insufficient" | "no_match";
    title: string;
    summary: string;
    evidenceIds: string[];
    nextStep: string;
  };
};

const examples = [
  { label: "订单接口 502", question: "最近 30 分钟，创建订单接口为什么返回 502？" },
  { label: "按请求 ID 查", question: "查一下 requestId: req-4001，创建订单为什么失败？" },
  { label: "只有网关日志", question: "最近 30 分钟，订单查询为什么返回 504？" },
];
const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const fullClock = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});

class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function api<T>(route: string, token: string, request?: object): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  if (request) headers["Content-Type"] = "application/json";
  const response = await fetch(new URL("./api/" + route, document.baseURI), {
    method: request ? "POST" : "GET",
    headers,
    body: request ? JSON.stringify(request) : undefined,
    cache: "no-store",
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || body === null) {
    throw new ApiError(response.status, body?.detail || "工作台暂时无法响应，请稍后重试。");
  }
  return body as T;
}

function App() {
  const [metadata, setMetadata] = useState<Metadata | null>(null);
  const [locked, setLocked] = useState(false);
  const [keyInput, setKeyInput] = useState("");
  const [token, setToken] = useState("");
  const [question, setQuestion] = useState("");
  const [service, setService] = useState("");
  const [minutes, setMinutes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Investigation | null>(null);
  const [selected, setSelected] = useState("");

  useEffect(() => {
    api<Metadata>("metadata", "").then((data) => {
      setMetadata(data);
      if (data.mode === "demo") setQuestion(examples[0].question);
    }).catch((problem: unknown) => {
      if (problem instanceof ApiError && problem.status === 401) setLocked(true);
      else setError(problem instanceof Error ? problem.message : "无法连接到工作台。");
    });
  }, []);

  async function unlock(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const key = keyInput.trim();
      const data = await api<Metadata>("metadata", key);
      setMetadata(data);
      setToken(key);
      setKeyInput("");
      setLocked(false);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "访问密钥验证失败。");
    } finally {
      setBusy(false);
    }
  }

  async function investigate(event: FormEvent) {
    event.preventDefault();
    if (!metadata || busy || !question.trim()) return;
    setBusy(true);
    setError("");
    setResult(null);
    setSelected("");
    try {
      const data = await api<Investigation>("investigations", token, {
        question: question.trim(), service, minutes: minutes ? Number(minutes) : null,
      });
      setResult(data);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "查询失败，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }

  function chooseExample(text: string) {
    setQuestion(text);
    setService("");
    setMinutes("");
  }

  function showEvidence(id: string) {
    setSelected(id);
    const row = document.getElementById("log-" + id);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
    row?.focus({ preventScroll: true });
  }

  const reportLabel = result?.finding.status === "likely" ? "初步定位"
    : result?.finding.status === "no_match" ? "无匹配" : "证据不足";

  return (
    <>
      <header className="top">
        <div className="top-inner">
          <a className="brand" href="./"><span className="brand-mark" aria-hidden="true">⌘</span> 排障工作台</a>
          {metadata && <span className="environment"><i />{metadata.environment}</span>}
        </div>
      </header>
      <main>
        <header className="heading">
          <h1>AI 日志排障工作台</h1>
          <p>描述故障，查看系统如何查询日志、关联请求并定位异常。</p>
        </header>

        {locked ? (
          <form className="panel access-form" onSubmit={unlock}>
            <label htmlFor="access-key">工作台访问密钥</label>
            <input id="access-key" type="password" autoComplete="current-password" value={keyInput}
              onChange={(event) => setKeyInput(event.target.value)} required />
            <button className="primary" disabled={busy || !keyInput}>进入工作台</button>
          </form>
        ) : (
          <form className="panel prompt" onSubmit={investigate}>
            <div className="prompt-title">
              <label htmlFor="question">你遇到了什么问题？</label>
              {metadata?.mode === "demo" && <span className="hint">演练时间 {fullClock.format(new Date(metadata.referenceTime))}</span>}
            </div>
            <textarea id="question" value={question} maxLength={500} rows={3}
              placeholder="例如：过去 20 分钟，订单接口为什么频繁返回 502？"
              onChange={(event) => setQuestion(event.target.value)} />
            <div className="controls">
              <div className="filters">
                <label>服务
                  <select value={service} onChange={(event) => setService(event.target.value)}>
                    <option value="">从描述识别</option>
                    {metadata?.services.map((name) => <option key={name}>{name}</option>)}
                  </select>
                </label>
                <label>时间
                  <select value={minutes} onChange={(event) => setMinutes(event.target.value)}>
                    <option value="">从描述识别</option>
                    <option value="15">最近 15 分钟</option>
                    <option value="30">最近 30 分钟</option>
                    <option value="60">最近 1 小时</option>
                    <option value="120">最近 2 小时</option>
                  </select>
                </label>
              </div>
              <button className="primary" disabled={!metadata || !question.trim() || busy}>
                {busy ? "正在查询…" : "开始排查"}
              </button>
            </div>
            {metadata?.mode === "demo" && <div className="examples" aria-label="演练场景">
              {examples.map((item) => <button key={item.label} type="button" disabled={busy}
                onClick={() => chooseExample(item.question)}>{item.label}</button>)}
            </div>}
          </form>
        )}

        {error && <p className="error" role="alert">{error}</p>}

        {!locked && <div className="workspace" aria-busy={busy}>
          <section className="panel steps" aria-labelledby="steps-title">
            <div className="section-heading"><h2 id="steps-title">查询过程</h2></div>
            {result ? <ol>
              {result.steps.map((step) => (
                <li key={step.title}>
                  <div className="step-header"><strong>{step.title}</strong><span>{step.returned} 条</span></div>
                  <p className="step-time">{clock.format(new Date(step.query.from))} 至 {clock.format(new Date(step.query.to))}</p>
                  <dl>
                    <div><dt>服务</dt><dd>{step.query.service || "授权范围内的全部服务"}</dd></div>
                    {step.query.level && <div><dt>级别</dt><dd>{step.query.level}</dd></div>}
                    {step.query.keyword && <div><dt>关键词</dt><dd>{step.query.keyword}</dd></div>}
                    {step.query.traceId && <div><dt>traceId</dt><dd>{step.query.traceId}</dd></div>}
                    {step.query.requestId && <div><dt>requestId</dt><dd>{step.query.requestId}</dd></div>}
                  </dl>
                  {step.partial && <p className="hint">查询已截断或部分日志被跳过。</p>}
                </li>
              ))}
            </ol> : <p className="empty" role="status">{busy ? "正在读取数据源并关联请求。" : "查询完成后，这里会显示实际执行的筛选条件。"}</p>}
          </section>
          <section className="panel diagnosis" aria-labelledby="diagnosis-title">
            <div className="section-heading">
              <h2 id="diagnosis-title">诊断报告</h2>
              {result && <span className={"report-status " + result.finding.status}>{reportLabel}</span>}
            </div>
            {result ? <div className="report">
              <p className="hint">{result.modelStatus === "used" ? "模型辅助分析"
                : result.modelStatus === "fallback" ? "部分步骤使用规则回退" : "规则分析"}</p>
              <h3>{result.finding.title}</h3>
              <p>{result.finding.summary}</p>
              {result.finding.evidenceIds.length > 0 && <div className="evidence">
                {result.finding.evidenceIds.map((id) => {
                  const entry = result.logs.find((item) => item.id === id);
                  return <button key={id} onClick={() => showEvidence(id)}>
                    {entry?.service} <code>{entry?.code || entry?.level}</code>
                  </button>;
                })}
              </div>}
              <div className="next-step"><strong>下一步核查</strong><p>{result.finding.nextStep}</p></div>
            </div> : <p className="empty">{busy ? "等待查询结果…" : "排查后会显示初步定位、日志证据和下一步核查方向。"}</p>}
          </section>
        </div>}

        {result && <section className="panel timeline" aria-labelledby="timeline-title">
          <div className="section-heading"><h2 id="timeline-title">日志时间线</h2><span className="hint">{result.logs.length} 条</span></div>
          {result.logs.length === 0 ? <p className="empty">当前查询没有返回日志。</p> : <ol>
            {result.logs.map((entry) => (
              <li id={"log-" + entry.id} tabIndex={-1} key={entry.id} className={selected === entry.id ? "selected" : ""}>
                <time dateTime={entry.timestamp} title={entry.timestamp}>{clock.format(new Date(entry.timestamp))}</time>
                <span className={"level " + entry.level.toLowerCase()}>{entry.level}</span>
                <strong>{entry.service}</strong>
                <div><p>{entry.message}</p><small>{[entry.code, entry.traceId, entry.requestId].filter(Boolean).join(" · ")}</small></div>
              </li>
            ))}
          </ol>}
        </section>}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
