import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// Only named snippets and the explicit support files below enter the public archive.
const root = "lab/java-roadmap";
const main = "src/main/java/com/demo/taskcenter";
const tests = "src/test/java/com/demo/taskcenter";
const resources = "src/main/resources";
const migrations = resources + "/db/migration";

function snippets(chapter: string) {
	const path = `src/content/posts/java-roadmap-${chapter}.mdx`;
	const text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
	const blocks = new Map<string, string>();
	for (const [, name, body] of text.matchAll(
		/^```\w+ title="([^"]+)"[^\n]*\n([\s\S]*?)^```[ \t]*$/gm,
	)) {
		if (blocks.has(name)) throw new Error(`Duplicate ${name} in ${path}`);
		blocks.set(name, body);
	}
	return (name: string) => {
		const body = blocks.get(name);
		if (!body) throw new Error(`Missing ${name} in ${path}`);
		return body;
	};
}

function save(dir: string, path: string, body: string) {
	const file = join(dir, path);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, body, "utf8");
}

function support(file: string) {
	return readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n");
}

export function writeBackendLabs(output: string): void {
	const base = snippets("13-springboot-mybatis");
	const proxy = snippets("14-spring-core-ioc-aop");
	const mvc = snippets("15-spring-mvc-contract");
	const indexes = snippets("16-mysql-index-transaction");
	const auth = snippets("17-auth-and-security");
	const testing = snippets("18-testing-junit-mockito");
	const cache = snippets("19-redis-cache-async");
	const orders = snippets("21-graduation-workorder");
	for (const name of [
		"MiniTx",
		"FakeDb",
		"TaskService",
		"LogService",
		"LogServiceImpl",
		"TaskServiceImpl",
		"TxProxy",
		"Demo",
	]) {
		const file = `labs/13-proxy/src/com/demo/taskcenter/lab13/${name}.java`;
		save(output, file, proxy("task-center/" + file));
	}
	for (const project of ["task-mvc", "task-api", "workorder"]) {
		const dir = join(output, project);
		const secure = project !== "task-mvc";
		const isOrder = project === "workorder";
		const java = (name: string, body: string) =>
			save(dir, `${main}/${name}.java`, body);
		const test = (name: string, body: string) =>
			save(dir, `${tests}/${name}.java`, body);
		const migration = (name: string, body: string) =>
			save(dir, `${migrations}/${name}.sql`, body);
		const fromMvc = (name: string) =>
			java(name, mvc(`task-center/${main}/${name}.java`));
		const pom = base("pom.xml")
			.replace(
				"<artifactId>task-center</artifactId>",
				`<artifactId>${project}</artifactId>`,
			)
			.replace(
				"  </dependencies>",
				[
					support("flyway.xml"),
					secure ? support("backend.xml") : "",
					"  </dependencies>",
				].join("\n"),
			)
			.replace("    </plugins>", support("failsafe.xml") + "    </plugins>");
		save(dir, "pom.xml", pom);
		save(
			dir,
			resources + "/application.yml",
			`spring.application.name: ${project}\n` +
				support("application.yml").replace(
					"LAB_DATABASE",
					project.replace("-", "_"),
				) +
				(secure ? support("backend.yml") : ""),
		);
		java("TaskApplication", base(main + "/TaskApplication.java"));
		for (const name of [
			"ApiResponse",
			"BusinessException",
			"TraceIdFilter",
			"GlobalExceptionHandler",
			"ErrorCode",
		]) {
			fromMvc("common/" + name);
		}
		fromMvc("config/JacksonConfig");
		if (secure) {
			java("security/JwtService", auth("security/JwtService.java"));
			for (const name of ["Account", "LoginController", "SecurityConfig"]) {
				java("security/" + name, support(`security/${name}.java`));
			}
			java(
				"security/DemoDataInitializer",
				support("security/DemoDataInitializer.java"),
			);
			save(dir, "Dockerfile", support("Dockerfile"));
		}
		if (isOrder) {
			migration("V1__schema", orders("V1__schema.sql"));
			migration("V2__seed_roles", orders("V2__seed_roles.sql"));
			java(
				"order/WorkOrderStatus",
				"package com.demo.taskcenter.order;\n\n" +
					orders("WorkOrderStatus.java"),
			);
			test(
				"order/WorkOrderStatusCheck",
				"package com.demo.taskcenter.order;\n\n" +
					orders("WorkOrderStatusCheck.java"),
			);
			for (const name of [
				"WorkOrderService",
				"WorkOrderController",
				"WorkOrderRepository",
			]) {
				java("order/" + name, support(`workorder/${name}.java`));
			}
			for (const name of [
				"WorkOrderControllerTest",
				"WorkOrderServiceTest",
				"WorkOrderIT",
			]) {
				test("order/" + name, support(`workorder/${name}.java`));
			}
			continue;
		}
		migration("V1__task", base(resources + "/schema.sql"));
		migration("V2__metadata", mvc("V2__metadata.sql"));
		migration("V3__indexes", support("V3__indexes.sql"));
		for (const name of [
			"Task",
			"dto/TaskSaveReq",
			"dto/TaskMeta",
			"dto/TaskQuery",
			"dto/ValidateGroups",
		]) {
			fromMvc("task/" + name);
		}
		fromMvc("common/PageResult");
		if (!secure) {
			for (const name of [
				"TaskController",
				"TaskService",
				"TaskMapper",
				"TaskAttachmentController",
			]) {
				fromMvc("task/" + name);
			}
			fromMvc("config/WebConfig");
			fromMvc("config/SlowApiInterceptor");
			test("task/TaskMvcIT", support("TaskMvcIT.java"));
			continue;
		}
		migration("V4__auth_and_owner", auth("identity.sql") + auth("owner.sql"));
		migration("V5__export_task", cache("V5__export_task.sql"));
		for (const name of ["TaskMapper", "TaskService", "TaskController"]) {
			java("task/" + name, support(`task-api/${name}.java`));
		}
		for (const name of [
			"cache/CachedTask",
			"cache/RedisLock",
			"cache/TaskCacheService",
			"config/AsyncConfig",
			"export/ExportService",
			"export/ExportController",
			"export/ExportTask",
			"export/ExportTaskMapper",
		]) {
			java(name, cache(`task-center/${main}/${name}.java`));
		}
		test(
			"cache/TaskCacheServiceTest",
			cache(`task-center/${tests}/cache/TaskCacheServiceTest.java`),
		);
		test(
			"task/dto/TaskQueryTest",
			testing(`task-center/${tests}/task/dto/TaskQueryTest.java`),
		);
		test("task/TaskApiIT", support("task-api/TaskApiIT.java"));
	}
	const seed = indexes("seed-100k.sql");
	if (!seed.includes("INSERT INTO task ")) {
		throw new Error("Expected the chapter 15 INSERT to target task");
	}
	save(
		output,
		"plan.sql",
		[
			"USE task_mvc;",
			"CREATE TEMPORARY TABLE lab_task_sample LIKE task_mvc.task;",
			"ALTER TABLE lab_task_sample DROP INDEX idx_task_list, DROP INDEX idx_task_due;",
			seed.replace("INSERT INTO task ", "INSERT INTO lab_task_sample "),
			support("plan.sql"),
			support("V3__indexes.sql").replaceAll("ON task(", "ON lab_task_sample("),
			support("plan.sql"),
		].join("\n"),
	);
	save(output, ".gitignore", ".env\n**/target/\n**/data/\n**/out/\n");
	for (const name of [
		"compose.yaml",
		"init.sql",
		"README.md",
		"check.mjs",
		"setup.mjs",
	]) {
		save(output, name, support(name));
	}
	for (const name of ["config", "cookies", "runner"]) {
		const file = `tools/http-scenarios/${name}.mjs`;
		save(output, file, readFileSync(file, "utf8"));
	}
	save(
		output,
		"workorder.json",
		readFileSync("lab/http-scenarios/workorder.json", "utf8"),
	);
}
