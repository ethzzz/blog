import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { runScenario } from "./runner.mjs";

const usage = [
	"用法",
	"  node tools/http-scenarios/cli.mjs <配置.json> [--base <地址>] [--report <报告.json>]",
	"  node tools/http-scenarios/cli.mjs --demo [--report <报告.json>]",
	"",
	"--demo 自动启动本机样例，完整执行后关闭服务。"
].join("\n");

function printResult(result, indent = "") {
	const actor = result.user ? " [" + result.user + "]" : "";
	const status = result.status ? " · HTTP " + result.status : "";
	console.log(indent + (result.ok ? "PASS " : "FAIL ") + result.name + actor + status + " · " + result.durationMs + " ms");
	for (const error of result.errors) console.log(indent + "  " + error);
	for (const child of result.results ?? []) printResult(child, indent + "  ");
}

async function main() {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: { base: { type: "string" }, report: { type: "string" }, demo: { type: "boolean" }, help: { type: "boolean" } }
	});
	if (values.help) {
		console.log(usage);
		return;
	}
	if (values.demo ? positionals.length !== 0 || values.base : positionals.length !== 1) throw new Error(usage);
	const source = values.demo ? new URL("../../lab/http-scenarios/demo.json", import.meta.url) : positionals[0];
	const file = await readFile(source, "utf8");
	let config;
	try { config = JSON.parse(file.replace(/^\uFEFF/, "")); }
	catch { throw new Error("配置文件不是有效的 JSON"); }
	const demo = values.demo ? await (await import("../../lab/http-scenarios/demo-server.mjs")).startDemo() : undefined;
	try {
		const report = await runScenario(config, { baseUrl: demo?.baseUrl ?? values.base });
		console.log(report.name + " · " + report.target);
		for (const result of report.results) printResult(result);
		console.log((report.ok ? "通过" : "未通过，后续步骤停止") + " · " + report.durationMs + " ms");
		if (values.report) {
			await writeFile(values.report, JSON.stringify(report, null, 2) + "\n", "utf8");
			console.log("JSON 报告 " + values.report);
		}
		if (!report.ok) process.exitCode = 1;
	} finally {
		if (demo) await demo.close();
	}
}

main().catch((error) => {
	console.error(error.message);
	process.exitCode = 2;
});
