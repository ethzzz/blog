import { createRoot } from "react-dom/client";
import { useState } from "react";
import { App, Button, ConfigProvider, Input, Select, Spin } from "antd";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  ExternalLink,
  Headset,
  PanelsTopLeft,
  ShoppingBag,
  Leaf,
} from "lucide-react";
import {
  api,
  secret,
  useDesk,
  useSession,
  roleNames,
  roles,
  type Health,
} from "./api";
import { Conversations } from "./Chat";
import { Admin } from "./Admin";
import "./style.css";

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
  return (
    <>
      <header>
        <div className="brand">
          <i>
            <Leaf strokeWidth={2.2} size={24} />
          </i>
          <b>栖集</b>
          <span>Qiji Care</span>
        </div>
        <nav>
          {roles.map((r) => {
            const Icon = icons[r];
            return (
              <button
                key={r}
                disabled={busy}
                className={role === r ? "current" : ""}
                onClick={() => {
                  edit("");
                  select(r);
                }}
              >
                <Icon size={17} />
                {roleNames[r]}
              </button>
            );
          })}
        </nav>
        <div className="right">
          <span className="status">
            <i className={connected ? "online" : ""} />
            {connected ? "已连接" : "连接中"}
          </span>
          {role === "buyer" && snapshot?.profiles.length ? (
            <Select
              aria-label="切换模拟买家"
              size="middle"
              style={{ width: 106 }}
              value={buyer}
              onChange={switchBuyer}
              options={snapshot.profiles.map((m) => ({
                value: m.id,
                label: m.name,
              }))}
            />
          ) : (
            <span className="role">{roleNames[role]}</span>
          )}
        </div>
      </header>
      <div className="workspace">
        <div className="hint">
          <span>
            {health.data?.live && snapshot?.desk.enabled
              ? "模型已接入"
              : "本地规则演练"}{" "}
            · 仅使用模拟订单与退款
          </span>
          <a
            target="_blank"
            rel="noreferrer"
            href="https://haolo.cloud/blog/ai-support/"
          >
            实战教程 <ExternalLink size={13} />
          </a>
        </div>
        {data.isError || health.isError ? (
          <div className="blank">
            <div>
              <h2>{roleNames[role]}</h2>
              <p>{data.error?.message || health.error?.message}</p>
              {health.data?.restricted ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    secret(role, key);
                    edit("");
                    void data.refetch();
                  }}
                >
                  <Input.Password
                    placeholder="输入当前角色的访问密钥"
                    value={key}
                    onChange={(e) => edit(e.target.value)}
                  />
                  <Button htmlType="submit" type="primary">
                    进入工作区
                  </Button>
                </form>
              ) : (
                <Button onClick={() => location.reload()}>重新连接</Button>
              )}
            </div>
          </div>
        ) : !props || !health.data || !snapshot ? (
          <div className="blank">
            <Spin />
          </div>
        ) : role === "admin" ? (
          <Admin {...props} model={snapshot.model} health={health.data} />
        ) : (
          <Conversations
            key={role + buyer}
            {...props}
            agent={role === "agent"}
          />
        )}
      </div>
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <ConfigProvider
    theme={{
      token: {
        colorPrimary: "#087866",
        borderRadius: 10,
        colorText: "#203c36",
        fontFamily: 'Inter,"PingFang SC","Microsoft Yahei",sans-serif',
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
