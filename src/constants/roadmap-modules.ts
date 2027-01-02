/** 学习路线和项目系列共用的模块注册表，导航与合集页从这里取数据。 */

export type RoadmapModule = {
	title: string;
	abbr: string;
	desc: string;
	url: string;
	category: string;
	chips: string[];
	/** 同一分类中的子系列，用文章 slug 前缀限定范围。 */
	slugPrefix?: string;
	/** 项目实践卡片的结构/方向标识，如「前后端双系列」「三端联动」。 */
	badge?: string;
};

export type RoadmapGroup = {
	name: string;
	desc?: string;
	modules: RoadmapModule[];
};

export const ROADMAP_GROUPS: RoadmapGroup[] = [
	{
		name: "AI 与 Agent 开发",
		desc: "严格按「① 入门应用 → ② 前端交互专项 → ③ 全栈架构精通」由浅入深推进，覆盖 LLM API、流式交互、RAG、LangGraph、多 Agent、沙箱、评测安全与 C/B 端落地。",
		modules: [
			{
				title: "AI 应用开发",
				abbr: "AI",
				desc: "入门第一站：从零做完团队知识库助手，系统掌握 LLM API、Prompt、SSE 流式、基础 RAG、Agent 工具循环、MCP 与部署",
				url: "/ai-app-roadmap/",
				category: "AI应用开发学习路线",
				chips: ["LLM API", "Prompt", "基础 RAG", "MCP"],
				badge: "① 入门基础",
			},
			{
				title: "AI Agent 前端实战",
				abbr: "前端",
				desc: "端侧交互进阶（5 阶段 13 章 + 附录）：手搓 SSE 流式链路、Message Parts、多会话状态机、工具审批卡片、编排画布、AG-UI / MCP Apps 总装与排雷速查手册",
				url: "/agent-frontend-roadmap/",
				category: "AI Agent前端学习路线",
				chips: ["SSE 流式", "状态机", "工具卡片", "AG-UI/MCP Apps"],
				badge: "② 交互进阶",
			},
			{
				title: "Agent 全栈开发路线",
				abbr: "全栈",
				desc: "架构与业务精通（5 篇 15 章 + 附录）：LLM 底层原理、Context/Loop、生产 RAG/GraphRAG、LangGraph、MCP/A2A、多 Agent、沙箱、评测安全、C/B 端落地与毕业独立挑战",
				url: "/agent-fullstack-roadmap/",
				category: "Agent全栈学习路线",
				chips: ["Context/Loop", "LangGraph", "Multi-Agent", "毕业挑战"],
				badge: "③ 全栈精通",
			},
		],
	},
	{
		name: "前端与交互核心",
		desc: "夯实 TypeScript/JS 语言机制、React/Vue/Next.js/React Native 跨端框架生态、前端工程化、浏览器性能与 3D 图形交互。",
		modules: [
			{
				title: "TypeScript 从零基础到精通",
				abbr: "TS",
				desc: "从类型注解到类型体操，系统掌握 TypeScript",
				url: "/typescript-roadmap/",
				category: "TypeScript学习路线",
				chips: ["泛型", "类型体操", "tsconfig"],
			},
			{
				title: "JavaScript 核心机制",
				abbr: "JS",
				desc: "作用域、闭包、原型链、事件循环一本讲透",
				url: "/js-roadmap/",
				category: "JavaScript学习路线",
				chips: ["闭包", "原型链", "事件循环"],
			},
			{
				title: "React 实战路线",
				abbr: "Re",
				desc: "从 JSX 组件到 Hooks、状态管理与性能优化",
				url: "/react-roadmap/",
				category: "React学习路线",
				chips: ["Hooks", "状态管理", "性能"],
			},
			{
				title: "Vue 3 从组合式到工程化",
				abbr: "Vue",
				desc: "响应式机制、Composable 契约、Pinia 与动态权限路由，逐章对照 React",
				url: "/vue-roadmap/",
				category: "Vue学习路线",
				chips: ["组合式 API", "Pinia", "Element Plus"],
			},
			{
				title: "Next.js 全栈实战",
				abbr: "Next",
				desc: "从 App Router、RSC 到认证、数据库与生产部署，把 React 能力延伸到服务端",
				url: "/nextjs-roadmap/",
				category: "Next.js学习路线",
				chips: ["App Router", "RSC", "Server Actions"],
			},
			{
				title: "React Native 从入门到精通",
				abbr: "RN",
				desc: "5 篇 16 章 + 附录：以 Expo + 新架构为主线，每章配具体移动端功能例子，从布局/列表/导航/离线同步走到原生模块、性能调优与双端上架",
				url: "/react-native-roadmap/",
				category: "React Native学习路线",
				chips: ["Expo", "RN 新架构", "Reanimated", "原生模块"],
			},
			{
				title: "前端工程化",
				abbr: "工",
				desc: "构建原理、规范 lint、CI/CD、微前端与 Monorepo",
				url: "/engineering-roadmap/",
				category: "前端工程化学习路线",
				chips: ["Vite", "CI/CD", "Monorepo"],
			},
			{
				title: "浏览器与性能",
				abbr: "浏",
				desc: "渲染管线、缓存策略、安全与首屏优化实战",
				url: "/browser-roadmap/",
				category: "浏览器与性能学习路线",
				chips: ["渲染", "缓存", "首屏"],
			},
			{
				title: "Three.js 交互式 3D 学习路线",
				abbr: "3D",
				desc: "从场景与相机入门，逐步做出可选中部件、播放动画并稳定切换模型的 3D 查看器。",
				url: "/threejs-roadmap/",
				category: "Three.js学习路线",
				chips: ["WebGL", "glTF", "交互与性能"],
			},
		],
	},
	{
		name: "后端服务开发",
		desc: "覆盖 Java、Go、Python、Node.js 四大主流服务端技术栈与企业级后台实战。",
		modules: [
			{
				title: "Java从入门到精通",
				abbr: "Java",
				desc: "7 篇 30 章 + 附录：从 JDK 21 语法、Spring Boot 工程交付到 JUC/虚拟线程、Netty、MQ、分布式事务与全栈可观测",
				url: "/java-roadmap/",
				category: "Java学习路线",
				chips: ["Java 21", "Spring Boot", "JUC/JVM", "Netty/分布式"],
			},
			{
				title: "Go 从零到独立开发服务",
				abbr: "Go",
				desc: "强引导实战教程：值语义、并发、net/http、鉴权缓存、pprof、毕业项目与独立挑战",
				url: "/golang-roadmap/",
				category: "Go学习路线",
				chips: ["goroutine", "net/http", "标准库", "部署"],
			},
			{
				title: "Python 从入门到精通",
				abbr: "Py",
				desc: "5 篇 19 章 + 附录：以 Python 3.12+ / uv / ruff 为现代基线，贯通自动化工具、Django/FastAPI 双栈 Web、数据科学与 AI 工程底座、CPython 底层调优及脱手交付挑战",
				url: "/python-roadmap/",
				category: "Python学习路线",
				chips: ["Python 3.12+", "uv/FastAPI", "数据/AI底座", "CPython精通"],
			},
			{
				title: "Node.js 全栈开发",
				abbr: "Node",
				desc: "前端向后端延伸的最短路径：NestJS / 数据库 / Redis / BFF 与部署",
				url: "/node-roadmap/",
				category: "Node全栈学习路线",
				chips: ["NestJS", "MySQL", "Redis"],
			},
			{
				title: "RuoYi 实战",
				abbr: "RuoYi",
				desc: "跑通经典企业级后台管理系统：权限、字典、定时任务、代码生成",
				url: "/ruoyi-roadmap/",
				category: "RuoYi学习路线",
				chips: ["Spring Boot", "权限", "MyBatis"],
			},
		],
	},
	{
		name: "数据、网关与云原生",
		desc: "支撑生产级全栈与 Agent 系统上线的数据存储调优、流量网关与容器化部署。",
		modules: [
			{
				title: "SQL 与数据库实战",
				abbr: "SQL",
				desc: "从执行顺序、JOIN、窗口函数到索引执行计划、事务并发与慢查询治理",
				url: "/sql-roadmap/",
				category: "SQL学习路线",
				chips: ["窗口函数", "索引优化", "事务并发"],
			},
			{
				title: "Docker 与容器化部署",
				abbr: "Docker",
				desc: "从镜像、容器、网络到 Compose 与生产部署：把项目装进容器",
				url: "/docker-roadmap/",
				category: "Docker学习路线",
				chips: ["镜像", "Compose", "部署"],
			},
			{
				title: "Higress 网关",
				abbr: "Higress",
				desc: "云原生与 AI 网关：路由、流量治理、限流熔断与 WASM 插件开发",
				url: "/higress-roadmap/",
				category: "Higress学习路线",
				chips: ["AI 网关", "WASM", "可观测"],
			},
		],
	},
	{
		name: "系统底层与算法基础",
		desc: "打牢算法数据结构面试功底，拓展 Rust / C++ / Lua 系统编程与底层内存视野。",
		modules: [
			{
				title: "算法与手写题",
				abbr: "Algo",
				desc: "面试前 30 天也能刷完的算法套路与手写题全家桶",
				url: "/algo-roadmap/",
				category: "算法与手写题",
				chips: ["LeetCode", "手写题", "面试"],
			},
			{
				title: "Rust 系统编程实战",
				abbr: "Rust",
				desc: "所有权、生命周期、trait、Tokio 异步、axum 服务与 unsafe 边界",
				url: "/rust-roadmap/",
				category: "Rust学习路线",
				chips: ["所有权", "Tokio", "axum"],
			},
			{
				title: "C / C++ 系统与内存实战",
				abbr: "C++",
				desc: "指针、内存布局、RAII、编译链接、未定义行为与并发内存模型",
				url: "/c-roadmap/",
				category: "C/C++学习路线",
				chips: ["指针内存", "RAII", "编译链接"],
			},
			{
				title: "Lua 脚本与嵌入式实战",
				abbr: "Lua",
				desc: "table、metatable、协程状态机、GC 弱表、LuaJIT 与宿主沙箱热更新",
				url: "/lua-roadmap/",
				category: "Lua学习路线",
				chips: ["table", "metatable", "协程"],
			},
		],
	},
];

