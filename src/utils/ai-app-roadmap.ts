export const AI_APP_CATEGORY = "AI应用开发学习路线";

export function aiAppRoadmapOrder(slug: string): number {
	if (slug === "ai-app-workshop-00-overview") return 1;
	const be = slug.match(/^ai-app-workshop-be-(\d+)-/);
	if (be) return 10 + Number(be[1]);
	const fe = slug.match(/^ai-app-workshop-fe-(\d+)-/);
	if (fe) return 20 + Number(fe[1]);
	const stage = slug.match(/^ai-app-workshop-(\d+)-/);
	if (stage) return Number(stage[1]);
	const topic = Number(slug.match(/^ai-app-roadmap-(\d+)-/)?.[1] ?? 99);
	if (topic === 0) return 0;
	if (topic === 13) return 30;
	return 100 + topic;
}
