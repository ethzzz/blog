import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import mysql from "mysql2/promise";
import { createClient } from "redis";

const database = process.env.DB_HOST
  ? mysql.createPool({
      host: process.env.DB_HOST,
      database: process.env.DB_NAME,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      connectTimeout: 2500,
    })
  : null;
const cache = process.env.REDIS_URL
  ? createClient({ url: process.env.REDIS_URL, disableOfflineQueue: true })
  : null;

if (cache) {
  cache.on("error", (error) => console.error("Redis:", error.message));
  cache.connect().catch((error) => console.error("Redis:", error.message));
}

const dataDir = process.env.DATA_DIR ?? "data";
const noteFile = join(dataDir, "note.txt");
const page = await readFile(new URL("./index.html", import.meta.url));

async function readNote() {
  if (database) {
    const [rows] = await database.execute("SELECT body FROM notes WHERE id = 1");
    return rows[0]?.body ?? "";
  }
  try {
    return await readFile(noteFile, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

async function saveNote(note) {
  if (database) {
    await database.execute(
      "INSERT INTO notes (id, body) VALUES (1, ?) ON DUPLICATE KEY UPDATE body = ?",
      [note, note],
    );
    return;
  }
  await mkdir(dataDir, { recursive: true });
  const temporaryFile = join(dataDir, `note-${randomUUID()}.tmp`);
  await writeFile(temporaryFile, note, "utf8");
  await rename(temporaryFile, noteFile);
}

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, "http://localhost").pathname;
    if (request.method === "GET" && path === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(page);
      return;
    }
    if (request.method === "GET" && path === "/health") {
      await Promise.all([
        database?.query({ sql: "SELECT 1 FROM notes LIMIT 1", timeout: 2000 }),
        cache?.ping(),
      ]);
      return json(response, 200, { status: "ok" });
    }
    if (request.method === "GET" && path === "/api/note") {
      const note = await readNote();
      const visits = cache ? await cache.incr("note:visits") : null;
      return json(response, 200, { note, visits, storage: database ? "MySQL" : "文件" });
    }
    if (request.method === "POST" && path === "/api/note") {
      const chunks = [];
      let length = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        length += chunk.length;
        if (length > 4096) {
          request.resume();
          return json(response, 413, { error: "笔记最多 4096 字节" });
        }
        chunks.push(chunk);
      }
      await saveNote(Buffer.concat(chunks).toString("utf8"));
      return json(response, 200, { saved: true });
    }
    return json(response, 404, { error: "路径不存在" });
  } catch (error) {
    console.error(error.message);
    return json(response, 503, { status: "unavailable" });
  }
});

server.listen(3000, "0.0.0.0", () => console.log("Listening on :3000"));
process.once("SIGTERM", () => {
  server.close(async () => {
    if (cache?.isOpen) cache.destroy();
    await database?.end();
  });
});