export const PROJECT_GROUPS: RoadmapGroup[] = [
	{
		name: "Agent 平台与基础设施",
		desc: "严格按 L0 → L4 由浅入深演进：先搭稳模型出口底座，再做单应用知识库、混合编排工作流，最后攻克自主单 Agent 旗舰与多 Agent 协同平台。",
		modules: [
			{
				title: "模型网关实战",
				abbr: "GW",
				desc: "Node 24 + React 19 企业级 AI 模型网关：覆盖双协议代理、智能调度、成本审计、A/B 回归评测，以及面向 Agent 的 Run 追踪与死循环熔断。",
				url: "/model-gateway/",
				category: "模型网关实战",
				slugPrefix: "model-gateway-",
				chips: ["Node 24", "React 19", "SQLite", "Agent治理"],
				badge: "L0 模型底座",
			},
			{
				title: "AI 应用工作坊",
				abbr: "AI",
				desc: "前后端双系列做完团队知识库助手：后端覆盖流式、RAG、Agent/MCP 与部署，前端覆盖 SSE 解码与业务交互。",
				url: "/ai-app-workshop/",
				category: "AI应用开发学习路线",
				slugPrefix: "ai-app-workshop-",
				chips: ["MySQL", "RAG", "MCP"],
				badge: "L1 知识库",
			},
			{
				title: "AI 工作流自动化平台",
				abbr: "流",
				desc: "React Flow + Spring Boot 混合编排平台：覆盖 DAG 并行/分支调度、版本回看、失败续跑，以及嵌套 Agent 节点与人工审批挂起续跑。",
				url: "/ai-workflow/",
				category: "AI工作流实战",
				slugPrefix: "ai-workflow-",
				chips: ["React Flow", "Spring Boot", "混合编排"],
				badge: "L2 混合编排",
			},
			{
				title: "AgentDesk 自主 Agent 工作台",
				abbr: "Desk",
				desc: "Spring Boot 3 + React 19 生产级自主 Agent 全栈旗舰：覆盖 Runtime/SSE、Checkpoint 审批续跑、上下文压缩、MCP Client/沙箱、Trace 控制台与 Eval 迭代。",
				url: "/agent-desk/",
				category: "AgentDesk全栈实战",
				slugPrefix: "agent-desk-",
				chips: ["Spring Boot", "React 19", "MCP", "HITL", "Eval"],
				badge: "L3 自主旗舰",
			},
			{
				title: "AgentStudio 多 Agent 协同系统",
				abbr: "Multi",
				desc: "Spring Boot 3 + React 19 多 Agent 深度研究与协同交付平台：覆盖任务规划闸门、子 Agent 上下文隔离、版本化共享黑板、Critic 反思熔断与多泳道并发流。",
				url: "/agent-studio/",
				category: "MultiAgent协同实战",
				slugPrefix: "agent-studio-",
				chips: ["Spring Boot", "React 19", "Multi-Agent", "黑板模式", "Critic"],
				badge: "L4 多 Agent",
			},
		],
	},
	{
		name: "C 端与 B 端 AI 业务实战",
		desc: "由轻到重对标企业招聘加分场景：先跟做真实上线的 C 端伴学 Agent，再练结构化投放与运维排障，最后攻坚 B 端智能问数 BI 与 C 端三端联动智能客服。",
		modules: [
			{
				title: "Haolo Space AI 伴学导师实战",
				abbr: "伴学",
				desc: "Python FastAPI + LangGraph + React/Vite 真实线上伴学 Agent（M0–M6 已全线完结，13 篇双系列）：覆盖 580+ 篇博客 RAG 评测、LangGraph HITL 写闪卡、KV Cache 与长期记忆、学习中心联动抽屉及红蓝安全与成本看板。",
				url: "/study-copilot/",
				category: "伴学Agent实战",
				slugPrefix: "study-copilot-",
				chips: ["FastAPI", "LangGraph", "HITL", "长期记忆"],
				badge: "C 端伴学实战",
			},
			{
				title: "AI 运营物料投放",
				abbr: "运营",
				desc: "前后端双系列做 App 首页 Banner 投放后台：后端覆盖规则引擎、投放位锁与 AI 评测，前端覆盖双角色表单与六人预演。",
				url: "/ai-ops-workshop/",
				category: "AI运营投放实战",
				chips: ["MySQL", "运营投放", "结构化输出"],
				badge: "C 端增长投放",
			},
			{
				title: "AI 日志排障实战",
				abbr: "日志",
				desc: "React + Spring Boot 运维排障工作台：先落地受控两轮固定管线与证据防幻觉，再迭代演进到多工具自主调查 Agent 并量化对比收益。",
				url: "/ai-log-workshop/",
				category: "AI日志排障实战",
				slugPrefix: "ai-log-workshop-",
				chips: ["React", "Java", "Agent演进"],
				badge: "B 端运维排障",
			},
			{
				title: "AI 智能数据分析平台",
				abbr: "BI",
				desc: "基于 37,950 笔模拟电商订单搭建 B 端智能问数平台，覆盖受控 Text2SQL、多轮追问、城市降幅拆解与可视化看板。",
				url: "/ai-bi/",
				category: "AI智能数据分析实战",
				slugPrefix: "ai-bi-",
				chips: ["Spring AI", "pgvector", "ECharts"],
				badge: "B 端智能问数",
			},
			{
				title: "AI 电商智能客服平台",
				abbr: "Care",
				desc: "C 端消费者查询物流/申请退款、客服工作台无缝接管、管理后台审核售后。配套 24 笔模拟订单、Spring AI 只读工具、pgvector 知识库和 RabbitMQ 退款任务。",
				url: "/ai-support/",
				category: "AI电商智能客服实战",
				slugPrefix: "ai-support-",
				chips: ["React 19", "Spring AI", "pgvector", "RabbitMQ"],
				badge: "C 端三端联动",
			},
		],
	},
	{
		name: "通用全栈与专项实战",
		desc: "夯实前后端双轨开发、三仓协同运维、WebGL 3D 大屏可视化与系统化周交付能力。",
		modules: [
			{
				title: "社区全栈实战",
				abbr: "社",
				desc: "用 Express、NestJS 和 Next.js 做围炉社区，按共享总览 + 后端/前端双系列推进帖子、审核、搜索与迭代。",
				url: "/community-fullstack-roadmap/",
				category: "社区全栈实战",
				chips: ["Next.js", "NestJS", "Express"],
				badge: "前后端双系列",
			},
			{
				title: "NoteLab 实战",
				abbr: "NL",
				desc: "从本地搭建到上线，记录知识库的三仓协同、AI 功能、发布和排障。",
				url: "/notelab/",
				category: "notelab",
				chips: ["Spring Boot", "三仓协同", "部署"],
				badge: "架构/运维实录",
			},
			{
				title: "3D 数据大屏与数字孪生实战",
				abbr: "大屏",
				desc: "用 Three.js、WebGL、Mapbox/Deck.gl 与 ECharts 做实时监控大屏，覆盖 3D 地理飞线、数字孪生沙盘与性能验收。",
				url: "/dataviz-3d-workshop/",
				category: "3D大屏可视化实战",
				slugPrefix: "dataviz-3d-workshop-",
				chips: ["Three.js", "Deck.gl", "ECharts"],
				badge: "前端专项",
			},
			{
				title: "全栈进阶 12 周",
				abbr: "12W",
				desc: "按周练习全栈开发，每周完成一项可验收的交付物。",
				url: "/fullstack-12w/",
				category: "全栈进阶12周",
				chips: ["Node.js", "NestJS", "周计划"],
				badge: "后端向周计划",
			},
		],
	},
];

export const PROJECT_GROUP: RoadmapGroup = {
	name: "项目实践",
	modules: PROJECT_GROUPS.flatMap((group) => group.modules),
};

export const CONTENT_MODULES = [
	...ROADMAP_GROUPS.flatMap((group) => group.modules),
	...PROJECT_GROUP.modules,
];
