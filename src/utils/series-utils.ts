import type { CollectionEntry } from "astro:content";
import { INTERVIEW_RECORD_CATEGORY } from "../constants/constants";
import { CONTENT_MODULES } from "../constants/roadmap-modules";
import {
	AGENT_FULLSTACK_CATEGORY,
	agentFullstackOrder,
} from "./agent-fullstack-roadmap";
import { AI_APP_CATEGORY, aiAppRoadmapOrder } from "./ai-app-roadmap";

/**
 * 系列（= 同一 category）的划分与排序。
 *
 * 背景：`getSortedPosts()` 原本按全站发布时间排上一篇/下一篇，
 * 于是「React 路线」的文章会链到「前端工程化」——读者完全不知道为什么连在一起。
 * 这里把同一 category 的文章收成一个系列，支持：
 * 1) 常规单线路线：按 slug 序号升序（`appendix` 固定排末尾）；
 * 2) 前后端双系列项目：按「00-overview → 后端(be) → 前端(fe) → 运维(ops) → 迭代(iteration)」分组排序，
 *    避免 be-01 / fe-01 / iteration-01 序号并列互相交错。
 */

export type PostEntry = CollectionEntry<"posts">;

export type SeriesItem = {
	slug: string;
	/** 原始标题（上一篇/下一篇按钮用它，保留「03 · 」前缀便于对照） */
	title: string;
	/** 去掉前缀序号后的标题，用于系列列表（序号单独渲染成徽标） */
	label: string;
	/** 系列内序号；slug 里解析不到时为 null */
	order: number | null;
	/** 列表左侧紧凑徽标（如 01、后1、前2、迭1、附） */
	badge: string;
};

export type SeriesInfo = {
	/** 分类名，例如「React学习路线」 */
	name: string;
	/** 对应的路线/项目总览页（不带 base 前缀，渲染时经 url() 处理），没有则为 null */
	roadmapUrl: string | null;
	items: SeriesItem[];
	/** 当前文章在 items 里的下标（0 开始） */
	currentIndex: number;
	prev: SeriesItem | null;
	next: SeriesItem | null;
};

/**
 * category → 路线/项目总览页，单一数据源仍是 roadmap-modules.ts。
 *
 * 先注册无 slugPrefix 的主模块（独占整类，避免 AI 应用工作坊抢占 AI 应用开发主路线），
 * 再补齐「带 slugPrefix 但拥有独立 category」的项目系列（如 AgentDesk、AgentStudio、模型网关等）。
 */
const ROADMAP_URL_BY_CATEGORY = new Map<string, string>();
for (const m of CONTENT_MODULES) {
	if (!m.slugPrefix) ROADMAP_URL_BY_CATEGORY.set(m.category, m.url);
}
for (const m of CONTENT_MODULES) {
	if (m.slugPrefix && !ROADMAP_URL_BY_CATEGORY.has(m.category)) {
		ROADMAP_URL_BY_CATEGORY.set(m.category, m.url);
	}
}

/**
 * 从 slug 里取「最后一段独立数字」作为系列序号。
 *
 * 必须取最后一段：`fullstack-12w-05` 里的 `12w` 不是序号，`05` 才是；
 * `react-roadmap-03-render-and-keys` 只有一个数字，取到 `03`。
 */
export function seriesOrderOf(slug: string): number | null {
	const matches = [...slug.matchAll(/(?:^|-)(\d+)(?=-|$)/g)];
	if (matches.length === 0) return null;
	return Number(matches[matches.length - 1][1]);
}

/** 双系列与附录轨道权重：总览(0) → 后端(1) → 前端(2) → 运维(3) → 迭代(4) → 附录(9) */
function trackRankOf(slug: string): number {
	if (slug.endsWith("-00-overview")) return 0;
	if (slug.includes("-be-")) return 1;
	if (slug.includes("-fe-")) return 2;
	if (slug.includes("-ops-")) return 3;
	if (slug.includes("-iteration-")) return 4;
	if (slug.includes("-appendix-")) return 9;
	return 0;
}

