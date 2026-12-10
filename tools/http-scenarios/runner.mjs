import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { validateConfig } from "./config.mjs";
import { Cookies } from "./cookies.mjs";

const missing = Symbol("missing");
const placeholder = /\{\{\s*([\w.]+)\s*\}\}/g;
const entirePlaceholder = /^\{\{\s*([\w.]+)\s*\}\}$/;
const elapsed = (start) => Math.round(performance.now() - start);

class ScenarioError extends Error {}

function readVariable(name, context) {
	const [scope, key, extra] = name.split(".");
	const values = key === undefined ? context.shared : { env: context.env, user: context.user }[scope];
	const field = key ?? scope;
	if (extra !== undefined || !values || !Object.hasOwn(values, field)) throw new ScenarioError("缺少变量 " + name);
	return values[field];
}

function interpolate(text, context, mode) {
	const exact = text.match(entirePlaceholder);
	if (exact && mode === "value") return readVariable(exact[1], context);
	return text.replace(placeholder, (_, name) => {
		const value = readVariable(name, context);
		if (!["string", "number", "boolean"].includes(typeof value)) {
			throw new ScenarioError("变量 " + name + " 必须是字符串、数字或布尔值");
		}
		return mode === "path" ? encodeURIComponent(String(value)) : String(value);
	});
}

function render(value, context) {
	if (typeof value === "string") return interpolate(value, context, "value");
	if (Array.isArray(value)) return value.map((entry) => render(entry, context));
	if (value !== null && typeof value === "object") {
		return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, render(entry, context)]));
	}
	return value;
}

function atPointer(value, pointer) {
	if (!pointer) return value;
	return pointer.slice(1).split("/").reduce((part, segment) => {
		const key = segment.replace(/~1/g, "/").replace(/~0/g, "~");
		if (part === null || typeof part !== "object" || !Object.hasOwn(part, key)) return missing;
		return part[key];
	}, value);
}

function checkResponse(expect, response) {
	const errors = [];
	if (expect.status !== undefined && response.status !== expect.status) {
		errors.push("期望 HTTP " + expect.status + "，实际 " + response.status);
	}
	for (const [key, expected] of Object.entries(expect.headers ?? {})) {
		if (response.headers.get(key) !== expected) errors.push("响应头 " + key + " 与预期不同");
	}
	if (expect.textIncludes !== undefined && !response.text.includes(expect.textIncludes)) {
		errors.push("响应正文缺少指定文本");
	}
	if (expect.json || expect.exists || expect.absent) {
		if (response.json === missing) errors.push("响应正文不是 JSON");
		else {
			for (const [path, expected] of Object.entries(expect.json ?? {})) {
				if (!isDeepStrictEqual(atPointer(response.json, path), expected)) {
					errors.push("JSON 字段 " + (path || "(根)") + " 与预期不同");
				}
			}
			for (const path of expect.exists ?? []) {
				if (atPointer(response.json, path) === missing) errors.push("缺少 JSON 字段 " + path);
			}
			for (const path of expect.absent ?? []) {
				if (atPointer(response.json, path) !== missing) errors.push("出现了应缺失的 JSON 字段 " + path);
			}
		}
	}
	if (expect.anyOf && !expect.anyOf.some((option) => checkResponse(option, response).length === 0)) {
		errors.push("响应未命中 anyOf 中的任何结果");
	}
	return errors;
}

function createHeaders(input, session, context, url, useDefaults) {
	const headers = new Headers();
	const defaults = useDefaults ? session.headers : {};
	for (const [key, value] of [...Object.entries(defaults), ...Object.entries(input ?? {})]) {
		try {
			headers.set(key, interpolate(value, context, "text"));
		} catch (error) {
			if (error instanceof ScenarioError) throw error;
			throw new ScenarioError("渲染后的 HTTP 头 " + key + " 无效");
		}
	}
	const cookie = session.cookies.header(url);
	if (cookie && !headers.has("cookie")) headers.set("cookie", cookie);
	return headers;
}

function saveValues(response, sources, destination) {
	const values = Object.entries(sources).map(([name, source]) => {
		const value = typeof source === "string" ? atPointer(response.json, source) : response.headers.get(source.header) ?? missing;
		if (value === missing) throw new ScenarioError("没有找到要保存的变量 " + name);
		return [name, value];
	});
	for (const [name, value] of values) destination[name] = value;
}

