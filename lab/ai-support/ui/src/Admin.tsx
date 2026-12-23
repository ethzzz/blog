import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { App, Button, Input, InputNumber, Modal, Switch, Tag } from "antd";
import {
  BookOpen,
  Boxes,
  ChartNoAxesCombined,
  Settings2,
  ShoppingBag,
  Wallet,
} from "lucide-react";
import {
  api,
  money,
  labels,
  type Action,
  type Article,
  type Health,
} from "./api";
import { Review, type Props } from "./Chat";
import { Art } from "./Goods";

const pages = [
  ["服务总览", ChartNoAxesCombined],
  ["订单管理", ShoppingBag],
  ["售后审核", Wallet],
  ["商品管理", Boxes],
  ["知识库", BookOpen],
  ["服务设置", Settings2],
] as const;
export function Admin({
  d,
  act,
  busy,
  model,
  health,
}: Props & { model: string; health: Health }) {
  const [tab, page] = useState(0),
    [search, find] = useState(""),
    [form, edit] = useState<Action>(),
    [days, windowDays] = useState(d.days),
    [policy, rule] = useState(d.policy),
    [enabled, toggle] = useState(d.enabled);
  const { message } = App.useApp();
  const kb = useQuery({
    queryKey: ["articles", "admin"],
    queryFn: () => api<Article[]>("articles", "admin", "B01"),
    enabled: tab === 4,
  });
  const tickets = d.tickets;
  const live = tickets.filter((t) => t.messages.length > 0);
  const pending = tickets.filter((t) => t.refund === "pending");
  const ratings = tickets.filter((t) => t.rating);
  const paid = tickets.filter((t) => t.refund === "paid");
  const ordered = (
    tab === 2 ? tickets.filter((t) => t.refund !== "none") : tickets
  ).filter((t) =>
    (
      t.id +
      d.members.find((m) => m.id === t.buyer)?.name +
      d.products.find((p) => p.id === t.sku)?.name
    ).includes(search.trim()),
  );
  const totals = [
    ["有消息的会话", live.length],
    ["排队中", live.filter((t) => t.mode === "waiting").length],
    ["待审核", pending.length],
    [
      "平均评分",
      ratings.length
        ? (ratings.reduce((n, t) => n + t.rating, 0) / ratings.length).toFixed(
            1,
          ) + " / 5"
        : "暂无",
    ],
  ];
  async function submit(a: Action) {
    try {
      await act(a);
      edit(undefined);
      message.success("已更新");
    } catch (e) {
      message.error((e as Error).message);
    }
  }
  return (
    <div className="admin">
      <aside>
        <h2>运营中心</h2>
        {pages.map(([label, Icon], i) => (
          <button
            key={label}
            className={tab === i ? "current" : ""}
            onClick={() => {
              page(i);
              find("");
            }}
          >
            <Icon size={18} />
            {label}
            {i === 2 && !!pending.length && (
              <Tag color="orange">{pending.length}</Tag>
            )}
          </button>
        ))}
      </aside>
      <main>
        <div className="adminHead">
          <h2>{pages[tab][0]}</h2>
          {(tab === 1 || tab === 2) && (
            <Input
              style={{ maxWidth: 240 }}
              placeholder="搜索订单、商品、买家"
              value={search}
              onChange={(e) => find(e.target.value)}
            />
          )}
          {tab === 4 && (
            <Button type="primary" onClick={() => edit({ op: "article" })}>
              新增知识
            </Button>
          )}
        </div>
        {tab === 0 && (
          <>
            <div className="kpis">
              {totals.map(([label, count]) => (
                <div key={label}>
                  <small>{label}</small>
                  <strong>{count}</strong>
                </div>
              ))}
            </div>
            <div className="overview">
              <section>
                <h3>会话状态</h3>
                {["bot", "waiting", "human", "closed"].map((s) => {
                  const n = live.filter((t) => t.mode === s).length;
                  return (
                    <div className="bar" key={s}>
                      <span>{labels[s]}</span>
                      <div>
                        <b
                          style={{
                            width: (100 * n) / Math.max(1, live.length) + "%",
                          }}
                        />
                      </div>
                      {n}
                    </div>
                  );
                })}
              </section>
              <section>
                <h3>服务质量</h3>
                <p>
                  已评价 {ratings.length} 笔 · 满分{" "}
                  {ratings.filter((t) => t.rating === 5).length} 笔
                </p>
                <p>
                  已退款 {paid.length} 笔 · 合计{" "}
                  {money(paid.reduce((s, t) => s + t.cents, 0))}
                </p>
                <p>统计范围为本演练工作区的 {tickets.length} 笔订单。</p>
                <Button onClick={() => page(2)}>处理售后 →</Button>
              </section>
            </div>
            <h3>待处理申请</h3>
            {!pending.length && <p>暂无待审核申请</p>}
            {pending.map((t) => (
              <div key={t.id} className="manageRow">
                <strong>{t.id}</strong>
                <p className="grow">{t.reason}</p>
                <b>{money(t.cents)}</b>
                <Button
                  onClick={() => {
                    page(2);
                    find(t.id);
                  }}
                >
                  查看
                </Button>
              </div>
            ))}
          </>
        )}
        {(tab === 1 || tab === 2) && (
          <>
            {!ordered.length && <p>暂无匹配订单</p>}
            {ordered.map((t) => (
              <div key={t.id} className="manageRow">
                <Art sku={t.sku} />
                <div className="grow">
                  <b>
                    {d.products.find((p) => p.id === t.sku)?.name} ·{" "}
                    {d.members.find((m) => m.id === t.buyer)?.name}
                  </b>
                  <small>
                    {t.id} · {t.city} · {t.channel} · {t.date}
                  </small>
                  <span>
                    {money(t.cents)}　{t.stage}　{labels[t.refund]}
                  </span>
                  {t.decision && <small>{t.decision}</small>}
                  {t.reason && tab === 2 && <small>原因 · {t.reason}</small>}
                </div>
                {tab === 1 &&
                  t.stage !== "已签收" &&
                  ["none", "rejected"].includes(t.refund) && (
                    <Button onClick={() => edit({ op: "ship", id: t.id })}>
                      {t.stage === "待发货" ? "模拟发货" : "模拟签收"}
                    </Button>
                  )}
                {tab === 2 && <Review t={t} busy={busy} act={act} />}
              </div>
            ))}
          </>
        )}
        {tab === 3 &&
          d.products.map((p) => (
            <div className="manageRow" key={p.id}>
              <Art sku={p.id} />
              <div className="grow">
                <b>{p.name}</b>
                <small>{p.spec}</small>
                <p>{p.description}</p>
              </div>
              <Button
                onClick={() =>
                  edit({
                    op: "product",
                    id: p.id,
                    title: p.name,
                    text: p.description,
                  })
                }
              >
                编辑商品
              </Button>
            </div>
          ))}
        {tab === 4 && (
          <>
            {kb.error?.message}
            {kb.data?.map((k) => (
              <div className="manageRow" key={k.id}>
                <div className="grow">
                  <b>{k.title}</b>
                  <p>{k.content}</p>
                </div>
                <Button
                  onClick={() =>
                    edit({
                      op: "article",
                      id: k.id,
                      title: k.title,
                      text: k.content,
                    })
                  }
                >
                  编辑知识
                </Button>
              </div>
            ))}
          </>
        )}
        {tab === 5 && (
          <section className="settings">
            <h3>模型与接待策略</h3>
            <p>
              当前网关 ·{" "}
              {health.live ? model : "未配置，使用内置规则和知识检索"}
            </p>
            <label>
              <Switch
                checked={enabled}
                disabled={!health.live}
                onChange={toggle}
              />{" "}
              使用服务端模型
            </label>
            <p>
              模型地址和令牌由部署者在服务端设置。关闭模型后使用本地规则，仍可人工接管。
            </p>
            <h3>售后规则</h3>
            <label>
              下单后{" "}
              <InputNumber
                value={days}
                min={1}
                max={30}
                precision={0}
                onChange={(v) => windowDays(v || 1)}
              />{" "}
              天内可申请
            </label>
            <p>按样本日 2026-12-22 计算，包含最后一天。修改仅影响新申请。</p>
            <Input.TextArea
              rows={4}
              maxLength={300}
              value={policy}
              onChange={(e) => rule(e.target.value)}
            />
            <Button
              className="mt-4"
              type="primary"
              loading={busy}
              onClick={() =>
                submit({ op: "settings", value: days, enabled, text: policy })
              }
            >
              保存设置
            </Button>
          </section>
        )}
      </main>
      <Modal
        title={
          form?.op === "ship"
            ? "确认更新模拟物流"
            : form?.op === "article"
              ? "维护服务知识"
              : "编辑商品信息"
        }
        open={!!form}
        okText="确认保存"
        cancelText="取消"
        onCancel={() => edit(undefined)}
        confirmLoading={busy}
        onOk={() => form && submit(form)}
      >
        {form && (
          <div className="grid gap-3 mt-4">
            {form.op !== "ship" && (
              <Input
                placeholder="标题"
                maxLength={form.op === "article" ? 48 : 42}
                value={form.title || ""}
                onChange={(e) => edit({ ...form, title: e.target.value })}
              />
            )}
            <Input.TextArea
              rows={4}
              placeholder={form.op === "ship" ? "填写物流节点说明" : "填写正文"}
              maxLength={
                form.op === "ship" ? 80 : form.op === "article" ? 500 : 360
              }
              value={form.text || ""}
              onChange={(e) => edit({ ...form, text: e.target.value })}
            />
          </div>
        )}
      </Modal>
    </div>
  );
}