function badgeOf(slug: string, order: number | null, index: number): string {
	if (slug.includes("-appendix-")) return "附";
	if (slug.endsWith("-00-overview")) return "00";
	const n = order ?? index + 1;
	if (slug.includes("-be-")) return `后${n}`;
	if (slug.includes("-fe-")) return `前${n}`;
	if (slug.includes("-ops-")) return `运${n}`;
	if (slug.includes("-iteration-")) return `迭${n}`;
	return String(n);
}

/** 标题前可能带「03 · 」这类序号，列表里已单独显示序号，这里剥掉避免重复 */
export function stripTitleOrder(title: string): string {
	return title.replace(/^\s*\d+\s*[·、:：.]\s*/, "").trim();
}

/**
 * 建立 slug → 系列信息 的映射。构建期调用一次即可。
 * 单篇分类（如「随笔」）也会返回长度 1 的系列，由调用方决定是否渲染。
 */
export function buildSeriesBySlug(
	entries: PostEntry[],
): Map<string, SeriesInfo> {
	const groups = new Map<string, PostEntry[]>();

	for (const entry of entries) {
		const key = entry.data.category || "未分类";
		const list = groups.get(key);
		if (list) list.push(entry);
		else groups.set(key, [entry]);
	}

	const result = new Map<string, SeriesInfo>();

	for (const [name, list] of groups) {
		// 面试记录的 slug 后缀是日期，按发布日期排序。
		const orderOf = (entry: PostEntry) =>
			name === INTERVIEW_RECORD_CATEGORY ? null : seriesOrderOf(entry.slug);
		const hasTrackSplit = list.some(
			(e) =>
				e.slug.includes("-be-") ||
				e.slug.includes("-fe-") ||
				e.slug.includes("-ops-") ||
				e.slug.includes("-iteration-") ||
				e.slug.includes("-appendix-"),
		);
		const everyPostNumbered = list.every(
			(entry) => orderOf(entry) !== null || entry.slug.includes("-appendix-"),
		);

		const sorted = [...list].sort((a, b) => {
			if (name === AI_APP_CATEGORY) {
				return aiAppRoadmapOrder(a.slug) - aiAppRoadmapOrder(b.slug);
			}
			if (name === AGENT_FULLSTACK_CATEGORY) {
				return agentFullstackOrder(a.slug) - agentFullstackOrder(b.slug);
			}
			if (hasTrackSplit) {
				const ta = trackRankOf(a.slug);
				const tb = trackRankOf(b.slug);
				if (ta !== tb) return ta - tb;
			}
			if (everyPostNumbered || hasTrackSplit) {
				const oa = orderOf(a) ?? 9999;
				const ob = orderOf(b) ?? 9999;
				if (oa !== ob) return oa - ob;
			}
			return (
				new Date(a.data.published).getTime() -
				new Date(b.data.published).getTime()
			);
		});

		const items: SeriesItem[] = sorted.map((e, idx) => {
			const order =
				name === AGENT_FULLSTACK_CATEGORY
					? agentFullstackOrder(e.slug)
					: orderOf(e);
			return {
				slug: e.slug,
				title: e.data.title,
				label: stripTitleOrder(e.data.title),
				order,
				badge:
					name === AGENT_FULLSTACK_CATEGORY
						? e.slug.includes("-appendix-")
							? "附"
							: String(order).padStart(2, "0")
						: badgeOf(e.slug, order, idx),
			};
		});

		const roadmapUrl = ROADMAP_URL_BY_CATEGORY.get(name) ?? null;

		sorted.forEach((entry, index) => {
			result.set(entry.slug, {
				name,
				roadmapUrl,
				items,
				currentIndex: index,
				prev: index > 0 ? items[index - 1] : null,
				next: index < items.length - 1 ? items[index + 1] : null,
			});
		});
	}

	return result;
}
