export const AI_APP_CATEGORY = "AI应用开发学习路线";

/**
 * AI 应用开发路线由浅入深排序：
 * 00 总览 → 第一阶 原理速通（01–05）→ 第二阶 核心能力（06–07 → 14 MCP → 08 多模态）
 * → 第三阶 工程治理（09–12）→ 第四阶 团队知识库双系列实战（workshop 00 → be 01–03 → fe 01–02 → 13 毕业验收）
 */
const TOPIC_ORDER: Record<string, number> = {
	"ai-app-roadmap-00-overview": 0,
	"ai-app-roadmap-01-llm-api-basics": 10,
	"ai-app-roadmap-02-client-engineering": 11,
	"ai-app-roadmap-03-prompt-engineering": 12,
	"ai-app-roadmap-04-streaming-sse": 13,
	"ai-app-roadmap-05-structured-output": 14,
	"ai-app-roadmap-06-embeddings-and-rag": 20,
	"ai-app-roadmap-07-agent-basics": 21,
	"ai-app-roadmap-14-mcp-tools": 22,
	"ai-app-roadmap-08-multimodal": 23,
	"ai-app-roadmap-09-product-integration": 30,
	"ai-app-roadmap-10-eval-and-quality": 31,
	"ai-app-roadmap-11-gateway-and-infra": 32,
	"ai-app-roadmap-12-security-and-compliance": 33,
	"ai-app-workshop-00-overview": 40,
	"ai-app-workshop-be-01-chat-and-rag": 41,
	"ai-app-workshop-be-02-agent-mcp-media": 42,
	"ai-app-workshop-be-03-eval-quota-deploy": 43,
	"ai-app-workshop-fe-01-shell-and-streaming": 51,
	"ai-app-workshop-fe-02-rag-agent-media-ops": 52,
	"ai-app-roadmap-13-project-ai-app": 60,
};

export function aiAppRoadmapOrder(slug: string): number {
	const hit = TOPIC_ORDER[slug];
	if (hit !== undefined) return hit;
	const be = slug.match(/^ai-app-workshop-be-(\d+)-/);
	if (be) return 40 + Number(be[1]);
	const fe = slug.match(/^ai-app-workshop-fe-(\d+)-/);
	if (fe) return 50 + Number(fe[1]);
	const topic = Number(slug.match(/^ai-app-roadmap-(\d+)-/)?.[1] ?? 99);
	return 100 + topic;
}