function createSession(user = {}) {
	return { values: Object.create(null), headers: user.headers ?? {}, cookies: new Cookies() };
}

export async function runScenario(config, { baseUrl, env = process.env } = {}) {
	const base = validateConfig(config, baseUrl);
	const started = performance.now();
	const shared = Object.assign(Object.create(null), { runId: randomUUID() });
	const users = new Map(Object.entries(config.users ?? {}).map(([name, user]) => [name, createSession(user)]));
	const report = { name: config.name, target: base.origin, runId: shared.runId, ok: false, durationMs: 0, results: [] };
	const timeout = config.timeoutMs ?? 8000;

	async function execute(step, user, setup = false) {
		const start = performance.now();
		const { request } = step;
		const session = users.get(user) ?? createSession();
		const context = { shared, user: session.values, env };
		const result = {
			name: step.name, user: user ?? null, method: request.method ?? "GET",
			phase: setup ? "setup" : "step", status: null, durationMs: 0, ok: false, errors: []
		};
		let response;
		try {
			const path = interpolate(request.path, context, "path");
			const url = new URL(path, base);
			if (url.origin !== base.origin || url.hash) throw new ScenarioError("展开后的请求路径必须留在目标源内且没有片段");
			const headers = createHeaders(request.headers, session, context, url, !setup);
			let body;
			if (Object.hasOwn(request, "body")) {
				body = JSON.stringify(render(request.body, context));
				if (!headers.has("content-type")) headers.set("content-type", "application/json");
			} else if (Object.hasOwn(request, "text")) {
				body = interpolate(request.text, context, "text");
			}
			const expect = render(step.expect ?? {}, context);
			const raw = await fetch(url, { method: result.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(timeout) });
			result.status = raw.status;
			const text = await raw.text();
			session.cookies.read(raw.headers, url);
			let json = missing;
			try { json = JSON.parse(text); } catch { /* 仅在需要 JSON 断言或取值时检查 */ }
			response = { status: raw.status, headers: raw.headers, text, json };
			result.errors.push(...checkResponse(expect, response));
			if (result.errors.length === 0 && step.save) saveValues(response, step.save, setup ? session.values : shared);
		} catch (error) {
			let message = "HTTP 请求失败";
			if (error instanceof ScenarioError) message = error.message;
			else if (error.name === "TimeoutError" || error.name === "AbortError") message = "HTTP 请求超时";
			else if (/^[A-Z][A-Z0-9_]+$/.test(error.cause?.code ?? "")) message += " (" + error.cause.code + ")";
			result.errors.push(message);
		}
		result.ok = result.errors.length === 0;
		result.durationMs = elapsed(start);
		return { result, response };
	}

	const sessions = await Promise.all(Object.entries(config.users ?? {}).map(async ([user, settings]) => {
		const results = [];
		for (const step of settings.setup ?? []) {
			const { result } = await execute(step, user, true);
			results.push(result);
			if (!result.ok) break;
		}
		return results;
	}));
	report.results.push(...sessions.flat());
	if (report.results.every((result) => result.ok)) {
		for (const step of config.steps) {
			if (!step.parallel) {
				const { result } = await execute(step, step.user);
				report.results.push(result);
				if (!result.ok) break;
				continue;
			}
			const start = performance.now();
			const requests = await Promise.all(step.parallel.map((child) => execute(child, child.user)));
			const results = requests.map(({ result }) => result);
			const errors = [];
			try {
				const rules = render(step.expectCounts ?? [], { shared, env });
				for (const [index, rule] of rules.entries()) {
					const matched = requests.filter(({ response }) => response && checkResponse(rule.expect, response).length === 0).length;
					if (matched !== rule.count) errors.push("并发断言 " + (index + 1) + " 期望 " + rule.count + " 条，实际 " + matched + " 条");
				}
			} catch (error) {
				if (!(error instanceof ScenarioError)) throw error;
				errors.push(error.message);
			}
			const ok = errors.length === 0 && results.every((result) => result.ok);
			report.results.push({ name: step.name, phase: "parallel", ok, durationMs: elapsed(start), errors, results });
			if (!ok) break;
		}
	}
	report.ok = report.results.every((result) => result.ok);
	report.durationMs = elapsed(started);
	return report;
}
