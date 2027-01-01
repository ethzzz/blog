---
name: blog-roadmap-authoring
description: >-
  本博客（astro-blog-fuwari）统一的学习路线教材编写、历史路线重构优化与发布验收规程。
  在用户要求新建「从入门到精通」学习路线、扩展某条学习路线章节、重新打磨/调整历史学习路线顺序与内容、
  或为学习路线做门禁校验、构建部署与伴学知识库同步时激活使用。
---

# 博客学习路线编写与重构规程

本技能沉淀 `astro-blog-fuwari` 博客打造「**从入门到精通**」教材级学习路线（标杆案例：`Java从入门到精通`、`React Native 从入门到精通`）的统一方法论、仓库接线规范、质量门禁与上线闭环，确保后续任意 Agent 拓展新路线或优化历史路线都保持一致的高水准。

---

## 一、五条不可违背的教材铁律

1. **严格认知顺排，零前置倒挂**
   - 必须按「**先跑通最小闭环 → 懂底层机制 → 工程架构与数据流 → 底层原理/性能精通 → 测试发布与脱手交付**」编排，严禁前置使用后面章节才讲的概念。
   - 环境安装严格**按阶段分批**（第 1 批 5 分钟出结果），绝不在第一天堆砌 30GB 工具链劝退初学者。
2. **每章必配「具体、可感、可跑」的功能例子（核心记忆抓手）**
   - 拒绝纯 API 说明书或 5 分钟就忘的 `foo/bar` 玩具代码。
   - 全路线设计一个**贯穿式实战项目**（例如 Java 的「任务板 → 工单系统」、RN 的「拾刻 PocketLog」），每一章都交付其中一块真实可运行、贴近日常体验的功能模块——既支持单章复制体验，全书走完又自然拼成完整项目。
3. **固定「教材学习卡 + 心智对照 + 反例踩坑实验 + 验收与改造题」体例**
   - 每章开头配统一学习卡（先修要求、预计学时、本章目标、功能例子与过关标准）；
   - 有前序技术栈关联时提供**心智对照表**（如 Web vs RN、前端 vs Java），主动纠正惯性思维；
   - 每章至少设计 **1–3 个「反例踩坑实验」**（故意写错/触发红屏或掉帧再修复），把排错直觉焊进肌肉记忆；
   - 每章结尾配「常见坑速查 + 可打勾验收清单 + 2–3 道合书巩固改造题」。
4. **成体系路线必须三件套收官**
   - **毕业项目总装验收**（完整目录树 + 协同数据流 + ~20 条端到端验收清单）；
   - **脱手独立实战挑战**（不给参考代码！只给需求规格、里程碑与 ~12 条硬验收指标，检验独立交付能力）；
   - **全书速查与排雷附录**（横向对照、常用命令、高频排雷 TOP 20+ 与面试题索引）。
5. **硬门禁先过关再发布，绝不留死链与过时 API**
   - **显式版本基线 + `@latest` 废弃 API 核查**：凡涉及 `create-*@latest` 或主流高频演进框架（React Native / Expo / Next.js / Spring Boot / LangGraph 等），动笔前必须核对当前官方最新稳定版的脚手架模板、核心配置字段与第三方生态 Breaking Changes，严禁写出会被读者编辑器标红/划线的 `@deprecated` 导入或已移除的配置键；并在 `00-overview.mdx` 中显式列出 **「全书实测版本基线表」**（核心库版本 + 相对旧教程的避坑差异）。
   - 所有新增/修改文章必须通过站内 `npm run check:content` + `@mdx-js/mdx` 编译 + `astro check`；
   - 分批连载时，尚未创建的章节在 `00-overview` 与合集页中一律标为「筹备中 / 即将更新」，**严禁提前写入尚未存在的 `/blog/posts/<slug>/` 链接**。

---

## 二、标准工作流（按任务二选一）

### 流程 A：新建一条「从入门到精通」学习路线（6 步闭环）

1. **前置调研与蓝图对齐**
   - 先读 `src/constants/roadmap-modules.ts` 确认归属分组（AI 与 Agent / 前端与交互核心 / 后端服务开发 / 数据网关与云原生 / 系统底层与算法基础），避免与现有路线重叠。
   - **联网核对最新生态基线**：开工前检索当前最新稳定版脚手架（如 `create-*@latest` 默认目录结构与必填模板参数）及路线内核心第三方库的主版本变更，列出禁用清单（已废弃 API、已移除配置项），严禁凭旧记忆照抄过时写法。
   - 输出完整蓝图草案：**分篇与总章数、现代技术基线（附版本基线表）、贯穿实战项目、每章配套功能例子**，并向用户确认 3 项关键偏好：① 技术栈/版本基线；② 写作节奏（先落入口页 + 00 + 第一篇审阅，还是全量连续写完）；③ 是否同步建外部可下载源码仓（默认文章内提供完整模块化代码）。
