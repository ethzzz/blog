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
import taskStore from "../../content/posts/java-roadmap-07-interface-abstract.mdx?raw";
import taskBoard from "../../content/posts/java-roadmap-08-collections.mdx?raw";
import taskReport from "../../content/posts/java-roadmap-10-lambda-stream.mdx?raw";
import taskRace from "../../content/posts/java-roadmap-11-thread-basics.mdx?raw";
import importLab from "../../content/posts/java-roadmap-12-maven-io-junit.mdx?raw";
import taskCenter from "../../content/posts/java-roadmap-13-springboot-mybatis.mdx?raw";
import { writeBackendLabs } from "../../utils/java-roadmap-labs";

export const prerender = true;

const archiveRoot = "java-roadmap-labs";

function writeBoardLabs(directory: string) {
	mkdirSync(directory, { recursive: true });
	for (const [filename, article] of [
		["TaskStoreLab.java", taskStore],
		["TaskBoardLab.java", taskBoard],
		["TaskReportLab.java", taskReport],
		["CompleteRace.java", taskRace],
	] as const) {
		const blocks = article
			.replace(/\r\n/g, "\n")
			.matchAll(/^```java title="(\w+\.java)"\n([\s\S]*?)^```[ \t]*$/gm);
		const matches = Array.from(blocks).filter((block) => block[1] === filename);
		if (matches.length !== 1) {
			throw new Error(`Expected one Java lab block for ${filename}`);
		}
		writeFileSync(join(directory, filename), matches[0][2], "utf8");
	}
}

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
		writeBoardLabs(join(projectRoot, "task-board"));
		writeProject(join(projectRoot, "task-import"), importLab, 3);
		writeProject(join(projectRoot, "task-center"), taskCenter, 13);
		writeBackendLabs(projectRoot);
		writeFileSync(
			join(projectRoot, "README.txt"),
			[
				"Java 学习路线（系统教材版） · 从任务板到工单服务",
				"第 13–21 章从 README.md 开始，含实验数据库与多用户验收命令。",
				"进入 task-board，使用 JDK 21 运行以下命令。",
				"第 07 章  java TaskStoreLab.java",
				"第 08 章  java TaskBoardLab.java",
				"第 09 章  按第 09 章修改 TaskBoardLab.java，重跑第 08 章的命令。",
				"第 10 章  javac -encoding UTF-8 TaskBoardLab.java TaskReportLab.java",
				"          java TaskReportLab",
				"第 11 章  java CompleteRace.java",
				"https://haolo.cloud/blog/posts/java-roadmap-09-exception-generics/",
				"",
				"以下两个工程需要 Maven 3.9，先运行 mvn -v 核对 JDK。",
				"",
				"task-import（第 12 章）：进入目录后运行 mvn test，无需 Docker。",
				"task-center（第 13 章）：按本章的「启动和验证」配置 MySQL 与 DB_PASSWORD，",
				"然后进入工程目录执行 mvn test 或 mvn spring-boot:run。",
				"",
				"https://haolo.cloud/blog/posts/java-roadmap-12-maven-io-junit/",
				"https://haolo.cloud/blog/posts/java-roadmap-13-springboot-mybatis/",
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
