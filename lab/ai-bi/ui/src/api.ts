import { create } from "zustand";
import { persist } from "zustand/middleware";

export const metrics = {
  gmv: "销售额",
  orders: "订单量",
  aov: "客单价",
  refund: "退款率",
  net: "净销售额",
};
export const dims = {
  day: "日期",
  region: "地区",
  category: "品类",
  channel: "渠道",
  city: "城市",
};
export type Metric = keyof typeof metrics;
export type Dim = keyof typeof dims;
export type Chart = "line" | "bar" | "pie";
export type Stats = Record<Metric, number>;
export type Row = { name: string; current: Stats; previous: Stats };
export type Plan = {
  days: number;
  metric: Metric;
  dimension: Dim;
  sort: string;
  filters: Record<string, string>;
  chart: Chart;
  limit: number;
};
export type Report = {
  plan: Plan;
  start: string;
  end: string;
  query: { sql: string; parameters: string[] };
  total: Row;
  rows: Row[];
  drops: { name: string; loss: number; volume: number; price: number }[];
  alerts: string[];
};
export type Answer = {
  report: Report;
  id?: string;
  question: string;
  terms?: string[];
};
export type History = {
  id: string;
  question: string;
  elapsed: number;
  state: string;
  created: string;
};
export type Catalog = {
  terms: Record<string, string>;
  filters: Record<string, string[]>;
  anchor: string;
};
export type Health = { live: boolean; private: boolean };
export type Pin = { source: string; key: string; answer: Answer; chart: Chart };
export const shops: Record<string, string> = {
  mall: "星河旗舰店",
  outlet: "云集专营店",
};
type Store = {
  source: string;
  pins: Pin[];
  select: (source: string) => void;
  save: (p: Pin) => void;
  remove: (key: string) => void;
};
export const useStore = create<Store>()(
  persist(
    (set) => ({
      source: "mall",
      pins: [],
      select: (source) => set({ source }),
      save: (p) =>
        set((s) => ({
          pins: [p, ...s.pins.filter((i) => i.key !== p.key)].slice(0, 12),
        })),
      remove: (key) =>
        set((s) => ({ pins: s.pins.filter((p) => p.key !== key) })),
    }),
    { name: "prism.workspace.v1" },
  ),
);

const workspace = localStorage.getItem("prism.id") || crypto.randomUUID();
localStorage.setItem("prism.id", workspace);
let secret = "";
export function setKey(value: string) {
  secret = value;
}
function url(path: string, source: string) {
  const u = new URL("./api/" + path, document.baseURI);
  u.searchParams.set("source", source);
  return u;
}
function headers() {
  return {
    "X-Workspace": workspace,
    "X-Access-Key": secret,
    "Content-Type": "application/json",
  };
}
async function check(r: Response) {
  if (!r.ok)
    throw Error(
      (await r.json().catch(() => null))?.detail || "服务连接失败，请稍后重试",
    );
  return r;
}
export async function api<T>(path: string, source: string): Promise<T> {
  return (
    await check(
      await fetch(url(path, source), { headers: headers(), cache: "no-store" }),
    )
  ).json();
}
export async function ask(
  source: string,
  question: string,
  parent: string | undefined,
  progress: (s: string) => void,
): Promise<Answer> {
  const r = await check(
    await fetch(url("ask", source), {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ question, parent }),
      signal: AbortSignal.timeout(65000),
    }),
  );
  const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer = (buffer + (value || "")).replace(/\r\n/g, "\n");
      const frames = buffer.split("\n\n");
      buffer = frames.pop()!;
      for (const frame of frames) {
        const lines = frame.split("\n");
        const type = lines
          .find((l) => l.startsWith("event:"))
          ?.slice(6)
          .trim();
        const data = lines
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (type === "progress") progress(data);
        if (type === "problem") throw Error(data);
        if (type === "result") return { ...JSON.parse(data), question };
      }
      if (done) throw Error("未收到完整结果，请查看查询历史");
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
export function fmt(n: number, m: Metric = "gmv") {
  return (
    (m === "orders" || m === "refund" ? "" : "¥") +
    n.toLocaleString("zh-CN", {
      minimumFractionDigits: m === "orders" ? 0 : 2,
      maximumFractionDigits: 2,
    }) +
    (m === "refund" ? "%" : "")
  );
}
export function diff(a: number, b: number) {
  return !b
    ? "无可比基数"
    : (a > b ? "+" : "") + ((a / b - 1) * 100).toFixed(1) + "%";
}
export async function excel(r: Report) {
  const { default: write } = await import("write-excel-file");
  const m = r.plan.metric;
  const labels = [
    dims[r.plan.dimension],
    metrics[m] + "（本期）",
    "前期",
    "变化率",
    "订单量",
    "退款率（%）",
    "净销售额（元）",
  ];
  await write(
    [
      labels.map((value) => ({ value, fontWeight: "bold" as const })),
      ...r.rows.map((row) =>
        [
          row.name,
          row.current[m],
          row.previous[m],
          diff(row.current[m], row.previous[m]),
          row.current.orders,
          row.current.refund,
          row.current.net,
        ].map((value) =>
          typeof value === "string"
            ? { value, type: String }
            : { value, type: Number },
        ),
      ),
    ],
    {
      fileName: "经营分析_" + r.start + "_" + r.end + ".xlsx",
      columns: labels.map(() => ({ width: 20 })),
    },
  );
}
