import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { test } from "node:test";
import { startDemo } from "../../lab/http-scenarios/demo-server.mjs";
import { Cookies } from "./cookies.mjs";
import { runScenario } from "./runner.mjs";

const demoConfig = JSON.parse(await readFile(new URL("../../lab/http-scenarios/demo.json", import.meta.url), "utf8"));

test("each account keeps its own cookie and a broken identity assertion blocks dependent steps", async (t) => {
	const demo = await startDemo();
	t.after(demo.close);
	const sameUser = structuredClone(demoConfig);
	sameUser.users.ben.setup[0].request.body.username = "ada";
	const rejected = await runScenario(sameUser, { baseUrl: demo.baseUrl });
	assert.equal(rejected.ok, false);
	assert.equal(rejected.results.at(-1).name, "两个用户保持独立身份");
	assert.match(rejected.results.at(-1).results[1].errors[0], /\/username/);

	const accepted = await runScenario(demoConfig, { baseUrl: demo.baseUrl });
	assert.equal(accepted.ok, true);
	assert.equal(accepted.results.at(-2).results.length, 2);
	const report = JSON.stringify(accepted);
	assert.doesNotMatch(report, /demo-pass|set-cookie|authorization/i);
});

test("parallel workers overlap in flight and counts reject an unexpected second success", async (t) => {
	const arrivals = [];
	const server = createServer((request, response) => {
		arrivals.push(response);
		if (arrivals.length === 2) {
			for (const current of arrivals) {
				current.writeHead(201);
				current.end();
			}
		}
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise((resolve) => server.close(resolve)));

	const report = await runScenario({
		name: "并发屏障",
		baseUrl: "http://127.0.0.1:" + server.address().port,
		timeoutMs: 2000,
		steps: [{
			name: "竞争同一资源",
			parallel: ["first", "second"].map((name) => ({ name, request: { method: "POST", path: "/claim" } })),
			expectCounts: [{ count: 1, expect: { status: 201 } }]
		}]
	});
	assert.deepEqual(report.results[0].results.map((child) => child.status), [201, 201]);
	assert.equal(report.ok, false);
	assert.match(report.results[0].errors[0], /实际 2 条/);
});

test("extracts scoped headers and typed JSON values without adding secrets to the report", async (t) => {
	const secret = "local-fixture-password";
	let captured;
	const server = createServer(async (request, response) => {
		if (request.url === "/token") {
			let body = "";
			for await (const chunk of request) body += chunk;
			const valid = JSON.parse(body).password === secret;
			response.writeHead(valid ? 200 : 401, { "X-Session": valid ? "transient-secret" : "" });
			response.end();
		} else if (request.url === "/seed") {
			response.end(JSON.stringify({ id: 42, "external/name": "two words" }));
		} else {
			let body = "";
			for await (const chunk of request) body += chunk;
			captured = [request.url, request.headers.authorization, JSON.parse(body)];
			response.end('{"ok":true}');
		}
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => new Promise((resolve) => server.close(resolve)));

	const config = {
		name: "提取与类型",
		baseUrl: "http://127.0.0.1:" + server.address().port,
		users: { owner: {
			headers: { Authorization: "Bearer {{user.token}}" },
			setup: [{
				name: "登录", request: { method: "POST", path: "/token", body: { password: "{{env.PASSWORD}}" } },
				expect: { status: 200 }, save: { token: { header: "x-session" } }
			}]
		} },
		steps: [
			{ name: "读取动态数据", request: { path: "/seed" }, expect: { status: 200 },
				save: { id: "/id", label: "/external~1name" } },
			{ name: "引用动态数据", user: "owner", request: { method: "POST", path: "/send?label={{label}}", body: { id: "{{id}}" } },
				expect: { status: 200, json: { "/ok": true } } }
		]
	};
	const failed = await runScenario(config, { env: {} });
	assert.equal(failed.ok, false);
	assert.match(failed.results[0].errors[0], /缺少变量 env.PASSWORD/);
	const report = await runScenario(config, { env: { PASSWORD: secret } });
	assert.equal(report.ok, true);
	assert.deepEqual(captured, ["/send?label=two%20words", "Bearer transient-secret", { id: 42 }]);
	assert.doesNotMatch(JSON.stringify(report), /transient-secret|local-fixture-password/);
});

test("cookie scope follows the path, same host, security and expiry", () => {
	const cookies = new Cookies();
	const source = new URL("http://127.0.0.1:8200/api/login");
	for (const header of [
		"default=1", "session=2; Path=/", "secure=3; Secure; Path=/",
		"foreign=4; Domain=example.test", "expired=5; Max-Age=0; Path=/"
	]) {
		cookies.read(new Headers({ "Set-Cookie": header }), source);
	}
	assert.equal(cookies.header(new URL("/api/me", source)), "default=1; session=2");
	assert.equal(cookies.header(new URL("/api2/me", source)), "session=2");
	assert.equal(cookies.header(new URL("http://localhost:8200/api/me")), "");
	cookies.read(new Headers({ "Set-Cookie": "session=; Max-Age=0; Path=/" }), source);
	assert.equal(cookies.header(new URL("/api/me", source)), "default=1");
});

test("rejects invalid configuration before sending requests", async () => {
	const invalid = structuredClone(demoConfig);
	invalid.steps[1].user = "typo";
	await assert.rejects(runScenario(invalid), /必须引用已配置的用户/);
	invalid.steps[1].user = "ada";
	invalid.steps[1].request.path = "//elsewhere.invalid";
	await assert.rejects(runScenario(invalid), /必须是站内绝对路径/);
});
