---
title: "前端 01 · 用 React 和 TypeScript 搭建三端入口"
published: 2026-12-23T21:13:00+08:00
description: "配置 Vite、Ant Design 和 Zustand，让三种身份同源协作，同时保留各自的页面状态。"
tags: [项目实战, AI全栈, React, TypeScript]
category: AI电商智能客服实战
draft: false
---

[电商智能客服目录](/blog/ai-support/) · [在线演练](https://haolo.cloud/ai-support/) · [下载源码与订单样本](/blog/ai-support/source.tar.gz)

调试一次转人工，需要同时看到消费者和客服。把当前角色存在所有标签页共享的存储里会产生意外联动。这里让每个标签页单独选角色，只有工作区编号跨页共享。

## 先准备开发环境

源码目录运行 `docker compose up -d --build --wait`。再进入 ui，使用 Node 24 运行 `npm ci` 和 `npm run dev`。在 Vite 输出的地址分别追加 `#buyer`、`#agent`、`#admin`。三个页面都要用同一个端口。

```ts
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig({
  plugins: [tailwindcss()],
  base: "./",
  css: { postcss: { plugins: [] } },
  server: { proxy: { "/api": { target: "http://127.0.0.1:8798", ws: true } } },
});
```

开发代理同时转发 HTTP 和 WebSocket。构建产物使用相对资源路径，同一套文件既可以由本机根路径提供，也可以部署到带前缀的站点。若改了 CARE_PORT，也要调整代理目标。

## 划分状态的寿命

```ts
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
```

角色由 hash 恢复，未知值回到消费者。Zustand 承载当前买家和连接状态。浏览器前进、后退触发 hashchange，导航会同步更新。工作区首次创建后写入 localStorage。请在 localhost、回环地址或 HTTPS 下运行以使用浏览器随机 UUID 接口。

## 接上组件树

```tsx
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true } },
});
const icons = { buyer: ShoppingBag, agent: Headset, admin: PanelsTopLeft };
function Root() {
  const { role, select, buyer, switchBuyer, connected } = useSession();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => api<Health>("health", "buyer", buyer),
  });
  const { data, act, busy, refresh } = useDesk(role, buyer);
  const [key, edit] = useState("");
  const snapshot = data.data;
  const props = snapshot && { d: snapshot.desk, act, busy, refresh };
```

`Root` 先查询模式和工作区，再把快照、命令函数与忙碌状态交给子组件。消费者和客服复用 Conversations，运营使用 Admin。Ant Design 提供输入控件、确认框和提示，Tailwind 负责局部排列，三栏布局与断点集中在 style.css。

验收时在一个标签切换管理员，另一个应仍停在买家。切回后刷新，工作区内容应保留。若总是回到新店，检查是否混用了域名或端口。

---

[上一篇](/blog/posts/ai-support-be-12-tests/) · [回到三端实战目录](/blog/ai-support/) · [下一篇](/blog/posts/ai-support-fe-02-client/)
