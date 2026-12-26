<script lang="ts">
import I18nKey from "@i18n/i18nKey";
import { i18n } from "@i18n/translation";
import Icon from "@iconify/svelte";
import { url } from "@utils/url-utils.ts";
import { onDestroy, onMount } from "svelte";
import type { SearchResult } from "@/global";

type SearchScope = "all" | "project" | "roadmap" | "interview" | "solution";

const SCOPES: { id: SearchScope; label: string }[] = [
	{ id: "all", label: "全部" },
	{ id: "project", label: "项目实践" },
	{ id: "roadmap", label: "学习路线" },
	{ id: "interview", label: "面试宝典" },
	{ id: "solution", label: "练习题解" },
];

const PROJECT_URL_RE =
	/\/posts\/(?:agent-desk|agent-studio|model-gateway|ai-workflow|ai-log-workshop|ai-ops-workshop|ai-app-workshop|ai-bi|ai-support|community-fullstack|dataviz-3d-workshop|fullstack-12w|notelab)-/;

function scopeOf(itemUrl: string): Exclude<SearchScope, "all"> | "other" {
	if (itemUrl.includes("/solutions/")) return "solution";
	if (itemUrl.includes("/posts/interview-")) return "interview";
	if (PROJECT_URL_RE.test(itemUrl)) return "project";
	if (/\/posts\/[a-z0-9-]+-roadmap-/.test(itemUrl)) return "roadmap";
	return "other";
}

function scopeBadge(itemUrl: string): string {
	switch (scopeOf(itemUrl)) {
		case "project":
			return "项目";
		case "roadmap":
			return "路线";
		case "interview":
			return "面试";
		case "solution":
			return "题解";
		default:
			return "文章";
	}
}

let keywordDesktop = "";
let keywordMobile = "";
let result: SearchResult[] = [];
let activeScope: SearchScope = "all";
let isSearching = false;
let pagefindLoaded = false;
let initialized = false;
let searchSeq = 0;
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let desktopInput: HTMLInputElement | null = null;
let mobileInput: HTMLInputElement | null = null;

const fakeResult: SearchResult[] = [
	{
		url: url("/"),
		meta: {
			title: "This Is a Fake Search Result",
		},
		excerpt:
			"Because the search cannot work in the <mark>dev</mark> environment.",
	},
	{
		url: url("/"),
		meta: {
			title: "If You Want to Test the Search",
		},
		excerpt: "Try running <mark>npm build && npm preview</mark> instead.",
	},
];

$: scopeCounts = {
	all: result.length,
	project: result.filter((r) => scopeOf(r.url) === "project").length,
	roadmap: result.filter((r) => scopeOf(r.url) === "roadmap").length,
	interview: result.filter((r) => scopeOf(r.url) === "interview").length,
	solution: result.filter((r) => scopeOf(r.url) === "solution").length,
};

$: filteredResult =
	activeScope === "all"
		? result
		: result.filter((item) => scopeOf(item.url) === activeScope);

const togglePanel = () => {
	const panel = document.getElementById("search-panel");
	if (!panel) return;
	const closed = panel.classList.toggle("float-panel-closed");
	if (!closed) {
		setTimeout(() => mobileInput?.focus(), 30);
	}
};

const closePanel = () => {
	const panel = document.getElementById("search-panel");
	panel?.classList.add("float-panel-closed");
};

const setPanelVisibility = (show: boolean, isDesktop: boolean): void => {
	const panel = document.getElementById("search-panel");
	if (!panel || !isDesktop) return;

	if (show) {
		panel.classList.remove("float-panel-closed");
	} else {
		panel.classList.add("float-panel-closed");
	}
};

