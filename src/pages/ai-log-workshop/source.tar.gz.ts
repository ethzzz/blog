import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { APIRoute } from "astro";

export const prerender = true;

const files = [
	".dockerignore",
	".gitignore",
	"Dockerfile",
	"README.md",
	"compose.yaml",
	"compose.local.yaml",
	"dev.env.example",
	"ops/nginx-workbench.conf",
	"service/pom.xml",
	"service/src",
	"smoke.mjs",
	"ui/index.html",
	"ui/package.json",
	"ui/package-lock.json",
	"ui/src",
	"ui/tsconfig.json",
	"ui/vite.config.ts",
];

export const GET: APIRoute = () => {
	const root = resolve("lab");
	const archive = execFileSync(
		"tar",
		[
			"-czf",
			"-",
			"-C",
			root,
			...files.map((file) => `ai-log-workshop/${file}`),
		],
		{
			maxBuffer: 4 * 1024 * 1024,
		},
	);
	return new Response(new Uint8Array(archive), {
		headers: {
			"Content-Type": "application/gzip",
			"Content-Disposition": 'attachment; filename="ai-log-workshop.tar.gz"',
			"X-Content-Type-Options": "nosniff",
		},
	});
};
