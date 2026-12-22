export const workspace =
  localStorage.getItem("flowdesk.workspace") || crypto.randomUUID();
localStorage.setItem("flowdesk.workspace", workspace);

let access = "";
export function authorize(key: string) {
  access = key;
}

export async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(new URL("./api/" + path, document.baseURI), {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Workspace": workspace,
      "X-Access-Key": access,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null)
    throw new Error(data?.detail || "连接工作流服务失败，请重试");
  return data as T;
}

export function monitor(id: string, update: () => Promise<boolean>) {
  let closed = false;
  let pending = false;
  let again = false;
  let timer: number;
  const url = new URL("./api/events", document.baseURI);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url);
  function stop() {
    closed = true;
    clearTimeout(timer);
    socket.close();
  }
  async function refresh() {
    if (closed) return;
    if (pending) {
      again = true;
      return;
    }
    clearTimeout(timer);
    pending = true;
    try {
      if (await update()) stop();
    } finally {
      pending = false;
      if (!closed) timer = window.setTimeout(refresh, again ? 0 : 1200);
      again = false;
    }
  }
  socket.onopen = () => socket.send(workspace);
  socket.onmessage = (event) => {
    if (event.data === id) void refresh();
  };
  void refresh();
  return stop;
}
