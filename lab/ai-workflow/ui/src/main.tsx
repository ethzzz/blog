import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { addEdge, useNodesState, useEdgesState } from "@xyflow/react";
import {
  ChevronDown,
  CircleAlert,
  History,
  Layers3,
  Play,
  Save,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import "@xyflow/react/dist/style.css";
import "./style.css";
import { api, authorize, monitor } from "./api";
import { Editor, Glyph } from "./Canvas";
import {
  examples,
  palette,
  serialize,
  statuses,
  toEdges,
  toNodes,
  type FlowNode,
  type Graph,
  type Health,
  type Kind,
  type Run,
  type Version,
} from "./types";

const draftKey = "flowdesk.draft.v1";
function initial() {
  try {
    const local = JSON.parse(localStorage.getItem(draftKey) || "null");
    if (local?.graph?.nodes && local.graph.edges)
      return local as (typeof examples)[number];
  } catch {
    /* A broken local draft can be replaced by the example. */
  }
  return examples[0];
}
const draft = initial();
const fields: Record<Kind, string> = {
  start: "运行输入",
  ai: "提示词",
  condition: "上游输出包含",
  http: "查询参数 q",
  map: "每行模板",
  text: "文本模板",
  end: "返回内容",
};
type Tab = "配置" | "运行" | "历史";
function App() {
  const [nodes, setNodes, onNodesChange] = useNodesState(toNodes(draft.graph));
  const [edges, setEdges, onEdgesChange] = useEdgesState(toEdges(draft.graph));
  const [name, setName] = useState(draft.graph.name);
  const [input, setInput] = useState(draft.input);
  const [tab, setTab] = useState<Tab>("配置");
  const [focus, setFocus] = useState(
    draft.graph.nodes.find((n) => n.kind === "ai")?.id ||
      draft.graph.nodes[0]?.id ||
      "",
  );
  const [epoch, setEpoch] = useState(0);
  const [saved, setSaved] = useState<{ id: number; fingerprint: string }>();
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState("");
  const [run, setRun] = useState<Run>();
  const [error, setError] = useState("");
  const [versions, setVersions] = useState<Version[]>([]);
  const [history, setHistory] = useState<Run[]>([]);
  const [health, setHealth] = useState<Health>();
  const [unlocked, setUnlocked] = useState(false);
  const [secret, setSecret] = useState("");
  const selected = nodes.find((node) => node.id === focus);
  const graph = serialize(name, nodes, edges);
  const fingerprint = JSON.stringify(graph);
  const current = saved?.fingerprint === fingerprint ? saved.id : undefined;
  const running = Boolean(active);
  const locked = busy || running;
  const currentRun = run?.version === current ? run : undefined;
  useEffect(() => {
    api<Health>("health")
      .then((info) => {
        setHealth(info);
        setUnlocked(!info.private);
      })
      .catch(() => setError("服务连接失败，请刷新页面重试"));
  }, []);
  useEffect(() => {
    localStorage.setItem(
      draftKey,
      JSON.stringify({ graph: JSON.parse(fingerprint), input }),
    );
  }, [fingerprint, input]);
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let failures = 0;
    const close = monitor(active, async () => {
      try {
        const next = await api<Run>("runs/" + active);
        if (disposed) return true;
        setRun(next);
        failures = 0;
        if (next.state !== "running") {
          setActive("");
          return true;
        }
      } catch {
        if (!disposed && ++failures >= 4) {
          setActive("");
          setError("暂时无法读取进度，请从历史记录查看结果");
          return true;
        }
      }
      return false;
    });
    return () => {
      disposed = true;
      close();
    };
  }, [active]);

  async function action(task: () => Promise<void>) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await task();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (current) return current;
    const { id } = await api<{ id: number }>("versions", graph);
    setSaved({ id, fingerprint });
    return id;
  }
  async function execute(resume?: Run) {
    if (!input.trim()) {
      setTab("运行");
      throw new Error("请先填写运行输入");
    }
    const version = await save();
    const result = await api<{ id: string }>("runs", {
      version,
      input,
      resume: resume?.id,
    });
    setRun(undefined);
    setTab("运行");
    setActive(result.id);
  }
  function load(data: Graph, value: string, version?: number) {
    setNodes(toNodes(data));
    setEdges(toEdges(data));
    setName(data.name);
    setInput(value);
    setFocus(
      data.nodes.find((node) => node.kind === "ai")?.id ||
        data.nodes[0]?.id ||
        "",
    );
    setRun(undefined);
    setSaved(
      version
        ? {
            id: version,
            fingerprint: JSON.stringify(
              serialize(data.name, toNodes(data), toEdges(data)),
            ),
          }
        : undefined,
    );
    setEpoch((count) => count + 1);
    setTab("配置");
    setError("");
  }
  function allowReplace() {
    const unchanged = examples.some(
      (item) =>
        JSON.stringify(
          serialize(item.graph.name, toNodes(item.graph), toEdges(item.graph)),
        ) === fingerprint,
    );
    return (
      Boolean(current) ||
      unchanged ||
      window.confirm("当前草稿会被替换。继续载入吗？")
    );
  }
  async function restore(version: number, runId?: string) {
    if (!allowReplace()) return;
    const graph = await api<Graph>("versions/" + version);
    const past = runId ? await api<Run>("runs/" + runId) : undefined;
    load(graph, past?.input ?? input, version);
    if (past) {
      setRun(past);
      setTab("运行");
      if (past.state === "running") setActive(past.id);
    }
  }
  function changeTab(next: Tab) {
    if (next === "历史")
      void action(async () => {
        const [entries, revisions] = await Promise.all([
          api<Run[]>("runs"),
          api<Version[]>("versions"),
        ]);
        setHistory(entries);
        setVersions(revisions);
        setTab(next);
      });
    else setTab(next);
  }
  function insert(kind: Kind, x: number, y: number) {
    if (locked) return;
    if (nodes.length >= 30) {
      setError("最多 30 个节点");
      return;
    }
    if (kind === "start" && nodes.some((n) => n.data.kind === "start")) {
      setError("画布上已有开始节点");
      return;
    }
    const id = "n_" + crypto.randomUUID().slice(0, 8);
    const node: FlowNode = {
      id,
      position: { x, y },
      type: "block",
      data: { kind, label: palette[kind].title, text: palette[kind].text },
    };
    setNodes((all) => [...all, node]);
    setFocus(id);
    setTab("配置");
    setError("");
    setEpoch((value) => value + 1);
  }
  function change(data: Partial<FlowNode["data"]>) {
    setNodes((all) =>
      all.map((node) =>
        node.id === focus ? { ...node, data: { ...node.data, ...data } } : node,
      ),
    );
  }
  function remove() {
    setNodes((all) => all.filter((n) => n.id !== focus));
    setEdges((all) =>
      all.filter((e) => e.source !== focus && e.target !== focus),
    );
    setFocus("");
  }
  const nodeStates = new Map(
    currentRun?.steps.map((step) => [step.id, step.state]),
  );
  const shown = nodes.map((n) => ({
    ...n,
    selected: focus === n.id,
    data: { ...n.data, state: nodeStates.get(n.id) },
  }));
  const output = currentRun?.steps.filter(
    (step) =>
      step.state === "ok" &&
      nodes.some((n) => n.id === step.id && n.data.kind === "end"),
  );
  const live = health?.live;
  function showMobilePanel() {
    if (window.matchMedia("(max-width:800px)").matches) {
      document
        .querySelector(".inspector")
        ?.scrollIntoView({ behavior: "smooth" });
    }
  }

  return (
    <div className="app">
      <header className="bar">
        <div className="brand">
          <span>
            <Layers3 size={22} />
          </span>
          Flowdesk
        </div>
        <div className="identity">
          <input
            aria-label="工作流名称"
            value={name}
            maxLength={60}
            disabled={locked}
            onChange={(e) => setName(e.target.value)}
          />
          <small>{current ? "已保存 · V" + current : "本地草稿"}</small>
        </div>
        <div className="commands">
          <button
            className="outline"
            disabled={locked}
            onClick={() =>
              action(async () => {
                await save();
              })
            }
          >
            <Save />
            保存版本
          </button>
          <button
            className="primary"
            disabled={locked || !unlocked}
            onClick={() => {
              showMobilePanel();
              void action(() => execute());
            }}
          >
            <Play fill="currentColor" />
            {running ? "运行中" : "运行流程"}
          </button>
        </div>
      </header>
      {error && (
        <div role="alert" className="alert">
          <CircleAlert size={18} />
          {error}
          <button aria-label="关闭" onClick={() => setError("")}>
            <X size={17} />
          </button>
        </div>
      )}
      {health?.private && !unlocked && (
        <div className="veil">
          <form
            className="unlock"
            onSubmit={(event) => {
              event.preventDefault();
              void action(async () => {
                authorize(secret);
                await api("versions");
                setSecret("");
                setUnlocked(true);
              });
            }}
          >
            <h2>进入私有工作台</h2>
            <input
              aria-label="访问密钥"
              placeholder="访问密钥"
              type="password"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              required
            />
            <button className="primary">进入</button>
          </form>
        </div>
      )}
      <main>
        <Editor
          epoch={epoch}
          nodes={shown}
          edges={edges}
          insert={insert}
          onTemplate={(index) => {
            if (!locked && allowReplace())
              load(examples[index].graph, examples[index].input);
          }}
          onNodesChange={locked ? undefined : onNodesChange}
          onEdgesChange={locked ? undefined : onEdgesChange}
          nodesDraggable={!locked}
          nodesConnectable={!locked}
          elementsSelectable={!locked}
          onNodeClick={(_, node) => {
            setFocus(node.id);
            setTab("配置");
            showMobilePanel();
          }}
          onPaneClick={() => setFocus("")}
          onConnect={(connection) => {
            if (!locked) setEdges((all) => addEdge(connection, all));
          }}
        />
        <aside className="inspector">
          <nav>
            {(["配置", "运行", "历史"] as const).map((label, i) => {
              const Icon = [SlidersHorizontal, Play, History][i];
              return (
                <button
                  key={label}
                  className={tab === label ? "chosen" : ""}
                  disabled={busy || (running && label === "历史")}
                  onClick={() => changeTab(label)}
                >
                  <Icon size={16} />
                  {label}
                </button>
              );
            })}
          </nav>
          <div className="scroll">
            {tab === "配置" &&
              (selected ? (
                <fieldset disabled={locked}>
                  <div className="title">
                    <Glyph kind={selected.data.kind} />
                    <h2>{palette[selected.data.kind].title}</h2>
                    <button
                      title="删除节点"
                      aria-label="删除节点"
                      className="delete"
                      onClick={remove}
                    >
                      <Trash2 size={17} />
                    </button>
                  </div>
                  <label>
                    节点名称
                    <input
                      value={selected.data.label}
                      maxLength={40}
                      onChange={(e) => change({ label: e.target.value })}
                    />
                  </label>
                  {selected.data.kind !== "start" && (
                    <>
                      <label>
                        {fields[selected.data.kind]}
                        <textarea
                          rows={selected.data.kind === "ai" ? 5 : 3}
                          maxLength={1500}
                          value={selected.data.text}
                          onChange={(e) => change({ text: e.target.value })}
                        />
                      </label>
                      <div className="variables">
                        {[
                          "prev",
                          "input",
                          ...(selected.data.kind === "map" ? ["item"] : []),
                          ...new Set(
                            edges
                              .filter((e) => e.target === focus)
                              .map((e) => e.source),
                          ),
                        ].map((key) => (
                          <button
                            key={key}
                            title={"插入 " + key}
                            onClick={() =>
                              change({
                                text: selected.data.text + "{{" + key + "}}",
                              })
                            }
                          >
                            {"{{" + key + "}}"}
                          </button>
                        ))}
                      </div>
                      {selected.data.kind === "ai" && (
                        <p className="note">
                          {live
                            ? "模型网关已接入，运行时发送展开的提示词。"
                            : "演练模式按上游文本中的故障关键词分类。接入模型后，提示词会参与生成。"}
                        </p>
                      )}
                      {selected.data.kind === "condition" && (
                        <p className="note">
                          匹配时走左侧出口，否则走右侧出口。
                        </p>
                      )}
                      {selected.data.kind === "http" && (
                        <p className="note">
                          {health?.customLookup
                            ? "查询已配置的 GET 服务。"
                            : "GET /api/sla 根据优先级返回响应时限。"}
                        </p>
                      )}
                      {selected.data.kind === "map" && (
                        <p className="note">
                          逐行处理上游文本，最多 20 个非空行。
                        </p>
                      )}
                    </>
                  )}
                  {edges.some((e) => e.target === focus) && (
                    <div className="incoming">
                      <small>输入连接</small>
                      {edges
                        .filter((e) => e.target === focus)
                        .map((edge) => (
                          <div key={edge.id}>
                            {
                              nodes.find((n) => n.id === edge.source)?.data
                                .label
                            }
                            {edge.sourceHandle === "yes"
                              ? " · 匹配"
                              : edge.sourceHandle === "no"
                                ? " · 否则"
                                : ""}
                            <button
                              aria-label="断开连接"
                              title="断开连接"
                              onClick={() =>
                                setEdges((all) =>
                                  all.filter((e) => e.id !== edge.id),
                                )
                              }
                            >
                              <X size={15} />
                            </button>
                          </div>
                        ))}
                    </div>
                  )}
                </fieldset>
              ) : (
                <p className="note">
                  选择一个节点编辑配置，拖动节点底部的连接点到下一节点顶部即可连线。
                </p>
              ))}
            {tab !== "历史" && (
              <div className="inputBox">
                <label>
                  运行输入
                  <textarea
                    disabled={locked}
                    rows={4}
                    maxLength={2000}
                    value={input}
                    placeholder="输入要处理的内容"
                    onChange={(e) => setInput(e.target.value)}
                  />
                </label>
                <div className="choices">
                  <button
                    disabled={locked}
                    onClick={() => setInput(examples[0].input)}
                  >
                    紧急示例
                  </button>
                  <button
                    disabled={locked}
                    onClick={() => setInput("客户咨询：如何更改账户头像？")}
                  >
                    常规示例
                  </button>
                </div>
              </div>
            )}
            {tab === "运行" &&
              (currentRun ? (
                <>
                  <div className="runTitle">
                    <h2>{statuses[currentRun.state]}</h2>
                    <small>V{currentRun.version}</small>
                  </div>
                  {currentRun.input !== input && (
                    <p className="note">上次输入 · {currentRun.input}</p>
                  )}
                  {output?.map((step) => (
                    <div key={step.id} className="result">
                      <strong>{step.label}</strong>
                      <p>{step.output}</p>
                    </div>
                  ))}
                  {["failed", "interrupted"].includes(currentRun.state) && (
                    <button
                      className="outline"
                      disabled={locked || input !== currentRun.input}
                      onClick={() => action(() => execute(currentRun))}
                    >
                      从原输入续跑
                    </button>
                  )}
                  {currentRun.steps.map((step) => (
                    <details key={step.id} open={step.state === "failed"}>
                      <summary>
                        <span className={"dot " + step.state} />
                        {step.label}
                        <small>{statuses[step.state]}</small>
                        <ChevronDown size={14} />
                      </summary>
                      <div className="detail">
                        输入<p>{step.input || "—"}</p>输出
                        <p>{step.output || "—"}</p>
                        {step.ms} ms · 执行 {step.attempts} 次
                      </div>
                    </details>
                  ))}
                </>
              ) : (
                <p className="note">
                  {running
                    ? "正在读取执行进度…"
                    : "点击「运行流程」查看各节点的输入、输出和耗时。"}
                </p>
              ))}
            {tab === "历史" && (
              <>
                <p className="note">
                  本浏览器最近 7 天的记录，各显示最近 30 条。时间为 UTC。
                </p>
                <h2>运行记录</h2>
                {!history.length && <p className="note">暂无运行记录</p>}
                {history.map((record) => (
                  <button
                    className="record"
                    key={record.id}
                    disabled={locked}
                    onClick={() =>
                      action(() => restore(record.version, record.id))
                    }
                  >
                    <span>
                      {statuses[record.state]} · V{record.version}
                    </span>
                    <small>{record.created}</small>
                    <em>{record.input}</em>
                  </button>
                ))}
                <h2>已保存版本</h2>
                {!versions.length && <p className="note">暂无已保存版本</p>}
                {versions.map((v) => (
                  <button
                    className="record"
                    disabled={locked}
                    key={v.id}
                    onClick={() => action(() => restore(v.id))}
                  >
                    <span>
                      V{v.id} · {v.name}
                    </span>
                    <small>{v.created}</small>
                  </button>
                ))}
              </>
            )}
          </div>
        </aside>
      </main>
      <footer>
        <span className="mode">
          <i />
          {!health ? "正在连接" : live ? "模型网关" : "本地规则演练"}
        </span>
        <span>
          {nodes.length} 个节点 · {edges.length} 条连线
        </span>
        <a
          href="https://haolo.cloud/blog/ai-workflow/"
          target="_blank"
          rel="noreferrer"
        >
          实战教程
        </a>
      </footer>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
