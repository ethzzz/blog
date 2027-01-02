/**
 * 「Agent 全栈开发路线」唯一排序真相源（不改历史文章 slug，保持既有 URL 零断链）。
 *
 * 循序渐进 5 篇 15 章 + 附录（由浅入深，共 17 篇）：
 *   第一篇（01–03）：模型底层原理 → Prompt/Context 工程 → Loop 状态机与 Checkpoint
 *   第二篇（04–06）：生产级 RAG → 主流框架对照（LangGraph/LlamaIndex/CrewAI）→ 工具协议生态（MCP/Skills/A2A）
 *   第三篇（07–09）：长期记忆与 GraphRAG → 多 Agent 架构 → 代码沙箱与 Browser/Computer Use
 *   第四篇（10–11）：Trajectory 评测与可观测 → 安全红蓝攻防与多模型路由/微调降本
 *   第五篇（12–15）：C 端行业落地 → B 端企业级系统集成 → 产品 Sense 与 ROI 迭代 → 毕业综合总装与脱手挑战
 *   附录：全书速查手册与高频排雷 TOP 25
 */

export const AGENT_FULLSTACK_CATEGORY = "Agent全栈学习路线";

export const AGENT_FULLSTACK_SLUG_ORDER = [
	"agent-fullstack-roadmap-00-overview",
	"agent-fullstack-roadmap-01-llm-fundamentals",
	"agent-fullstack-roadmap-02-prompt-context-engineering",
	"agent-fullstack-roadmap-03-loop-engineering",
	"agent-fullstack-roadmap-04-production-rag",
	"agent-fullstack-roadmap-05-frameworks-langgraph-llamaindex-crewai",
	"agent-fullstack-roadmap-09-mcp-and-skills-protocol",
	"agent-fullstack-roadmap-13-memory-personalization-and-graph-rag",
	"agent-fullstack-roadmap-10-multi-agent-architecture",
	"agent-fullstack-roadmap-11-code-sandbox-and-computer-use",
	"agent-fullstack-roadmap-12-agent-eval-and-observability",
	"agent-fullstack-roadmap-14-agent-security-and-model-ops",
	"agent-fullstack-roadmap-06-c-end-agent-practice",
	"agent-fullstack-roadmap-07-b-end-enterprise-agent",
	"agent-fullstack-roadmap-08-product-sense-and-iteration",
	"agent-fullstack-roadmap-15-capstone-and-challenge",
	"agent-fullstack-roadmap-appendix-quick-reference",
] as const;

const ORDER_BY_SLUG = new Map<string, number>(
	AGENT_FULLSTACK_SLUG_ORDER.map((slug, idx) => [slug, idx]),
);

export function agentFullstackOrder(slug: string): number {
	const hit = ORDER_BY_SLUG.get(slug);
	return hit !== undefined ? hit : 999;
}

export const AGENT_FULLSTACK_PARTS = [
	{
		title: "第一篇 · 模型底层与单 Agent 核心工程（01–03）",
		description:
			"先建立大模型推理物理学心智（Prefill/Decode/KV Cache/受限解码），再打牢 Prompt/Context 上下文管理与 Loop 状态机、断点审批恢复三块核心基石。",
		slugs: [
			"agent-fullstack-roadmap-01-llm-fundamentals",
			"agent-fullstack-roadmap-02-prompt-context-engineering",
			"agent-fullstack-roadmap-03-loop-engineering",
		],
	},
	{
		title: "第二篇 · 知识检索、主流框架与协议生态（04–06）",
		description:
			"攻克文档解析、切分、向量索引、混合召回重排与前置 ACL 权限过滤；把底层能力映射到 LangGraph/LlamaIndex/CrewAI 选型，并掌握远程 MCP、Agent Skills 与 A2A 开放协议。",
		slugs: [
			"agent-fullstack-roadmap-04-production-rag",
			"agent-fullstack-roadmap-05-frameworks-langgraph-llamaindex-crewai",
			"agent-fullstack-roadmap-09-mcp-and-skills-protocol",
		],
	},
	{
		title: "第三篇 · 高阶能力演进：记忆、多 Agent 与沙箱（07–09）",
		description:
			"突破单轮检索与单线程天花板：掌握带冲突合并的长期记忆与 Agentic/GraphRAG、Supervisor/Handoff/黑板多 Agent 拓扑，以及代码沙箱与 Browser/Computer Use 隔离工程。",
		slugs: [
			"agent-fullstack-roadmap-13-memory-personalization-and-graph-rag",
			"agent-fullstack-roadmap-10-multi-agent-architecture",
			"agent-fullstack-roadmap-11-code-sandbox-and-computer-use",
		],
	},
	{
		title: "第四篇 · 规模化生产防线：评测、可观测与安全降本（10–11）",
		description:
			"把能跑通的系统做成敢上生产的系统：落地 Trajectory 评测、pass^k 稳定性门禁与 OpenTelemetry/Langfuse 追踪，叠加 OWASP 红蓝攻防护栏、级联路由与微调降本。",
		slugs: [
			"agent-fullstack-roadmap-12-agent-eval-and-observability",
			"agent-fullstack-roadmap-14-agent-security-and-model-ops",
		],
	},
	{
		title: "第五篇 · C/B 端行业落地、产品闭环与毕业实战（12–15）",
		description:
			"将前四篇全部工程能力综合落地到 C 端高并发助手/客服/搜索投放与 B 端法务/财务/风控企业集成，以产品 Sense 与数据飞轮收口，最后通过全栈总装 20 条验收与脱手独立实战挑战检验交付成色。",
		slugs: [
			"agent-fullstack-roadmap-06-c-end-agent-practice",
			"agent-fullstack-roadmap-07-b-end-enterprise-agent",
			"agent-fullstack-roadmap-08-product-sense-and-iteration",
			"agent-fullstack-roadmap-15-capstone-and-challenge",
		],
	},
	{
		title: "附录 · 全书速查手册与高频排雷清单",
		description:
			"传统全栈 vs Agent 终极对照表、延迟/成本/熔断公式与 OTel 属性卡片、高频调试 CLI、线上事故排雷 TOP 25 及一线面试索引。",
		slugs: ["agent-fullstack-roadmap-appendix-quick-reference"],
	},
] as const;