2. **仓库接线与合集入口页**
   - 按 [仓库接线与排雷手册](./references/repo-wiring-and-pitfalls.md) 完成 3 处注册：`src/constants/roadmap-modules.ts`、`src/pages/<slug>-roadmap.astro`（分篇分组 + 动态 `publishedSlugs` 快捷起点防死链）、更新 `src/pages/[...page].astro` 首页路线总数。
3. **撰写 `00-overview.mdx` 与第一篇样板章**
   - 严格套用 [教材体例与功能例子模板](./references/chapter-template-and-pedagogy.md)。
   - 先交付样板批次并过本地三道校验，让用户体感行文深度、代码粒度与引导风格（若用户已要求全量连写，则按篇分批连续推进）。
4. **按篇补齐其余章节、毕业挑战与附录**
   - 每完成一篇立即回填 `00-overview.mdx` 对应链接与状态、补齐上一篇末尾的下一章衔接链接。
   - 保持每篇文件充实严谨、不偷工减料、不因篇幅多而虎头蛇尾。
5. **本地三道硬门禁校验（全部 0 error 方可提交）**
   - 门禁 ① 站内内容门禁：`node scripts/check-content.js`
   - 门禁 ② 新/改 MDX 编译与内链核查（`@mdx-js/mdx` 逐篇编译）
   - 门禁 ③ Astro 类型与集合检查：`ASTRO_TELEMETRY_DISABLED=1 npx --no-install astro check`
6. **提交部署、公网验收与刷新伴学知识库**
   - `git add` → `git commit` → `git push origin main`
   - 服务器全量构建部署：`ssh myapp "bash /root/blog-src/ops/deploy-ssr.sh"`（含 `astro build --force` + 漏篇硬门禁 + Pagefind + sitemap）
   - 抽检/全检合集页与新增文章的公网 `https://haolo.cloud/blog/...` 返回 **HTTP 200**
   - 增量刷新线上伴学 Agent 知识库：`ssh myapp "cd /root/ai-lab && .venv/bin/python -m app.study.ingest"`，确认 `errors=0`。

### 流程 B：优化或重构历史学习路线（5 步闭环）

遇到用户要求“重新打磨 / 调顺顺序 / 按教材标准重构某条旧路线”时，先阅读 [历史学习路线重构专项规程](./references/refactor-existing-roadmap.md)，再严格按以下步骤执行：
1. 全章盘点体检（列出每篇字数、顺序倒挂点、缺具体功能例子、过时生态与内链状态）；
2. 与用户确认保留原 URL（推荐）还是结构重编、是否扩展高阶精通篇；
3. 按「合集页 + 00 总览 → 逐篇注入教材学习卡/贯穿例子/反例实验 → 补齐毕业挑战与附录」分批打磨；
4. 全仓排查内链引用确保 0 死链，跑齐本地三道硬门禁；
5. 提交、部署、公网 200 校验并刷新伴学知识库。

---

## 三、校验与发布速查命令（Windows PowerShell 5.1 适配）

```powershell
# 1. 站内官方内容门禁（检查 frontmatter、裸标签/裸花括号、死链、分类归属）
Set-Location e:\code\astro-blog-fuwari; node scripts/check-content.js

# 2. Astro 集合与页面类型检查（必须禁遥测防 Windows 沙箱目录权限异常）
Set-Location e:\code\astro-blog-fuwari; $env:ASTRO_TELEMETRY_DISABLED='1'; npx --no-install astro check

# 3. 线上构建部署与伴学知识库刷新（需网络权限，外双内单引号，勿用 $() 子壳）
ssh myapp "bash /root/blog-src/ops/deploy-ssr.sh"
ssh myapp "cd /root/ai-lab && .venv/bin/python -m app.study.ingest"
```

---

## 四、按需深入参考（Progressive Disclosure）

执行具体环节时按需读取对应参考文档：

- **00 总览模板、正文章节 6 段结构、功能例子/反例实验写法、毕业挑战与附录规范**：
  阅读 [references/chapter-template-and-pedagogy.md](./references/chapter-template-and-pedagogy.md)
- **路线注册表、`series-utils.ts` slug 编号红线、合集页模板与 `check-content.js` 避坑**：
  阅读 [references/repo-wiring-and-pitfalls.md](./references/repo-wiring-and-pitfalls.md)
- **存量历史学习路线体检诊断、URL 兼容红线与增量重构 SOP**：
  阅读 [references/refactor-existing-roadmap.md](./references/refactor-existing-roadmap.md)
