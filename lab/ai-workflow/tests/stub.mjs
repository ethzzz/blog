import { createServer } from "node:http";

const first = new Set();
createServer(async (req, res) => {
  const url = new URL(req.url, "http://stub");
  if (req.method === "GET" && url.pathname === "/lookup") {
    const value = url.searchParams.get("q");
    if (!first.has(value)) {
      first.add(value);
      res.writeHead(503).end();
    } else res.end(value);
    return;
  }
  if (req.method !== "POST" || url.pathname !== "/v1/chat/completions" ||
      req.headers.authorization !== "Bearer local-sample-only") {
    res.writeHead(403).end();
    return;
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const { messages, model } = JSON.parse(raw);
  if (model !== "contract-test") return res.writeHead(400).end();
  const prompt = messages.at(-1).content;
  const content = prompt.includes("EMPTY") ? "" : "echo " + prompt;
  res.end(JSON.stringify({ choices: [{ message: { content } }] }));
}).listen(9000);
