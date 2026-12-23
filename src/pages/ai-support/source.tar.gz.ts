import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { APIRoute } from "astro";

export const prerender = true;

const files = [
	".dockerignore",
	".gitignore",
	".gitattributes",
	"data",
	"Dockerfile",
	"README.md",
	"compose.yaml",
	"dev.env.example",
	"ops/nginx.conf",
	"service/pom.xml",
	"service/src",
	"smoke.mjs",
	"tests",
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
		["-czf", "-", "-C", root, ...files.map((file) => `ai-support/${file}`)],
		{
			maxBuffer: 4 * 1024 * 1024,
		},
	);
	return new Response(new Uint8Array(archive), {
		headers: {
			"Content-Type": "application/gzip",
			"Content-Disposition": 'attachment; filename="ai-support.tar.gz"',
			"X-Content-Type-Options": "nosniff",
		},
	});
};
