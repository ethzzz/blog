import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { APIRoute } from "astro";
import taskApiPost from "../../content/posts/golang-roadmap-12-project-task-api.mdx?raw";

export const prerender = true;

const archiveRoot = "golang-roadmap-labs";

function writeProject(
	directory: string,
	article: string,
	expectedCount: number,
) {
	const files = new Map<string, string>();
	const source = article.replace(/\r\n/g, "\n");
	const blocks = source.matchAll(
		/^```[a-z]+ +title="(go\.mod|cmd\/[a-zA-Z0-9_./-]+|internal\/[a-zA-Z0-9_./-]+)"[^\n]*\n([\s\S]*?)^```[ \t]*$/gm,
	);
	for (const [, path, body] of blocks) {
		const segments = path.split("/");
		if (
			segments.some(
				(segment) => !segment || segment === "." || segment === "..",
			) ||
			files.has(path)
		) {
			throw new Error(`Invalid or duplicate Go lab file: ${path}`);
		}
		files.set(path, body);
	}
	if (!files.has("go.mod") || files.size !== expectedCount) {
		throw new Error(
			`Unexpected Go lab files in ${basename(directory)}: got ${files.size}, expected ${expectedCount}`,
		);
	}
	for (const [path, body] of files) {
		const file = join(directory, path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, body, "utf8");
	}
}

export const GET: APIRoute = () => {
	const tempRoot = realpathSync(tmpdir());
	const staging = mkdtempSync(join(tempRoot, "golang-roadmap-"));
	try {
		const projectRoot = join(staging, archiveRoot);
		writeProject(join(projectRoot, "task-api"), taskApiPost, 7);
		writeFileSync(
			join(projectRoot, "README.txt"),
			[
				"Go 学习路线 · 配套实验工程包",
				"需要 Go 1.24+，先运行 go version 核对环境。",
				"",
				"task-api（第 12 篇毕业项目）：",
				"  cd task-api",
				"  go mod tidy",
				"  go test -race -v ./...",
				"  go run ./cmd/api",
				"",
				"配合正文阅读：",
				"https://haolo.cloud/blog/posts/golang-roadmap-12-project-task-api/",
				"https://haolo.cloud/blog/golang-roadmap/",
				"",
			].join("\n"),
			"utf8",
		);
		const archive = execFileSync(
			"tar",
			["-czf", "-", "-C", staging, archiveRoot],
			{
				maxBuffer: 1024 * 1024,
			},
		);
		return new Response(new Uint8Array(archive), {
			headers: {
				"Content-Type": "application/gzip",
				"Content-Disposition":
					'attachment; filename="golang-roadmap-labs.tar.gz"',
				"X-Content-Type-Options": "nosniff",
			},
		});
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
};
