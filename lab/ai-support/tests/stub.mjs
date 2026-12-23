import { createServer } from "node:http";
createServer(async (req, res) => {
  let s = "";
  for await (const chunk of req) s += chunk;
  if (
    req.headers.authorization !== "Bearer local-test-only" ||
    req.url !== "/v1/chat/completions"
  )
    return res.writeHead(403).end();
  const { model, tools, messages } = JSON.parse(s);
  if (model !== "qiji-test") return res.writeHead(400).end();
  const first = tools?.some((t) => t.function.name === "orderStatus");
  const message = first
    ? {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "read-order",
            type: "function",
            function: { name: "orderStatus", arguments: "{}" },
          },
        ],
      }
    : {
        role: "assistant",
        content: messages.at(-1).content.includes("转运中心")
          ? "已核验模拟工具，订单正在运输。"
          : "缺少工具结果",
      };
  res.setHeader("Content-Type", "application/json");
  res.end(
    JSON.stringify({
      id: "mock",
      model,
      object: "chat.completion",
      created: 1711111111,
      choices: [
        { index: 0, message, finish_reason: first ? "tool_calls" : "stop" },
      ],
    }),
  );
}).listen(9100);
