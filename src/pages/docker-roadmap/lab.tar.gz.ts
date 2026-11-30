import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { APIRoute } from "astro";

export const prerender = true;

export const GET: APIRoute = () => {
	const archive = execFileSync("tar", [
		"-czf",
		"-",
		"-C",
		resolve("lab/docker-roadmap"),
		".dockerignore",
		".env.example",
		"Dockerfile",
		"README.md",
		"compose.yaml",
		"compose.dev.yaml",
		"mysql-init.sql",
		"package.json",
		"package-lock.json",
		"src/index.html",
		"src/server.mjs",
	]);
	return new Response(new Uint8Array(archive), {
		headers: { "Content-Type": "application/gzip" },
	});
};
