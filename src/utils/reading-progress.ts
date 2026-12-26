const STORAGE_KEY = "blog_reading_state_v1";

interface ReadRecord {
	title: string;
	url: string;
	category: string;
	ts: number;
}

interface ReadingState {
	read: Record<string, ReadRecord>;
	lastSlug: string | null;
}

function loadState(): ReadingState {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return { read: {}, lastSlug: null };
		const parsed = JSON.parse(raw) as Partial<ReadingState>;
		return {
			read: parsed.read && typeof parsed.read === "object" ? parsed.read : {},
			lastSlug: typeof parsed.lastSlug === "string" ? parsed.lastSlug : null,
		};
	} catch {
		return { read: {}, lastSlug: null };
	}
}

function saveState(state: ReadingState): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
	} catch {
		// 隐私模式或配额受限时静默忽略，不影响正常阅读
	}
}

export function updateReadingProgressBar(scrollTop: number): void {
	const bar = document.getElementById("reading-progress-bar");
	if (!bar) return;
	const post = document.getElementById("post-container");
	if (!post) {
		bar.style.opacity = "0";
		bar.style.transform = "scaleX(0)";
		return;
	}
	const docHeight =
		Math.max(
			document.documentElement.scrollHeight,
			document.body.scrollHeight,
		) - window.innerHeight;
	const progress =
		docHeight > 0 ? Math.min(1, Math.max(0, scrollTop / docHeight)) : 1;
	bar.style.opacity = "1";
	bar.style.transform = `scaleX(${progress.toFixed(4)})`;
}

export function syncReadingUi(currentScrollTop = 0): void {
	const state = loadState();

	// 1. 若当前在文章页，记录本地已读与最近阅读位置
	const postEl = document.getElementById("post-container");
	const slug = postEl?.dataset.postSlug;
	if (postEl && slug) {
		state.read[slug] = {
			title: postEl.dataset.postTitle ?? document.title,
			url: postEl.dataset.postUrl ?? window.location.pathname,
			category: postEl.dataset.postCategory ?? "",
			ts: Date.now(),
		};
		state.lastSlug = slug;
		saveState(state);

		// 点亮本系列目录里的「已读」标记（当前篇已有「当前」徽标，避免重复）
		const badges = document.querySelectorAll<HTMLElement>("[data-read-slug]");
		badges.forEach((el) => {
			const itemSlug = el.dataset.readSlug;
			if (itemSlug && itemSlug !== slug && state.read[itemSlug]) {
				el.classList.remove("hidden");
			}
		});
	}

	// 2. 首页「继续阅读」快捷条
	const bar = document.getElementById("continue-reading-bar");
	if (bar && state.lastSlug && state.read[state.lastSlug]) {
		const last = state.read[state.lastSlug];
		const link = document.getElementById(
			"continue-reading-link",
		) as HTMLAnchorElement | null;
		const meta = document.getElementById("continue-reading-meta");
		if (link) {
			link.href = last.url;
			link.textContent = last.title;
		}
		if (meta) {
			const totalRead = Object.keys(state.read).length;
			meta.textContent = last.category
				? `${last.category} · 累计已读 ${totalRead} 篇`
				: `累计已读 ${totalRead} 篇`;
		}
		bar.classList.remove("hidden");
	}

	// 3. 路线总览与项目实践卡片的本地已读进度徽章
	const cards = document.querySelectorAll<HTMLElement>(
		"[data-module-category]",
	);
	if (cards.length > 0) {
		const entries = Object.entries(state.read);
		cards.forEach((card) => {
			const cat = card.dataset.moduleCategory ?? "";
			const prefix = card.dataset.modulePrefix ?? "";
			const total = Number(card.dataset.moduleTotal ?? 0);
			const badge = card.querySelector<HTMLElement>("[data-module-progress]");
			if (!badge || !cat || total <= 0) return;

			let done = 0;
			for (const [readSlug, rec] of entries) {
				if (rec.category !== cat) continue;
				if (prefix && !readSlug.startsWith(prefix)) continue;
				done++;
			}
			if (done > 0) {
				const capped = Math.min(done, total);
				badge.textContent =
					capped >= total ? "已读完" : `已读 ${capped}/${total}`;
				badge.classList.remove("hidden");
			}
		});
	}

	updateReadingProgressBar(currentScrollTop);
}
