import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { APIRoute } from "astro";
import gltfArticle from "../../content/posts/threejs-roadmap-04-gltf-animation.md?raw";
import pickingArticle from "../../content/posts/threejs-roadmap-05-picking-ui.md?raw";

export const prerender = true;

const projectFiles = [
	"README.md",
	"index.html",
	"package.json",
	"package-lock.json",
	"vite.config.js",
	"src/main.js",
	"src/style.css",
];

function extractModule(article: string, filename: string): string {
	const blocks = article
		.replaceAll("\r\n", "\n")
		.matchAll(/^```js title="([^"]+)"\n([\s\S]*?)^```[ \t]*$/gm);
	const matching = [...blocks].filter(([, title]) => title === filename);
	if (matching.length !== 1) {
		throw new Error(`Expected one tutorial code block for ${filename}`);
	}
	return matching[0][2];
}

export const GET: APIRoute = () => {
	const temp = realpathSync(tmpdir());
	const staging = mkdtempSync(join(temp, "threejs-roadmap-"));
	const root = join(staging, "threejs-roadmap-lab");
	try {
		for (const file of projectFiles) {
			const destination = join(root, file);
			mkdirSync(dirname(destination), { recursive: true });
			copyFileSync(resolve("lab/threejs-roadmap", file), destination);
		}
		writeFileSync(
			join(root, "src/model-slot.js"),
			extractModule(gltfArticle, "src/model-slot.js"),
		);
		writeFileSync(
			join(root, "src/picking.js"),
			extractModule(pickingArticle, "src/picking.js"),
		);
		const modelDir = join(root, "public/models");
		mkdirSync(modelDir, { recursive: true });
		copyFileSync(
			resolve("public/threejs-roadmap/models/inspection-panel.gltf"),
			join(modelDir, "inspection-panel.gltf"),
		);
		const archive = execFileSync("tar", [
			"-czf",
			"-",
			"-C",
			staging,
			basename(root),
		]);
		return new Response(new Uint8Array(archive), {
			headers: { "Content-Type": "application/gzip" },
		});
	} finally {
		const target = realpathSync(staging);
		if (
			dirname(target) === temp &&
			basename(target).startsWith("threejs-roadmap-")
		) {
			rmSync(target, { recursive: true, force: true });
		}
	}
};
