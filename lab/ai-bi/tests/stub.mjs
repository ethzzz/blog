import { createServer } from "node:http";
createServer(async (req, res) => {
  if (
    req.headers.authorization !== "Bearer example-test-token" ||
    req.url !== "/v1/chat/completions"
  )
    return res.writeHead(403).end();
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  if (body.model !== "contract-test") return res.writeHead(400).end();
  const query = body.messages.at(-1).content;
  const ok = query.includes("MOCK_REPAIR") && query.includes("上次格式");
  const content = JSON.stringify({
    metric: "net",
    dimension: "category",
    days: ok ? 7 : 150,
    filters: {},
    sort: "value",
    limit: 0,
    chart: "bar",
  });
  res.setHeader("Content-Type", "application/json");
  res.end(
    JSON.stringify({
      id: "mock",
      object: "chat.completion",
      created: 1700000000,
      model: "contract-test",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content },
          finish_reason: "stop",
        },
      ],
    }),
  );
}).listen(9100);
