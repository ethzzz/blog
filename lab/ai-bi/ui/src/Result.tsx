import { useState } from "react";
import { Button, Segmented, App, Modal } from "antd";
import {
  ArrowDownRight,
  ArrowUpRight,
  Bookmark,
  ChartNoAxesCombined,
  Code2,
  Download,
  Printer,
  Sparkles,
  Wallet,
  ShoppingBag,
  Receipt,
  RotateCcw,
  Table2,
} from "lucide-react";
import {
  type Answer,
  type Metric,
  type Chart,
  metrics,
  dims,
  fmt,
  diff,
  excel,
  useStore,
  shops,
} from "./api";
import { Plot } from "./Chart";

export function Result({
  answer,
  initial,
}: {
  answer: Answer;
  initial?: Chart;
}) {
  const { report: r } = answer,
    p = r.plan,
    m = p.metric,
    t = r.total;
  const [chart, change] = useState<Chart>(
    initial || (p.chart === "pie" && r.rows.length > 10 ? "bar" : p.chart),
  );
  const [table, toggle] = useState(false),
    [sql, show] = useState(false);
  const { message } = App.useApp();
  const { save, source } = useStore();
  const pin = () => {
    save({ source, chart, answer, key: source + JSON.stringify(p) });
    message.success("已保存快照到我的看板");
  };
  const lead = r.rows[0],
    filters = Object.values(p.filters);
  const cards: Metric[] = ["gmv", "orders", "aov", "refund"];
  if (m === "net") cards[0] = "net";
  const title =
    metrics[m] +
    (p.dimension === "day" ? "趋势" : " · 按" + dims[p.dimension] + "对比");
  const by =
    p.sort === "decline"
      ? "下降最多"
      : p.sort === "rise"
        ? "增量最大"
        : p.sort === "value"
          ? "数值最高"
          : "";
  const icon = [Wallet, ShoppingBag, Receipt, RotateCcw];
  return (
    <>
      <div className="resultTitle">
        <div>
          <h2>{answer.question}</h2>
          <small>
            {shops[source]}　{r.start} 至 {r.end}　对比前 {p.days} 天 ·{" "}
            {filters.length ? filters.join(" / ") : "全部订单"}
          </small>
        </div>
        <div className="actions">
          <Button icon={<Code2 />} onClick={() => show(true)}>
            查看 SQL
          </Button>
          <Button icon={<Bookmark />} onClick={pin}>
            存到看板
          </Button>
          <Button
            icon={<Download />}
            onClick={() => excel(r).catch(() => message.error("导出失败"))}
          >
            Excel
          </Button>
          <Button icon={<Printer />} onClick={() => window.print()}>
            PDF
          </Button>
        </div>
      </div>
      <div className="cards">
        {cards.map((k, i) => {
          const Icon = icon[i],
            a = t.current[k],
            b = t.previous[k],
            good = k === "refund" ? a <= b : a >= b;
          return (
            <section key={k} className={"stat color" + i}>
              <div className="between">
                <span>{metrics[k]}</span>
                <i>
                  <Icon size={17} />
                </i>
              </div>
              <strong>{fmt(a, k)}</strong>
              <small>
                较前期{" "}
                <b className={good ? "good" : "bad"}>
                  {b !== 0 &&
                    a !== b &&
                    (a > b ? (
                      <ArrowUpRight size={14} />
                    ) : (
                      <ArrowDownRight size={14} />
                    ))}
                  {diff(a, b)}
                </b>
              </small>
            </section>
          );
        })}
      </div>
      <div className="analysis">
        <section className="visual">
          <div className="between wrap">
            <h3>
              <ChartNoAxesCombined />
              {title}
            </h3>
            <Segmented
              size="small"
              options={[
                { label: "折线", value: "line" },
                { label: "柱状", value: "bar" },
                ...(["gmv", "net", "orders"].includes(m) && r.rows.length <= 10
                  ? [{ label: "饼图", value: "pie" }]
                  : []),
                { label: "表格", value: "table" },
              ]}
              value={table ? "table" : chart}
              onChange={(v) => {
                toggle(v === "table");
                if (v !== "table") change(v as Chart);
              }}
            />
          </div>
          {table ? (
            <Details answer={answer} />
          ) : (
            <Plot report={r} type={chart} />
          )}
          <small>
            {p.dimension === "day"
              ? "前期数据按同一相对日对齐"
              : "两期按同一维度对比"}{" "}
            · {r.rows.length} 组
            {p.limit || ["decline", "rise"].includes(p.sort)
              ? " · 排名仅影响分组，指标卡显示筛选后的总计"
              : ""}
            {chart === "pie" ? " · 占比按展示行计算" : ""}
          </small>
        </section>
        <section className="insight">
          <h3>
            <Sparkles />
            经营洞察
          </h3>
          <p>
            {p.days} 天内{metrics[m]}为 <b>{fmt(t.current[m], m)}</b>，
            {t.previous[m]
              ? "较前期 " + diff(t.current[m], t.previous[m])
              : "前期无可比基数"}
            。
            {lead && by && (
              <>
                其中{by}的是 <b>{lead.name}</b>，本期 {fmt(lead.current[m], m)}
                。
              </>
            )}
          </p>
          <h4>
            销售额下滑城市 <small>按减少金额</small>
          </h4>
          {r.drops.length ? (
            r.drops.map((d, i) => (
              <div className="drop" key={d.name}>
                <div className="between">
                  <b>
                    <em>{i + 1}</em>
                    {d.name}
                  </b>
                  <strong>−{fmt(d.loss)}</strong>
                </div>
                <small>
                  订单量影响 {fmt(-d.volume)} · 客单价影响 {fmt(-d.price)}
                </small>
              </div>
            ))
          ) : (
            <small>所选范围内没有下滑城市</small>
          )}
          <div className="fine">按前期均价拆解销售额变化，仅说明数值贡献。</div>
        </section>
      </div>
      {r.alerts.length > 0 && (
        <details className="note">
          <summary>
            异常提醒 · {r.alerts.length} 组{metrics[m]}变动达到 30%
          </summary>
          <p>前期至少 10 笔订单，按排名截取前的全部分组检测。</p>
          {r.alerts.map((a) => (
            <p key={a}>{a}</p>
          ))}
        </details>
      )}
      {!table && (
        <section className="detail">
          <h3>
            <Table2 />
            分组明细
          </h3>
          <Details answer={answer} />
        </section>
      )}
      <Modal
        open={sql}
        onCancel={() => show(false)}
        footer={null}
        title="查询依据"
        width={690}
      >
        <h4>参数化 SQL</h4>
        <pre>
          {r.query.sql.replaceAll(
            / (FROM|GROUP BY|LIMIT|WHERE|AND) /g,
            "\n$1 ",
          )}
        </pre>
        <p>参数　{r.query.parameters.join("　")}</p>
        <h4>分析计划</h4>
        <pre>{JSON.stringify(p, null, 2)}</pre>
        {answer.terms?.length && (
          <>
            <h4>向量检索命中</h4>
            {answer.terms.map((t) => (
              <p key={t}>{t}</p>
            ))}
          </>
        )}
      </Modal>
    </>
  );
}
function Details({ answer: { report: r } }: { answer: Answer }) {
  const m = r.plan.metric;
  return (
    <div className="table">
      <table>
        <thead>
          <tr>
            {[
              dims[r.plan.dimension],
              metrics[m],
              "前期",
              "变化率",
              "订单量（笔）",
              "净销售额（元）",
            ].map((t) => (
              <th key={t}>{t}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {r.rows.map(({ name, current: a, previous: b }) => (
            <tr key={name}>
              <td>{name}</td>
              <td>{fmt(a[m], m)}</td>
              <td>{fmt(b[m], m)}</td>
              <td>{diff(a[m], b[m])}</td>
              <td>{a.orders}</td>
              <td>{fmt(a.net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!r.rows.length && <div className="empty">没有匹配的分组</div>}
    </div>
  );
}
