import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { runScenario } from "./tools/http-scenarios/runner.mjs";

const stage = process.argv[2];
if (!["tasks", "orders"].includes(stage))
	throw new Error("用法：node check.mjs tasks 或 node check.mjs orders");
const base =
	stage === "tasks" ? "http://127.0.0.1:18081" : "http://127.0.0.1:18082";
const password = process.env.WORKORDER_PASSWORD || "s3cret-pass";

async function request(method, path, token, body, status = 200, code = 0) {
	const headers = { "Content-Type": "application/json" };
	if (token) headers.Authorization = "Bearer " + token;
	const res = await fetch(base + path, {
		method,
		headers,
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(15000),
	});
	const data = await res.json();
	const context = `${method} ${path} trace=${data.traceId}`;
	assert.equal(res.status, status, context);
	assert.equal(data.code, code, context);
	assert.ok(data.traceId, context);
	assert.equal(res.headers.get("X-Trace-Id"), data.traceId, context);
	return data.data;
}

async function login(username) {
	const data = await request("POST", "/api/auth/login", null, {
		username,
		password,
	});
	assert.ok(data.accessToken);
	return data.accessToken;
}

async function tasks() {
	const alice = await login("alice");
	const bob = await login("bob");
	const admin = await login("admin");
	const title = "导出检查-" + randomUUID();
	const input = { title, priority: 3, dueAt: "2099-01-01T10:00:00", meta: {} };
	const item = await request("POST", "/api/tasks", alice, input, 201);
	const url = "/api/tasks/" + item.id;
	try {
		await request("GET", url, null, undefined, 401, 40101);
		assert.equal((await request("GET", url, alice)).title, title);
		await request("GET", url, bob, undefined, 403, 40301);
		await request("POST", "/api/exports", alice, undefined, 403, 40301);
		await request("POST", url + "/complete", alice);
		assert.equal((await request("GET", url, alice)).done, true);
		console.log("通过 · 身份、缓存命中时的归属、完成后读回");
		const id = await request("POST", "/api/exports", admin);
		for (let i = 0; i < 60; i++) {
			const job = await request("GET", "/api/exports/" + id, admin);
			if (job.status === "SUCCEEDED") {
				assert.ok(job.filePath);
				console.log("通过 · 异步导出", job.filePath, "尝试次数", job.attempts);
				return;
			}
			if (job.status === "FAILED" && job.attempts >= 3) break;
			await pause(500);
		}
		throw new Error("请检查导出任务 " + id + " 的状态和日志");
	} finally {
		await request("DELETE", url, admin);
	}
}

async function orders() {
	const spec = JSON.parse(
		readFileSync(new URL("./workorder.json", import.meta.url), "utf8"),
	);
	const report = await runScenario(spec, {
		baseUrl: base,
		env: { WORKORDER_PASSWORD: password },
	});
	for (const step of report.results) {
		console.log(step.ok ? "通过" : "失败", step.name, step.errors.join(" "));
	}
	assert.ok(report.ok, "多用户场景未通过");
	const alice = await login("alice");
	const bob = await login("bob");
	const admin = await login("admin");
	const path = "/api/work-orders";
	const payload = {
		title: "检查-" + randomUUID(),
		priority: 2,
		description: "仅详情可见",
	};
	const item = await request("POST", path, alice, payload, 201);
	const other = await request("POST", path, admin, payload, 201);
	const pool = await request("GET", path + "?scope=pool", bob);
	assert.ok(pool.items.some((row) => row.id === item.id));
	assert.ok(pool.items.every((row) => !("description" in row)));
	const all = await request("GET", path + "?scope=all", admin);
	assert.ok(new Set(all.items.map((row) => row.reporterId)).size >= 2);
	const pending = await request("POST", path, alice, payload, 201);
	const cancelled = await request(
		"POST",
		path + "/" + pending.id + "/transitions",
		alice,
		{ action: "CANCEL" },
	);
	assert.equal(cancelled.workOrder.status, "CANCELLED");
	await request("GET", path + "?size=51", alice, undefined, 400, 40000);
	const first = await request("GET", path + "?size=1", alice);
	const second = await request("GET", path + "?size=1&page=2", alice);
	assert.notEqual(first.items[0].id, second.items[0].id);
	assert.ok(first.items[0].updatedAt >= second.items[0].updatedAt);
	const url = path + "/" + item.id;
	await request("PATCH", url, alice, { version: 0, priority: 4 });
	await request("PATCH", url, alice, { version: 0, priority: 1 }, 409, 40912);
	await request("POST", path + "/" + other.id + "/transitions", admin, {
		action: "CANCEL",
	});
	const change = (token, action, status, code) =>
		request("POST", url + "/transitions", token, { action }, status, code);
	await change(bob, "ACCEPT");
	await change(alice, "CANCEL", 403, 40303);
	await change(bob, "SUBMIT");
	await change(alice, "REJECT");
	await change(bob, "SUBMIT");
	const closed = await change(alice, "CONFIRM");
	assert.ok(closed.workOrder.closedAt);
	await change(alice, "CANCEL", 409, 40911);
	const audit = await request("GET", url + "/audit", alice);
	assert.ok(audit.every((row) => !row.summary.includes(payload.description)));
	const unread = () =>
		request("GET", "/api/notifications?unread=true&size=1", alice);
	const before = await unread();
	assert.ok(before.unreadCount > before.items.length);
	const mark = "/api/notifications/" + before.items[0].id + "/read";
	const read = await request("POST", mark, alice);
	assert.ok(read.readAt);
	assert.equal((await request("POST", mark, alice)).readAt, read.readAt);
	assert.equal((await unread()).unreadCount, before.unreadCount - 1);
	console.log(
		"通过 · 分页、摘要、版本冲突、退回、关闭、审计与重复已读，工单",
		item.id,
	);
}

const ready = await fetch(base + "/actuator/health/readiness", {
	signal: AbortSignal.timeout(5000),
});
const health = await ready.json();
assert.equal(health.status, "UP");
for (const name of ["db", "redis"])
	assert.equal(health.components[name].status, "UP");
if (stage === "tasks") await tasks();
else await orders();
