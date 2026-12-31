# 仓库接线与技术排雷手册（astro-blog-fuwari）

新建或重构学习路线时，必须严格对齐博客仓库的底层数据结构、排序规则与内容门禁。

---

## 一、四处仓库接线点

### 1. 模块唯一注册表：`src/constants/roadmap-modules.ts`
导航栏下拉菜单（`src/config.ts`）、路线总览页（`src/pages/roadmaps.astro`）与文章侧栏系列导航（`src/utils/series-utils.ts`）**全部从这里取数**。

在 `ROADMAP_GROUPS` 对应分组的 `modules` 数组中追加一条：
```ts
{
	title: "<路线展示标题>",          // 如 "React Native 从入门到精通"
	abbr: "<2-5字紧凑缩写>",          // 如 "RN" / "Java" / "Go"
	desc: "<一句话卖点：X篇Y章+附录，涵盖核心主线与产出>",
	url: "/<slug>-roadmap/",         // 必须与 src/pages/<slug>-roadmap.astro 一致
	category: "<唯一分类名>",         // 必须与所有文章 frontmatter.category 逐字一致！
	chips: ["关键词1", "关键词2", "关键词3", "关键词4"],
}
```

### 2. 系列排序引擎红线：`src/utils/series-utils.ts`
`seriesOrderOf(slug)` 用正则 `/(?:^|-)(\d+)(?=-|$)/g` 提取 **slug 中最后一段独立纯数字**作为章节序号！

> **务必严守以下三条 slug 命名红线**：
> 1. 常规章节命名固定为 `<prefix>-roadmap-01-<topic>.mdx` ~ `<prefix>-roadmap-NN-<topic>.mdx`（两位数补零），总览固定 `<prefix>-roadmap-00-overview.mdx`。
> 2. **章节主题 `<topic>` 中绝对禁止出现独立数字段**！例如 `-60fps-` 安全（带字母），但 `-2026-`、`-1000-` 会被当成章号导致系列排序完全错乱！
> 3. 附录 slug 必须包含 **`-appendix-`**（如 `<prefix>-roadmap-appendix-quick-reference.mdx`），`series-utils.ts` 会自动赋予 `trackRank = 9` 固定排末尾并渲染「附」徽标。