const search = async (keyword: string, isDesktop: boolean): Promise<void> => {
	const trimmed = keyword.trim();
	if (!trimmed) {
		setPanelVisibility(false, isDesktop);
		result = [];
		return;
	}

	if (!initialized) {
		return;
	}

	const seq = ++searchSeq;
	isSearching = true;

	try {
		let searchResults: SearchResult[] = [];

		if (import.meta.env.PROD && pagefindLoaded && window.pagefind) {
			const response = await window.pagefind.search(trimmed);
			searchResults = await Promise.all(
				response.results.slice(0, 40).map((item) => item.data()),
			);
		} else if (import.meta.env.DEV) {
			searchResults = fakeResult;
		} else {
			searchResults = [];
			console.error("Pagefind is not available in production environment.");
		}

		if (seq !== searchSeq) return;
		result = searchResults;
		setPanelVisibility(true, isDesktop);
	} catch (error) {
		if (seq !== searchSeq) return;
		console.error("Search error:", error);
		result = [];
		setPanelVisibility(false, isDesktop);
	} finally {
		if (seq === searchSeq) {
			isSearching = false;
		}
	}
};

const scheduleSearch = (keyword: string, isDesktop: boolean) => {
	clearTimeout(debounceTimer);
	if (!keyword.trim()) {
		void search("", isDesktop);
		return;
	}
	debounceTimer = setTimeout(() => {
		void search(keyword, isDesktop);
	}, 120);
};

function handleGlobalKeydown(e: KeyboardEvent) {
	const target = e.target as HTMLElement | null;
	const inEditable =
		target &&
		(target.tagName === "INPUT" ||
			target.tagName === "TEXTAREA" ||
			target.isContentEditable);

	if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
		e.preventDefault();
		if (window.innerWidth >= 1024 && desktopInput) {
			desktopInput.focus();
			desktopInput.select();
			if (keywordDesktop.trim()) setPanelVisibility(true, true);
		} else {
			const panel = document.getElementById("search-panel");
			panel?.classList.remove("float-panel-closed");
			setTimeout(() => mobileInput?.focus(), 30);
		}
		return;
	}

	if (!inEditable && e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
		e.preventDefault();
		if (window.innerWidth >= 1024 && desktopInput) {
			desktopInput.focus();
		} else {
			togglePanel();
		}
		return;
	}

	if (e.key === "Escape") {
		closePanel();
		if (
			document.activeElement === desktopInput ||
			document.activeElement === mobileInput
		) {
			(document.activeElement as HTMLElement).blur();
		}
	}
}

onMount(() => {
	window.addEventListener("keydown", handleGlobalKeydown);

	const initializeSearch = () => {
		initialized = true;
		pagefindLoaded =
			typeof window !== "undefined" &&
			!!window.pagefind &&
			typeof window.pagefind.search === "function";
		if (keywordDesktop) void search(keywordDesktop, true);
		if (keywordMobile) void search(keywordMobile, false);
	};

	if (import.meta.env.DEV) {
		initializeSearch();
	} else {
		document.addEventListener("pagefindready", initializeSearch);
		document.addEventListener("pagefindloaderror", initializeSearch);
		setTimeout(() => {
			if (!initialized) {
				initializeSearch();
			}
		}, 2000);
	}
});

onDestroy(() => {
	clearTimeout(debounceTimer);
	if (typeof window !== "undefined") {
		window.removeEventListener("keydown", handleGlobalKeydown);
	}
});

$: if (initialized) {
	scheduleSearch(keywordDesktop, true);
}

$: if (initialized) {
	scheduleSearch(keywordMobile, false);
}
</script>

<!-- search bar for desktop view -->
<div id="search-bar" class="hidden lg:flex relative transition-all items-center h-11 mr-2 rounded-lg
      bg-black/[0.04] hover:bg-black/[0.06] focus-within:bg-black/[0.06]
      dark:bg-white/5 dark:hover:bg-white/10 dark:focus-within:bg-white/10
">
    <Icon icon="material-symbols:search" class="absolute text-[1.25rem] pointer-events-none ml-3 transition my-auto text-black/30 dark:text-white/30"></Icon>
    <input bind:this={desktopInput} placeholder="{i18n(I18nKey.search)}" bind:value={keywordDesktop} on:focus={() => { if (keywordDesktop.trim()) setPanelVisibility(true, true); }}
           class="transition-all pl-10 pr-14 text-sm bg-transparent outline-0
         h-full w-44 active:w-64 focus:w-64 text-black/70 dark:text-white/70"
    >
    <kbd class="pointer-events-none absolute right-2.5 px-1.5 py-0.5 text-[10px] font-mono rounded bg-black/[0.06] dark:bg-white/10 text-black/40 dark:text-white/40">Ctrl K</kbd>
