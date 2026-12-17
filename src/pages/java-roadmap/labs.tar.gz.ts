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
import importLab from "../../content/posts/java-roadmap-11a-maven-io-lab.mdx?raw";
import taskCenter from "../../content/posts/java-roadmap-12-springboot-mybatis.mdx?raw";

export const prerender = true;

const archiveRoot = "java-roadmap-labs";

function writeProject(
	directory: string,
	article: string,
	expectedCount: number,
) {
	const files = new Map<string, string>();
	const source = article.replace(/\r\n/g, "\n");
	const blocks = source.matchAll(
		/^```[a-z]+ +title="(pom\.xml|src\/[a-zA-Z0-9_./-]+)"[^\n]*\n([\s\S]*?)^```[ \t]*$/gm,
	);
	for (const [, path, body] of blocks) {
		const segments = path.split("/");
		if (
			segments.some(
				(segment) => !segment || segment === "." || segment === "..",
			) ||
			files.has(path)
		) {
			throw new Error(`Invalid or duplicate Java lab file: ${path}`);
		}
		files.set(path, body);
	}
	if (!files.has("pom.xml") || files.size !== expectedCount) {
		throw new Error(`Unexpected Java lab files in ${basename(directory)}`);
	}
	for (const [path, body] of files) {
		const file = join(directory, path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, body, "utf8");
	}
}

export const GET: APIRoute = () => {
	const tempRoot = realpathSync(tmpdir());
	const staging = mkdtempSync(join(tempRoot, "java-roadmap-"));
	try {
		const projectRoot = join(staging, archiveRoot);
		writeProject(join(projectRoot, "task-import"), importLab, 3);
		writeProject(join(projectRoot, "task-center"), taskCenter, 13);
		writeFileSync(
			join(projectRoot, "README.txt"),
			[
				"Java 学习路线 · 两个独立 Maven 工程",
				"使用 JDK 21 和 Maven 3.9，先运行 mvn -v 核对 JDK。",
				"",
				"task-import（11A）：进入目录后运行 mvn test，无需 Docker。",
				"task-center（12）：按本章的「启动和验证」配置 MySQL 与 DB_PASSWORD，",
				"然后进入工程目录执行 mvn test 或 mvn spring-boot:run。",
				"",
				"https://haolo.cloud/blog/posts/java-roadmap-11a-maven-io-lab/",
				"https://haolo.cloud/blog/posts/java-roadmap-12-springboot-mybatis/",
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
					'attachment; filename="java-roadmap-labs.tar.gz"',
				"X-Content-Type-Options": "nosniff",
			},
		});
	} finally {
		const target = realpathSync(staging);
		if (
			dirname(target) === tempRoot &&
			basename(target).startsWith("java-roadmap-")
		) {
			rmSync(target, { recursive: true, force: true });
		}
	}
};