### 3. 独立合集入口页：`src/pages/<slug>-roadmap.astro`
推荐参照 [java-roadmap.astro](file:///e:/code/astro-blog-fuwari/src/pages/java-roadmap.astro) 与 [react-native-roadmap.astro](file:///e:/code/astro-blog-fuwari/src/pages/react-native-roadmap.astro) 编写，关键要点：
- 用 `getCollection("posts", ({ data }) => data.category === "<分类名>" && (import.meta.env.PROD ? data.draft !== true : true))` 取文；
- 顶部快捷跳转（按基础选起点）必须经 `publishedSlugs.has(item.slug)` 过滤，**绝不渲染指向未写章节的死链**；
- 分篇渲染 `groups`：已发布的篇渲染带章号徽标的卡片列表；分批连载期间尚未发布的篇可渲染柔和虚线边框的“即将更新”筹备列表，待文章创建后自动无缝转为可点击卡片；
- 站内路由链接统一使用 `@utils/url-utils` 的 `getPostUrlBySlug(...)` 和 `url(...)`，禁止硬编码 `/blog/...` 避免 base path 漂移。

### 4. 首页快速导览条：`src/pages/[...page].astro`
新增路线后，核对 `quickTracks` 中 `"NN 条学习路线"` 的数字是否与 `ROADMAP_GROUPS` 实际模块总数一致，顺手同步更新。

---

## 二、`scripts/check-content.js` 四大阻断门禁与避坑

提交前**必须**运行 `node scripts/check-content.js` 直到 **0 error**。该脚本会阻断以下 4 类高危错误：

1. **Frontmatter 语法错误**
   - 必填字段：`title`、`published`、`category`、`draft`（必须是布尔字面量 `true` 或 `false`）；
   - 单行引号必须成对闭合；
   - `tags: [...]` 中若某标签以 YAML 保留符号（`@` `` ` `` `*` `!` `&` `%` `{` `[` `?` `,` `|` `>`）开头或含 `: `，必须用双引号包住。
2. **MDX 围栏外裸标签与裸花括号（最高频踩坑！）**
   - 任何普通正文、列表、表格单元格、引用块中出现的 JSX/HTML 尖括号（如 `<View>`、`<Text>`、`<div>`、`T<K>`）或花括号（如 `{ id }`、`{a, b}`）**必须包在反引号行内代码或代码块围栏里**！
   - **特别注意 KaTeX 公式坑**：`check-content.js` 逐行扫描时**不跳过 `$$...$$` 数学公式块**——凡在 `$$...$$` 里写 `\text{...}`、`\frac{a}{b}` 等带 `{` 的 LaTeX，虽能通过 Astro 编译但会被 `check-content.js` 报「围栏外裸花括号」！在技术教材中，算式优先直接写成纯文本或 ````text```` 代码块（如 `4032 × 3024 × 4 字节 ≈ 48.7 MB`），既清爽又 100% 过门禁。
   - 代码块围栏（```` ``` ````）必须严格闭合。
3. **站内死链检测**
   - 凡正文中出现 `/blog/posts/<slug>/`、`/blog/solutions/<slug>/` 或 `/blog/<route>/`，对应文件/页面必须**已经存在**。
   - 若引用带锚点的站内链接（如 `/blog/posts/<slug>/#章节锚点`），同样保证目标文章已存在。
4. **分类归属与前缀一致性**
   - 任意成体系 `category`（>= 3 篇）必须在 `roadmap-modules.ts` 注册（或在白名单中拥有独立入口）；
   - 避免同一 `<prefix>-` 文件名前缀下混挂多个不同 `category`。

---

## 三、本地校验与线上发布排雷清单

- **本地 `astro check` 权限报错（Windows 沙箱）**：
  直接跑 `npx astro check` 可能因创建遥测目录报 `EPERM`。务必加前缀 `$env:ASTRO_TELEMETRY_DISABLED='1'; npx --no-install astro check`。
- **额外 MDX 编译快检**：
  `astro check` 主要检查 `.astro` / `.ts` 与内容集合 schema，不一定完整执行每篇 `.mdx` 的 JSX 正文编译。可加跑一段 `@mdx-js/mdx` 编译脚本对新增/改动 `.mdx` 做秒级全量校验：
  ```powershell
  Set-Location e:\code\astro-blog-fuwari; node -e "const fs=require('fs'),path=require('path'); async function main(){ const mdx=await import('@mdx-js/mdx'); const dir='src/content/posts'; const files=fs.readdirSync(dir).filter(f=>f.startsWith('<prefix>-roadmap-')&&f.endsWith('.mdx')).sort(); for(const f of files){ const raw=fs.readFileSync(path.join(dir,f),'utf8'); await mdx.compile(raw.replace(/^---[\s\S]*?---\r?\n/,'')); console.log('OK:',f); } } main().catch(e=>{console.error(e);process.exit(1);});"
  ```
- **线上部署耗时长**：
  `ops/deploy-ssr.sh` 使用 `astro build --force`（清内容缓存防漏篇）+ 漏篇硬门禁 + Pagefind 全量索引，550+ 篇文章大约耗时 **5–6 分钟**。通过 `ssh myapp "bash /root/blog-src/ops/deploy-ssr.sh"` 执行时把 `NotificationTimeoutSeconds` 设为 `420` 左右避免提前告警。
- **线上发布后的收尾双检（不可省略）**：
  1. 用 `curl -s -o /dev/null -w '%{http_code} %{url_effective}\n'` 验证合集页及全部新文章在 `https://haolo.cloud/blog/...` 返回 `200`（PowerShell 双引号内传远程变量用反引号 `` `$u ``，严禁 `\$u`）；
  2. 执行 `ssh myapp "cd /root/ai-lab && .venv/bin/python -m app.study.ingest"` 增量刷入伴学 Agent 知识库，核对 `added/updated` 篇数准确且 `errors=0`。
