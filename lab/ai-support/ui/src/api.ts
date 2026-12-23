import { create } from "zustand";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
export type Role = "buyer" | "agent" | "admin";
export type Member = { id: string; name: string; level: string };
export type Product = {
  id: string;
  name: string;
  spec: string;
  description: string;
};
export type Message = { who: string; text: string; at: string };
export type Ticket = {
  id: string;
  buyer: string;
  sku: string;
  city: string;
  date: string;
  channel: string;
  cents: number;
  days: number;
  stage: string;
  track: string[];
  mode: string;
  refund: string;
  reason: string;
  decision: string;
  note: string;
  rating: number;
  messages: Message[];
};
export type Article = { id: string; title: string; content: string };
export type Desk = {
  members: Member[];
  tickets: Ticket[];
  products: Product[];
  policy: string;
  days: number;
  revision: number;
  enabled: boolean;
};
export type Snapshot = { desk: Desk; profiles: Member[]; model: string };
export type Health = { status: string; live: boolean; restricted: boolean };
export type Action = {
  op: string;
  id?: string;
  text?: string;
  title?: string;
  value?: number;
  enabled?: boolean;
};
export type Act = (data: Action) => Promise<void>;
export const labels: Record<string, string> = {
  bot: "AI 接待",
  waiting: "排队中",
  human: "人工接待",
  closed: "已结束",
  none: "未申请",
  pending: "待审核",
  processing: "退款中",
  paid: "已退款",
  rejected: "未通过",
};
export const roleNames = {
  buyer: "消费者端",
  agent: "客服工作台",
  admin: "管理后台",
};
export const roles = Object.keys(roleNames) as Role[];
export const money = (n: number) => "¥" + (n / 100).toFixed(2);
export function summary(t: Ticket) {
  const last = t.messages
    .filter((x) => x.who === "buyer")
    .slice(-2)
    .map((m) => m.text)
    .join("；");
  return (
    "订单" +
    t.stage +
    "，售后" +
    labels[t.refund] +
    "。" +
    (last ? "最近诉求：" + last : "暂无买家留言。") +
    (t.reason ? " 申请原因：" + t.reason : "")
  );
}
const activeRole = (): Role =>
  roles.find((r) => location.hash === "#" + r) || "buyer";
type Session = {
  role: Role;
  buyer: string;
  connected: boolean;
  select: (role: Role) => void;
  switchBuyer: (v: string) => void;
};
export const useSession = create<Session>((set) => ({
  role: activeRole(),
  buyer: "B01",
  connected: false,
  select: (role) => {
    location.hash = role;
    set({ role });
  },
  switchBuyer: (buyer) => set({ buyer }),
}));
window.addEventListener("hashchange", () =>
  useSession.setState({ role: activeRole() }),
);
export const space = localStorage.getItem("qiji.space") || crypto.randomUUID();
localStorage.setItem("qiji.space", space);
const secrets: Partial<Record<Role, string>> = {};
export function secret(role: Role, key: string) {
  secrets[role] = key;
}
export function url(path: string) {
  return new URL("./api/" + path, document.baseURI);
}
async function request(
  path: string,
  role: Role,
  buyer: string,
  body?: unknown,
) {
  const res = await fetch(url(path), {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      "X-Workspace": space,
      "X-Role": role,
      "X-Buyer": buyer,
      "X-Access-Key": secrets[role] || "",
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(65000),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "服务连接失败，请稍后重试");
  }
  return res;
}
export async function api<T>(
  path: string,
  role: Role,
  buyer: string,
  body?: unknown,
): Promise<T> {
  return (await request(path, role, buyer, body)).json();
}
export async function sendChat(
  buyer: string,
  id: string,
  text: string,
  progress: (message: string) => void,
) {
  const response = await request("chat", "buyer", buyer, { id, text });
  const reader = response
    .body!.pipeThrough(new TextDecoderStream())
    .getReader();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      const frames = (buffer + (value || ""))
        .replace(/\r\n/g, "\n")
        .split("\n\n");
      buffer = frames.pop()!;
      for (const frame of frames) {
        if (frame.startsWith("event:progress"))
          progress(frame.split("data:")[1]?.trim() || "处理中");
        if (frame.startsWith("event:done")) return;
      }
      if (done) throw Error("连接中断，请刷新核对消息");
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
export function useDesk(role: Role, buyer: string) {
  const client = useQueryClient();
  const key = ["desk", role, buyer];
  const data = useQuery({
    queryKey: key,
    queryFn: () => api<Snapshot>("desk", role, buyer),
    refetchInterval: (q) => (q.state.error ? false : 12000),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["desk"] });
  useEffect(() => {
    let stop = false,
      timer: number,
      socket: WebSocket;
    function open() {
      const u = url("events");
      u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(u);
      socket.onopen = () => {
        socket.send(space);
        useSession.setState({ connected: true });
        void refresh();
      };
      socket.onmessage = () => {
        void refresh();
        void client.invalidateQueries({ queryKey: ["articles"] });
      };
      socket.onclose = () => {
        if (!stop) {
          useSession.setState({ connected: false });
          timer = window.setTimeout(open, 3500);
        }
      };
    }
    open();
    return () => {
      stop = true;
      clearTimeout(timer);
      socket.close();
    };
  }, [role, buyer]);
  const [busy, setBusy] = useState(false);
  const act: Act = async (body) => {
    setBusy(true);
    try {
      await api("action", role, buyer, body);
      await Promise.all([
        refresh(),
        client.invalidateQueries({ queryKey: ["articles"] }),
      ]);
    } finally {
      setBusy(false);
    }
  };
  return { data, act, busy, refresh };
}
