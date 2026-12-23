import { useEffect, useRef, useState } from "react";
import { App, Button, Input, Modal, Rate, Tag } from "antd";
import {
  ArrowUp,
  Check,
  Headphones,
  Package,
  RotateCcw,
  Sparkles,
  Truck,
  UserRound,
  ClipboardList,
} from "lucide-react";
import {
  api,
  sendChat,
  labels,
  money,
  summary,
  type Ticket,
  type Desk,
  type Act,
} from "./api";
import { Goods } from "./Goods";

export type Props = {
  d: Desk;
  act: Act;
  busy: boolean;
  refresh: () => Promise<unknown>;
};
type Panel = Props & { t: Ticket; agent: boolean };
export function Robot() {
  return (
    <span className="avatar robot">
      <svg viewBox="0 0 40 40">
        <path d="M20 14V8" stroke="currentColor" strokeWidth="2" />
        <circle cx="20" cy="7" r="2.5" fill="currentColor" />
        <rect x="7" y="12" width="26" height="21" rx="9" fill="currentColor" />
        <path
          d="M15 20v3m10-3v3m-8 4q3 2 6 0"
          stroke="#087968"
          strokeWidth="2.5"
          fill="none"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}
export function Review({
  t,
  act,
  busy,
}: {
  t: Ticket;
  act: Act;
  busy: boolean;
}) {
  const [mode, show] = useState(""),
    [reason, edit] = useState("");
  const { message } = App.useApp();
  if (t.refund !== "pending") return null;
  return (
    <div className="review">
      <strong>待审核 · {money(t.cents)}</strong>
      <p>{t.reason}</p>
      <div className="flex gap-2">
        <Button type="primary" onClick={() => show("approve")}>
          通过退款
        </Button>
        <Button onClick={() => show("reject")}>驳回</Button>
      </div>
      <Modal
        open={!!mode}
        title={mode === "approve" ? "确认通过退款" : "说明驳回原因"}
        okText="确认审核"
        cancelText="取消"
        confirmLoading={busy}
        onCancel={() => show("")}
        onOk={async () => {
          try {
            await act({ op: mode, id: t.id, text: reason });
            show("");
            message.success("已提交审核结果");
          } catch (e) {
            message.error((e as Error).message);
          }
        }}
      >
        {mode === "approve" ? (
          <p>
            订单 {t.id} 将模拟退回 {money(t.cents)}，不会发生真实转账。
          </p>
        ) : (
          <Input.TextArea
            value={reason}
            maxLength={160}
            onChange={(e) => edit(e.target.value)}
          />
        )}
      </Modal>
    </div>
  );
}
export function Info({ t, d, agent, act, busy }: Panel) {
  const p = d.products.find((p) => p.id === t.sku)!,
    member = d.members.find((m) => m.id === t.buyer)!;
  const [note, edit] = useState(t.note);
  const { message } = App.useApp();
  return (
    <aside className="info">
      {agent && (
        <>
          <h3>
            <UserRound />
            客户资料
          </h3>
          <b>
            {member.name} · {member.level}
          </b>
          <p>
            {t.city} · {d.tickets.filter((x) => x.buyer === member.id).length}{" "}
            笔订单
          </p>
        </>
      )}
      <h3>
        <Package />
        订单详情
      </h3>
      <Goods t={t} item={p} />
      <div className="pairs">
        <p>
          订单编号<b>{t.id}</b>
        </p>
        <p>
          下单日期<b>{t.date}</b>
        </p>
        <p>
          售后状态<b>{labels[t.refund]}</b>
        </p>
      </div>
      {agent && <Review t={t} act={act} busy={busy} />}
      {t.decision && <p>{t.decision}</p>}
      <h3>
        <Truck />
        物流轨迹
      </h3>
      <div className="trail">
        {t.track
          .slice()
          .reverse()
          .map((line, i) => (
            <div key={line + i}>{line}</div>
          ))}
      </div>
      {agent ? (
        <>
          <h3>
            <ClipboardList />
            会话摘要
          </h3>
          <p>{summary(t)}</p>
          <h3>内部备注</h3>
          <Input.TextArea
            placeholder="仅客服与管理员可见"
            rows={2}
            value={note}
            maxLength={400}
            onChange={(e) => edit(e.target.value)}
          />
          <Button
            className="mt-2"
            disabled={busy || !note.trim()}
            onClick={() =>
              act({ op: "note", id: t.id, text: note })
                .then(() => message.success("备注已保存"))
                .catch((e) => message.error(e.message))
            }
          >
            保存备注
          </Button>
        </>
      ) : (
        <>
          <h3>
            <RotateCcw />
            售后说明
          </h3>
          <p>
            下单后 {d.days} 天内可申请。{d.policy}
          </p>
        </>
      )}
    </aside>
  );
}
function Chat({ d, t, act, agent, busy, refresh }: Panel) {
  const [text, edit] = useState(""),
    [pending, set] = useState(""),
    [modal, show] = useState(false),
    [why, reason] = useState(""),
    [source, cite] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const { message } = App.useApp();
  const member = d.members.find((m) => m.id === t.buyer)!,
    p = d.products.find((p) => p.id === t.sku)!;
  const disabled = busy || !!pending;
  const locked = agent && t.mode !== "human";
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [t.messages.length, t.messages.at(-1)?.at, pending]);
  async function command(op: string, value?: number) {
    try {
      await act({ op, id: t.id, text: why, value });
      show(false);
      reason("");
    } catch (e) {
      message.error((e as Error).message);
    }
  }
  async function submit(q: string) {
    if (!q.trim() || disabled || locked) return;
    try {
      set("正在发送");
      if (agent) await act({ op: "reply", id: t.id, text: q });
      else await sendChat(t.buyer, t.id, q, set);
      edit("");
      cite("");
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      set("");
      await refresh();
    }
  }
  async function suggest() {
    set("生成建议中");
    try {
      const result = await api<{ text: string; citation: string }>(
        "suggest",
        "agent",
        t.buyer,
        { id: t.id },
      );
      edit(result.text.slice(0, 500));
      cite(result.citation);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      set("");
    }
  }
  const active = t.mode === "human" || t.mode === "waiting";
  return (
    <section className="thread">
      <div className="threadHead">
        {agent ? (
          <span className="avatar buyer">{member.name[0]}</span>
        ) : active ? (
          <span className="avatar">
            <Headphones />
          </span>
        ) : (
          <Robot />
        )}
        <div className="grow">
          <strong>
            {agent
              ? member.name
              : active
                ? "人工客服 · 小栖"
                : "小栖 · 智能助手"}
          </strong>
          <small>
            {agent ? t.id + " · " + p.name : labels[t.mode] + " · " + p.name}
          </small>
        </div>
        {agent ? (
          locked ? (
            <Button
              type="primary"
              disabled={disabled}
              onClick={() => command("take")}
            >
              接管会话
            </Button>
          ) : (
            <div className="flex gap-1">
              <Button disabled={disabled} onClick={() => command("release")}>
                交回 AI
              </Button>
              <Button disabled={disabled} onClick={() => command("close")}>
                结束服务
              </Button>
            </div>
          )
        ) : (
          <Button
            disabled={disabled || active}
            icon={<Headphones size={15} />}
            onClick={() => command("handoff")}
          >
            {active ? labels[t.mode] : "转人工"}
          </Button>
        )}
      </div>
      <div className="messages" ref={log} role="log" aria-label="会话消息">
        {!agent && (
          <div className="line">
            <Robot />
            <div className="bubble">
              您好，{member.name}！我是栖集的智能助手小栖。
              <br />
              已为您关联 <b>{p.name}</b>，想了解什么呢？
            </div>
          </div>
        )}
        {!agent && !t.messages.length && (
          <div className="welcome">
            <div className="font-semibold">您可能想问</div>
            {[
              "我的订单到哪里了？",
              "这个商品有什么特点？",
              "如何申请退款？",
              "电子发票怎么开？",
            ].map((q, i) => (
              <button key={q} disabled={disabled} onClick={() => submit(q)}>
                <span>0{i + 1}</span>
                {q}
                <span>↗</span>
              </button>
            ))}
          </div>
        )}
        {agent && !t.messages.length && (
          <div className="muted text-center">暂无历史消息</div>
        )}
        {t.messages.map((m, i) => {
          const mine = m.who === (agent ? "agent" : "buyer");
          return m.who === "system" ? (
            <div key={i} className="notice">
              {m.text}
            </div>
          ) : (
            <div key={i} className={"line " + (mine ? "me" : "")}>
              {m.who === "bot" ? (
                <Robot />
              ) : (
                <span className={"avatar " + m.who}>
                  {m.who === "buyer" ? (
                    member.name[0]
                  ) : (
                    <Headphones size={17} />
                  )}
                </span>
              )}
              <div className="packet">
                <small>
                  {
                    { buyer: member.name, bot: "小栖 AI", agent: "人工客服" }[
                      m.who
                    ]
                  }{" "}
                  ·{" "}
                  {new Date(m.at).toLocaleTimeString("zh-CN", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </small>
                <div className="bubble">{m.text}</div>
              </div>
            </div>
          );
        })}
        {pending && <div className="notice">{pending}…</div>}
      </div>
      {!agent && t.mode === "closed" && (
        <div className="rating">
          {t.rating ? "已评价" : "本次服务满意吗？"}{" "}
          <Rate
            disabled={!!t.rating || busy}
            allowClear={false}
            value={t.rating}
            onChange={(n) => command("rate", n)}
          />
        </div>
      )}
      <div className="composer">
        {agent ? (
          <div className="shortcuts">
            <button disabled={disabled} onClick={suggest}>
              <Sparkles />
              生成建议回复
            </button>
            <small>{source && "草稿依据 · " + source}</small>
          </div>
        ) : (
          <div className="shortcuts">
            <button
              disabled={disabled}
              onClick={() => submit("帮我查一下物流进度")}
            >
              <Truck />
              查物流
            </button>
            <button
              disabled={disabled}
              onClick={() => submit("介绍一下商品规格")}
            >
              <Package />
              商品咨询
            </button>
            <button
              disabled={disabled || !["none", "rejected"].includes(t.refund)}
              onClick={() => show(true)}
            >
              <RotateCcw />
              {["none", "rejected"].includes(t.refund)
                ? "申请退款"
                : labels[t.refund]}
            </button>
          </div>
        )}
        <div className="inputbox">
          <textarea
            aria-label="消息"
            rows={2}
            placeholder={
              locked
                ? "接管后可发送，也可以先生成草稿"
                : "输入消息，按 Enter 发送…"
            }
            value={text}
            maxLength={agent ? 500 : 300}
            onChange={(e) => edit(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                void submit(text);
              }
            }}
          />
          <Button
            aria-label="发送"
            type="primary"
            disabled={disabled || locked || !text.trim()}
            onClick={() => submit(text)}
            icon={<ArrowUp size={18} />}
          />
        </div>
      </div>
      <Modal
        open={modal}
        title="申请模拟退款"
        onCancel={() => show(false)}
        okText="确认申请"
        cancelText="取消"
        confirmLoading={busy}
        okButtonProps={{ disabled: !why.trim() || t.days > d.days }}
        onOk={() => command("apply")}
      >
        <Goods t={t} item={p} />
        <p>{t.days > d.days ? "订单已超期，请联系人工客服。" : d.policy}</p>
        <Input.TextArea
          aria-label="退款原因"
          maxLength={160}
          placeholder="请填写退款原因"
          value={why}
          onChange={(e) => reason(e.target.value)}
        />
      </Modal>
    </section>
  );
}
export function Conversations(props: Props & { agent: boolean }) {
  const { d, agent } = props;
  const [filter, choose] = useState("全部"),
    [id, pick] = useState(""),
    [search, find] = useState(""),
    [panel, side] = useState(false);
  const rows = d.tickets.filter(
    (t) => !agent || t.messages.length || t.mode !== "bot",
  );
  const ranked = agent
    ? [...rows].sort(
        (a, b) =>
          Number(b.refund === "pending") - Number(a.refund === "pending") ||
          Number(b.mode === "waiting") - Number(a.mode === "waiting") ||
          (b.messages.at(-1)?.at || "").localeCompare(
            a.messages.at(-1)?.at || "",
          ),
      )
    : rows;
  const filtered = ranked.filter(
    (t) =>
      (filter === "全部" ||
        labels[t.mode] === filter ||
        labels[t.refund] === filter) &&
      (t.id + d.members.find((m) => m.id === t.buyer)?.name).includes(
        search.trim(),
      ),
  );
  // Keep the active order when another conversation moves up the queue.
  const t = ranked.find((x) => x.id === id) || filtered[0];
  const active = t?.id;
  const inQueue = filtered.some((x) => x.id === active);
  useEffect(() => {
    if (active && active !== id) pick(active);
    if (active && !inQueue) choose("全部");
  }, [active, id, inQueue]);
  return (
    <div className="columns">
      <aside className="listing">
        <div className="listHeading">
          <h2>{agent ? "服务队列" : "我的订单"}</h2>
          <span>{filtered.length}</span>
        </div>
        {agent ? (
          <>
            <Input
              placeholder="搜索买家、订单号"
              value={search}
              onChange={(e) => {
                find(e.target.value);
                pick("");
              }}
            />
            <div className="filter">
              {["全部", "排队中", "人工接待", "待审核", "已结束"].map((f) => (
                <button
                  className={filter === f ? "chosen" : ""}
                  key={f}
                  onClick={() => {
                    choose(f);
                    pick("");
                  }}
                >
                  {f}
                </button>
              ))}
            </div>
          </>
        ) : (
          <small>切换订单，查询对应的服务记录</small>
        )}
        <div className="listItems">
          {filtered.map((x) => {
            const p = d.products.find((k) => k.id === x.sku)!,
              m = d.members.find((y) => y.id === x.buyer)!;
            return (
              <button
                key={x.id}
                className={"listItem " + (t?.id === x.id ? "selected" : "")}
                onClick={() => {
                  pick(x.id);
                  side(false);
                }}
              >
                {agent ? (
                  <>
                    <div className="flex justify-between">
                      <b>{m.name}</b>
                      <Tag color={x.refund === "pending" ? "orange" : "cyan"}>
                        {x.refund === "pending" ? "待审核" : labels[x.mode]}
                      </Tag>
                    </div>
                    <p className="truncate">{x.messages.at(-1)?.text}</p>
                    <small>
                      {x.id} · {p.name}
                    </small>
                  </>
                ) : (
                  <>
                    <div className="listTop">
                      <span>{x.date}</span>
                      <b>{x.refund === "none" ? x.stage : labels[x.refund]}</b>
                    </div>
                    <Goods t={x} item={p} />
                    {x.id === t.id && <Check className="tick" size={15} />}
                  </>
                )}
              </button>
            );
          })}
        </div>
      </aside>
      {t ? (
        <>
          <button className="mobileDetail" onClick={() => side(!panel)}>
            {panel ? "返回会话" : "订单详情与" + (agent ? "售后审核" : "物流")}{" "}
            ↗
          </button>
          <div className={"focus " + (panel ? "showInfo" : "")}>
            <Chat {...props} t={t} key={t.id} />
            <Info {...props} t={t} key={"info" + t.id} />
          </div>
        </>
      ) : (
        <div className="blank">没有符合条件的会话</div>
      )}
    </div>
  );
}
