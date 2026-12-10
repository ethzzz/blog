const identifier = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const pointer = /^(?:\/(?:[^~]|~[01])*)?$/;
const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function requireValid(condition, field, expected) {
	if (!condition) throw new Error(field + " " + expected);
}

function fields(value, allowed, field) {
	requireValid(isObject(value), field, "必须是对象");
	for (const key of Object.keys(value)) {
		requireValid(allowed.includes(key), field + "." + key, "不是支持的配置项");
	}
}

function optional(value, check) {
	if (value !== undefined) check(value);
}

function string(value, field) {
	requireValid(typeof value === "string" && value.length > 0, field, "必须是非空字符串");
}

function array(value, field) {
	requireValid(Array.isArray(value) && value.length > 0, field, "必须是非空数组");
}

function headers(value, field) {
	requireValid(isObject(value), field, "必须是对象");
	for (const [key, content] of Object.entries(value)) {
		string(content, field + "." + key);
		try {
			new Headers({ [key]: content });
		} catch {
			throw new Error(field + "." + key + " 不是有效的 HTTP 头");
		}
	}
}

function jsonPaths(value, field) {
	requireValid(Array.isArray(value), field, "必须是数组");
	for (const path of value) {
		requireValid(typeof path === "string" && pointer.test(path), field, "必须使用 JSON Pointer");
	}
}

function checkExpectation(value, field) {
	fields(value, ["status", "json", "exists", "absent", "headers", "textIncludes", "anyOf"], field);
	requireValid(Object.keys(value).length > 0, field, "至少需要一项断言");
	optional(value.status, (status) => {
		requireValid(Number.isInteger(status) && status >= 100 && status <= 599, field + ".status", "必须是 HTTP 状态码");
	});
	optional(value.json, (json) => {
		requireValid(isObject(json), field + ".json", "必须是对象");
		jsonPaths(Object.keys(json), field + ".json");
		requireValid(Object.keys(json).length > 0, field + ".json", "至少需要一个 JSON Pointer");
	});
	for (const key of ["exists", "absent"]) {
		optional(value[key], (paths) => {
			array(paths, field + "." + key);
			jsonPaths(paths, field + "." + key);
		});
	}
	optional(value.headers, (items) => {
		headers(items, field + ".headers");
		requireValid(Object.keys(items).length > 0, field + ".headers", "至少需要一个响应头");
	});
	optional(value.textIncludes, (text) => string(text, field + ".textIncludes"));
	optional(value.anyOf, (options) => {
		array(options, field + ".anyOf");
		options.forEach((option, index) => checkExpectation(option, field + ".anyOf[" + index + "]"));
	});
}

function checkRequest(request, field) {
	fields(request, ["method", "path", "headers", "body", "text"], field);
	string(request.path, field + ".path");
	requireValid(/^\/(?!\/)/.test(request.path) && !/[\\#\r\n\t]/.test(request.path), field + ".path", "必须是站内绝对路径");
	const method = Object.hasOwn(request, "method") ? request.method : "GET";
	requireValid(methods.has(method), field + ".method", "必须是受支持的大写 HTTP 方法");
	optional(request.headers, (items) => headers(items, field + ".headers"));
	optional(request.text, (text) => string(text, field + ".text"));
	requireValid(!(Object.hasOwn(request, "body") && Object.hasOwn(request, "text")), field, "只能配置 body 或 text 其中之一");
	requireValid(!["GET", "HEAD"].includes(method) || (!Object.hasOwn(request, "body") && !Object.hasOwn(request, "text")),
		field, "GET 和 HEAD 不能带请求体");
}

function checkSave(value, field) {
	requireValid(isObject(value), field, "必须是对象");
	for (const [key, source] of Object.entries(value)) {
		requireValid(identifier.test(key) && !["runId", "env", "user"].includes(key), field + "." + key, "不是可用的变量名");
		if (typeof source === "string") {
			jsonPaths([source], field + "." + key);
		} else {
			fields(source, ["header"], field + "." + key);
			string(source.header, field + "." + key + ".header");
		}
	}
}

function checkStep(step, at, { users, setup = false, parallel = false, requireExpectation = true }) {
	fields(step, ["name", "request", "expect", ...(setup ? [] : ["user"]), ...(parallel ? [] : ["save"])], at);
	string(step.name, at + ".name");
	checkRequest(step.request, at + ".request");
	optional(step.user, (user) => {
		requireValid(typeof user === "string" && Object.hasOwn(users, user), at + ".user", "必须引用已配置的用户");
	});
	if (requireExpectation || step.expect !== undefined) checkExpectation(step.expect, at + ".expect");
	optional(step.save, (value) => checkSave(value, at + ".save"));
}

export function validateConfig(config, override) {
	fields(config, ["name", "baseUrl", "timeoutMs", "users", "steps"], "配置");
	string(config.name, "name");
	let base;
	try {
		base = new URL(override ?? config.baseUrl);
	} catch {
		throw new Error("baseUrl 必须是有效的 HTTP(S) 源地址");
	}
	requireValid(["http:", "https:"].includes(base.protocol) && base.pathname === "/" && !base.search &&
		!base.hash && !base.username && !base.password, "baseUrl", "必须是 HTTP(S) 源地址，只包含协议、主机及可选的端口");
	optional(config.timeoutMs, (ms) => requireValid(Number.isInteger(ms) && ms > 0 && ms <= 2_147_483_647, "timeoutMs", "必须是正整数毫秒"));
	const users = Object.hasOwn(config, "users") ? config.users : {};
	requireValid(isObject(users), "users", "必须是对象");
	for (const [name, user] of Object.entries(users)) {
		const at = "users." + name;
		requireValid(identifier.test(name), at, "不是有效用户标识");
		fields(user, ["headers", "setup"], at);
		optional(user.headers, (items) => headers(items, at + ".headers"));
		optional(user.setup, (steps) => {
			array(steps, at + ".setup");
			steps.forEach((step, index) => checkStep(step, at + ".setup[" + index + "]", { users, setup: true }));
		});
	}
	array(config.steps, "steps");
	config.steps.forEach((step, index) => {
		const at = "steps[" + index + "]";
		if (!Object.hasOwn(step ?? {}, "parallel")) {
			checkStep(step, at, { users });
			return;
		}
		fields(step, ["name", "parallel", "expectCounts"], at);
		string(step.name, at + ".name");
		array(step.parallel, at + ".parallel");
		requireValid(step.parallel.length >= 2, at + ".parallel", "至少需要两个请求");
		optional(step.expectCounts, (counts) => {
			array(counts, at + ".expectCounts");
			counts.forEach((rule, number) => {
				const ruleAt = at + ".expectCounts[" + number + "]";
				fields(rule, ["count", "expect"], ruleAt);
				requireValid(Number.isInteger(rule.count) && rule.count >= 0 && rule.count <= step.parallel.length,
					ruleAt + ".count", "必须在 0 与并发请求总数之间");
				checkExpectation(rule.expect, ruleAt + ".expect");
			});
		});
		step.parallel.forEach((child, number) => checkStep(child, at + ".parallel[" + number + "]",
			{ users, parallel: true, requireExpectation: step.expectCounts === undefined }));
	});
	return base;
}
