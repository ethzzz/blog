import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

const file = new URL("./.env", import.meta.url);
if (existsSync(file)) {
	console.log("继续使用现有 .env");
} else {
	const entries = ["DB_PASSWORD", "REDIS_PASSWORD", "JWT_SECRET"].map(
		(key) => key + "=" + randomBytes(32).toString("hex"),
	);
	writeFileSync(file, entries.join("\n") + "\n", { flag: "wx", mode: 0o600 });
	console.log("已创建本机实验用 .env");
}
