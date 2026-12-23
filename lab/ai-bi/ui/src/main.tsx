import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  App,
  Alert,
  Button,
  ConfigProvider,
  Input,
  Select,
  Spin,
  Switch,
} from "antd";
import {
  ArrowUpRight,
  ArrowUp,
  BookOpen,
  CalendarDays,
  Database,
  History as Clock,
  Layers,
  LayoutGrid,
  MessagesSquare,
  Sparkles,
  Trash2,
  Store,
} from "lucide-react";
import {
  api,
  ask,
  type Answer,
  type Catalog,
  type Health,
  type History,
  type Pin,
  type Report,
  dims,
  shops,
  useStore,
  setKey,
} from "./api";
import { Plot } from "./Chart";
import { Result } from "./Result";
import "./style.css";
const client = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false, staleTime: 30000 },
  },
});
const menu = [
  ["智能问数", MessagesSquare],
  ["我的看板", LayoutGrid],
  ["经营日报", CalendarDays],
  ["查询历史", Clock],
  ["数据字典", Database],
] as const;
const samples = [
  "近 30 天按地区统计销售额，找出下滑最明显的三个城市",
  "各品类销售额占比",
  "近 7 天各渠道退款率",
  "近 30 天每日订单量趋势",
];
function Root() {
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => api<Health>("health", "mall"),
  });
  const [unlocked, unlock] = useState(false),
    [error, fail] = useState("");
  const { source } = useStore();
  if (!health.data)
    return <div className="center">{health.error?.message || <Spin />}</div>;
  if (health.data.private && !unlocked)
    return (
      <div className="center">
        <section>
          <h2>Prism BI · 私有工作区</h2>
          <Input.Password
            placeholder="输入访问密钥，回车登录"
            onPressEnter={async (e) => {
              setKey(e.currentTarget.value);
              try {
                await api("catalog", source);
                unlock(true);
              } catch {
                fail("访问失败，请检查密钥");
              }
            }}
          />
          <p>{error}</p>
        </section>
      </div>
    );
  return <Workspace key={source} health={health.data} />;
}
function Workspace({ health }: { health: Health }) {
  const { source, select, pins, remove } = useStore();
  const [page, go] = useState(0),
    [active, set] = useState<Answer>(),
    [pin, pick] = useState<Pin>();
  const [text, edit] = useState(""),
    [busy, progress] = useState(""),
    [error, fail] = useState(""),
    [follow, context] = useState(false);
  const catalog = useQuery({
    queryKey: ["catalog", source],
    queryFn: () => api<Catalog>("catalog", source),
  });
  const overview = useQuery({
    queryKey: ["overview", source],
    queryFn: () => api<Report>("overview", source),
  });
  const history = useQuery({
    queryKey: ["history", source],
    queryFn: () => api<History[]>("history", source),
    enabled: page === 3,
    staleTime: 0,
  });
  const daily = useQuery({
    queryKey: ["daily", source],
    queryFn: () => api<{ report: string; generated: string }>("daily", source),
    enabled: page === 2,
  });
  const answer =
    active ||
    (overview.data && {
      report: overview.data,
      question: "近 30 天销售额趋势",
    });
  const saved = pins.filter((x) => x.source === source);
  async function query(question: string, useParent: boolean) {
    if (!question.trim() || busy) return;
    progress("正在准备分析");
    fail("");
    try {
      const result = await ask(
        source,
        question,
        useParent ? active?.id : undefined,
        progress,
      );
      pick(undefined);
      set(result);
      context(true);
      edit("");
    } catch (e) {
      fail((e as Error).message);
    } finally {
      progress("");
    }
  }
  function open(a: Answer, p?: Pin) {
    pick(p);
    set(a);
    go(0);
    context(Boolean(a.id));
    edit("");
    fail("");
    window.scrollTo(0, 0);
  }
  async function replay(row: History) {
    progress("读取历史");
    fail("");
    try {
      open({
        question: row.question,
        id: row.id,
        report: await api<Report>("history/" + row.id, source),
      });
    } catch (e) {
      fail((e as Error).message);
    } finally {
      progress("");
    }
  }
  const err =
    error || [overview, null, daily, history, catalog][page]?.error?.message;
  return (
    <div className="layout">
      <aside>
        <div className="logo">
          <i>
            <Layers size={23} />
          </i>
          Prism <b>BI</b>
        </div>
        <div className="sub">数据工作区</div>
        <nav>
          {menu.map(([label, Icon], i) => (
            <button
              disabled={!!busy}
              key={label}
              className={i === page ? "on" : ""}
              onClick={() => {
                go(i);
                fail("");
              }}
            >
              <Icon size={18} />
              {label}
            </button>
          ))}
        </nav>
        <div className="asideBottom">
          <a
            href="https://haolo.cloud/blog/ai-bi/"
            target="_blank"
            rel="noreferrer"
          >
            <BookOpen size={16} />
            实战教程
            <ArrowUpRight size={15} />
          </a>
          <div className="mode">
            <span className="dot" />
            {health.live ? "Spring AI 在线" : "本地规则演练"}
            <small>模拟订单 · 仅供学习</small>
          </div>
        </div>
      </aside>
      <main>
        <header>
          <div>
            <span>工作区　/　</span>
            {menu[page][0]}
          </div>
          <div className="tools">
            <span className="anchor">数据截至 {catalog.data?.anchor}</span>
            <Store size={16} />
            <Select
              value={source}
              disabled={!!busy}
              variant="borderless"
              style={{ width: 142 }}
              options={Object.entries(shops).map(([value, label]) => ({
                value,
                label,
              }))}
              onChange={select}
            />
          </div>
        </header>
        <article>
          {page === 0 ? (
            <>
              <section className="ask">
                <div className="between">
                  <h1>
                    <Sparkles size={21} />
                    今天想分析什么？
                  </h1>
                  {!active?.id && (
                    <small>
                      {health.live ? "Spring AI" : "规则演练 · 模拟订单"}
                    </small>
                  )}
                  {active?.id && (
                    <label>
                      <Switch
                        size="small"
                        checked={follow}
                        onChange={context}
                      />{" "}
                      沿用上次条件
                    </label>
                  )}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void query(text, follow);
                  }}
                >
                  <input
                    aria-label="分析问题"
                    value={text}
                    maxLength={300}
                    onChange={(e) => edit(e.target.value)}
                    placeholder={
                      follow
                        ? "例如，改看华东地区，只看近 7 天"
                        : "例如，近 30 天各地区销售额"
                    }
                  />
                  <Button
                    htmlType="submit"
                    type="primary"
                    loading={!!busy}
                    disabled={!text.trim()}
                    icon={<ArrowUp />}
                  >
                    开始分析
                  </Button>
                </form>
                <div className="samples">
                  {samples.map((q, i) => (
                    <button
                      key={q}
                      disabled={!!busy}
                      onClick={() => void query(q, false)}
                    >
                      {
                        [
                          "地区销售与城市下滑",
                          "品类销售占比",
                          "渠道退款率",
                          "订单量趋势",
                        ][i]
                      }{" "}
                      <ArrowUpRight size={13} />
                    </button>
                  ))}
                </div>
              </section>
              {busy && (
                <p className="progress">
                  <Spin size="small" /> {busy}
                </p>
              )}
            </>
          ) : (
            <h1>{menu[page][0]}</h1>
          )}
          {err && <Alert type="error" title={err} showIcon />}
          {page === 0 &&
            (answer ? (
              <Result
                key={answer.id || pin?.key || "overview"}
                answer={answer}
                initial={pin?.chart}
              />
            ) : (
              !err && <Spin />
            ))}
          {page === 1 && (
            <>
              <p>
                仅在本浏览器保存，所有店铺合计最多 12 张快照。点击标题重新打开。
              </p>
              <div className="board">
                {saved.map((p) => (
                  <section key={p.key}>
                    <div className="between">
                      <button onClick={() => open(p.answer, p)}>
                        {p.answer.question} ↗
                      </button>
                      <Button
                        aria-label="移除快照"
                        type="text"
                        onClick={() => remove(p.key)}
                        icon={<Trash2 />}
                      />
                    </div>
                    <small>
                      {p.answer.report.start} 至 {p.answer.report.end}
                    </small>
                    <Plot report={p.answer.report} type={p.chart} />
                  </section>
                ))}
              </div>
              {!saved.length && (
                <section className="empty">
                  在智能问数中点击「存到看板」，这里会保留当前图表和数据。
                </section>
              )}
            </>
          )}
          {page === 2 &&
            (daily.data ? (
              <>
                <p>
                  每日
                  08:00（北京时间）和服务启动时生成，使用最新样本日。最近生成于{" "}
                  {new Date(daily.data.generated).toLocaleString("zh-CN")}
                </p>
                <Result
                  answer={{
                    report: JSON.parse(daily.data.report),
                    question: "单日经营概况与品类贡献",
                  }}
                />
              </>
            ) : (
              !err && <Spin />
            ))}
          {page === 3 && (
            <>
              <p>
                保留约 7 天，最多显示最近 40
                条。打开成功记录会按原计划重新查询。
              </p>
              <section>
                {history.data?.map((row) => (
                  <div key={row.id} className="record">
                    <div>
                      <strong>{row.question}</strong>
                      <small>
                        {new Date(row.created).toLocaleString("zh-CN")} ·{" "}
                        {row.elapsed} ms
                      </small>
                    </div>
                    {row.state === "ok" ? (
                      <Button
                        disabled={!!busy}
                        onClick={() => void replay(row)}
                      >
                        打开分析
                      </Button>
                    ) : (
                      <span className="bad">未完成</span>
                    )}
                  </div>
                ))}
                {!history.data?.length && !err && (
                  <div className="empty">
                    {history.isLoading ? "读取中…" : "暂无查询记录"}
                  </div>
                )}
              </section>
            </>
          )}
          {page === 4 && catalog.data && (
            <>
              <p>
                通过右上角切换已配置的数据源。统计时间以模拟店铺最后一个支付日为准，最多查询
                90 天。
              </p>
              <section>
                <h3>
                  {shops[source]} · {source === "mall" ? "MySQL" : "PostgreSQL"}
                </h3>
                {Object.entries(catalog.data.terms).map(([k, v]) => (
                  <div className="dict" key={k}>
                    <code>{k}</code>
                    {v}
                  </div>
                ))}
              </section>
              <section>
                <h3>支持的筛选条件</h3>
                {Object.entries(catalog.data.filters).map(([k, v]) => (
                  <div className="dict" key={k}>
                    <b>{dims[k as keyof typeof dims]}</b>
                    {v.join("、")}
                  </div>
                ))}
              </section>
            </>
          )}
        </article>
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(
  <ConfigProvider
    theme={{
      token: {
        colorPrimary: "#5855e6",
        borderRadius: 9,
        fontFamily: 'Inter,"Microsoft Yahei",sans-serif',
      },
    }}
  >
    <QueryClientProvider client={client}>
      <App>
        <Root />
      </App>
    </QueryClientProvider>
  </ConfigProvider>,
);