</div>

<!-- toggle btn for phone/tablet view -->
<button on:click={togglePanel} aria-label="Search Panel" id="search-switch"
        class="btn-plain scale-animation lg:!hidden rounded-lg w-11 h-11 active:scale-90">
    <Icon icon="material-symbols:search" class="text-[1.25rem]"></Icon>
</button>

<!-- search panel -->
<div id="search-panel" class="float-panel float-panel-closed search-panel absolute md:w-[32rem]
top-20 left-4 md:left-[unset] right-4 shadow-2xl rounded-2xl p-2">

    <!-- search bar inside panel for phone/tablet -->
    <div id="search-bar-inside" class="flex relative lg:hidden transition-all items-center h-11 rounded-xl
      bg-black/[0.04] hover:bg-black/[0.06] focus-within:bg-black/[0.06]
      dark:bg-white/5 dark:hover:bg-white/10 dark:focus-within:bg-white/10
  ">
        <Icon icon="material-symbols:search" class="absolute text-[1.25rem] pointer-events-none ml-3 transition my-auto text-black/30 dark:text-white/30"></Icon>
        <input bind:this={mobileInput} placeholder="搜索文章、项目或面试题..." bind:value={keywordMobile}
               class="pl-10 absolute inset-0 text-sm bg-transparent outline-0
               focus:w-60 text-black/70 dark:text-white/70"
        >
    </div>

    <!-- scope filter pills -->
    {#if result.length > 0}
        <div class="flex flex-wrap items-center gap-1.5 px-2 py-2 border-b border-black/5 dark:border-white/10">
            {#each SCOPES as scope}
                <button
                    type="button"
                    on:click={() => { activeScope = scope.id; }}
                    class="px-2 py-0.5 rounded-full text-xs font-medium transition cursor-pointer {activeScope === scope.id
                        ? 'bg-[var(--primary)] text-white dark:text-black/70'
                        : 'bg-black/[0.04] dark:bg-white/[0.06] text-75 hover:text-[var(--primary)]'}"
                >
                    {scope.label}
                    <span class="opacity-70 ml-0.5">{scopeCounts[scope.id]}</span>
                </button>
            {/each}
        </div>
    {/if}

    <!-- search results -->
    {#if isSearching && result.length === 0}
        <div class="px-3 py-4 text-sm text-50 text-center">搜索中...</div>
    {:else if filteredResult.length === 0 && (keywordDesktop.trim() || keywordMobile.trim())}
        <div class="px-3 py-4 text-sm text-50 text-center">
            {result.length > 0 ? "当前分类下暂无匹配结果，试试切换「全部」" : "未找到匹配内容，试试更短的关键词"}
        </div>
    {:else}
        {#each filteredResult as item}
            <a href={item.url}
               on:click={closePanel}
               class="transition first-of-type:mt-2 lg:first-of-type:mt-1 group block
           rounded-xl text-base px-3 py-2 hover:bg-[var(--btn-plain-bg-hover)] active:bg-[var(--btn-plain-bg-active)]">
                <div class="transition text-90 flex items-center gap-1.5 font-bold group-hover:text-[var(--primary)]">
                    <span class="shrink-0 text-[11px] font-medium px-1.5 py-0.5 rounded bg-[var(--btn-regular-bg)] text-[var(--btn-content)]">{scopeBadge(item.url)}</span>
                    <span class="truncate">{item.meta.title}</span>
                    <Icon icon="fa6-solid:chevron-right" class="shrink-0 transition text-[0.75rem] translate-x-1 my-auto text-[var(--primary)]"></Icon>
                </div>
                <div class="transition text-sm text-50 mt-0.5">
                    {@html item.excerpt}
                </div>
            </a>
        {/each}
    {/if}
</div>

<style>
  input:focus {
    outline: 0;
  }
  .search-panel {
    max-height: calc(100vh - 100px);
    overflow-y: auto;
  }
</style>
