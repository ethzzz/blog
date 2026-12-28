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
	/** 项目实践卡片的结构/方向标识，如「前后端双系列」「前端专项」。 */
	badge?: string;
};

export type RoadmapGroup = {
	name: string;
	modules: RoadmapModule[];
};

export const ROADMAP_GROUPS: RoadmapGroup[] = [
	{
		name: "前端核心",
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
		],
	},
	{
		name: "进阶方向",
		modules: [
			{
				title: "Node.js 全栈开发",
				abbr: "Node",
				desc: "前端向后端延伸的最短路径：NestJS / 数据库 / 部署",
				url: "/node-roadmap/",
				category: "Node全栈学习路线",
				chips: ["NestJS", "MySQL", "Redis"],
			},
			{
				title: "AI 应用开发",
				abbr: "AI",
				desc: "按阶段做完团队知识库助手，覆盖流式对话、RAG、Agent、多模态、评测与部署",
				url: "/ai-app-roadmap/",
				category: "AI应用开发学习路线",
				chips: ["LLM", "SSE 流式", "RAG"],
			},
			{
				title: "AI Agent 前端实战",
				abbr: "Agent",
				desc: "手搓 SSE 流式链路、多会话状态机、工具调用过程可视化与编排画布性能治理",
				url: "/agent-frontend-roadmap/",
				category: "AI Agent前端学习路线",
				chips: ["SSE 流式", "状态机", "编排画布"],
			},
			{
				title: "算法与手写题",
				abbr: "Algo",
				desc: "面试前 30 天也能刷完的算法套路与手写题全家桶",
				url: "/algo-roadmap/",
				category: "算法与手写题",
				chips: ["LeetCode", "手写题", "面试"],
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
		name: "后端与运维",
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
				title: "RuoYi 实战",
				abbr: "RuoYi",
				desc: "跑通经典后台管理系统：权限、字典、定时任务、代码生成",
				url: "/ruoyi-roadmap/",
				category: "RuoYi学习路线",
				chips: ["Spring Boot", "权限", "MyBatis"],
			},
			{
				title: "Higress 网关",
				abbr: "Higress",
				desc: "云原生网关：路由、流量治理与 WASM 插件开发",
				url: "/higress-roadmap/",
				category: "Higress学习路线",
				chips: ["网关", "WASM", "可观测"],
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
				title: "Python 全栈",
				abbr: "Py",
				desc: "100 天从新手到大师：后端 / 爬虫 / 数据科学全赛道",
				url: "/python-roadmap/",
				category: "Python学习路线",
				chips: ["Django", "爬虫", "机器学习"],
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
				title: "Rust 系统编程实战",
				abbr: "Rust",
				desc: "所有权、生命周期、trait、Tokio 异步、axum 服务与 unsafe 边界",
				url: "/rust-roadmap/",
				category: "Rust学习路线",
				chips: ["所有权", "Tokio", "axum"],
			},
			{
				title: "SQL 与数据库实战",
				abbr: "SQL",
				desc: "从执行顺序、JOIN、窗口函数到索引执行计划、事务并发与慢查询治理",
				url: "/sql-roadmap/",
				category: "SQL学习路线",
				chips: ["窗口函数", "索引优化", "事务并发"],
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

export const PROJECT_GROUP: RoadmapGroup = {
	name: "项目实践",
	modules: [
		{
			title: "AI 电商智能客服平台",
			abbr: "Care",
			desc: "在消费者端查询物流、申请退款，在客服工作台接管对话，在管理后台审核售后。配套 24 笔模拟订单、Spring AI 只读工具、pgvector 知识库和 RabbitMQ 退款任务。",
			url: "/ai-support/",
			category: "AI电商智能客服实战",
			slugPrefix: "ai-support-",
			chips: ["React 19", "Spring AI", "pgvector", "RabbitMQ", "Docker"],
			badge: "三端联动",
		},
		{
			title: "AgentStudio 多 Agent 协同系统",
			abbr: "Multi",
			desc: "Spring Boot 3 + React 19 多 Agent 深度研究与协同交付平台：后端覆盖任务规划闸门、子 Agent 上下文隔离、版本化共享黑板、Critic 反思熔断与分角色评测，前端覆盖多泳道并发流、单节点接管与证据溯源 Diff。",
			url: "/agent-studio/",
			category: "MultiAgent协同实战",
			slugPrefix: "agent-studio-",
			chips: ["Spring Boot", "React 19", "Multi-Agent", "黑板模式", "Critic"],
			badge: "前后端双系列",
		},
		{
			title: "AgentDesk 自主 Agent 工作台",
			abbr: "Desk",
			desc: "Spring Boot 3 + React 19 生产级自主 Agent 全栈旗舰：后端覆盖 Runtime/SSE、Checkpoint 审批续跑、上下文压缩、MCP Client/沙箱与 Eval 迭代，前端覆盖多会话状态机、Message Parts、参数审批与 Trace 控制台。",
			url: "/agent-desk/",
			category: "AgentDesk全栈实战",
			slugPrefix: "agent-desk-",
			chips: ["Spring Boot", "React 19", "MCP", "HITL", "Eval"],
			badge: "前后端双系列",
		},
		{
			title: "AI 智能数据分析平台",
			abbr: "BI",
			desc: "基于 37,950 笔模拟电商订单搭建智能问数平台，覆盖受控 Text2SQL、多轮追问、城市降幅拆解与可视化看板。",
			url: "/ai-bi/",
			category: "AI智能数据分析实战",
			slugPrefix: "ai-bi-",
			chips: ["Spring AI", "pgvector", "ECharts"],
			badge: "前后端双系列",
		},
		{
			title: "AI 工作流自动化平台",
			abbr: "流",
			desc: "React Flow + Spring Boot 混合编排平台：覆盖 DAG 并行/分支调度、版本回看、失败续跑，以及嵌套 Agent 节点与人工审批挂起续跑。",
			url: "/ai-workflow/",
			category: "AI工作流实战",
			slugPrefix: "ai-workflow-",
			chips: ["React Flow", "Spring Boot", "混合编排"],
			badge: "前后端双系列",
		},
		{
			title: "模型网关实战",
			abbr: "GW",
			desc: "Node 24 + React 19 企业级 AI 模型网关：覆盖双协议代理、智能调度、成本审计、A/B 回归评测，以及面向 Agent 的 Run 追踪与死循环熔断。",
			url: "/model-gateway/",
			category: "模型网关实战",
			slugPrefix: "model-gateway-",
			chips: ["Node 24", "React 19", "SQLite", "Agent治理"],
			badge: "前后端双系列",
		},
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
			title: "AI 应用工作坊",
			abbr: "AI",
			desc: "前后端双系列做完团队知识库助手：后端覆盖流式、RAG、Agent/MCP 与部署，前端覆盖 SSE 解码与业务交互。",
			url: "/ai-app-workshop/",
			category: "AI应用开发学习路线",
			slugPrefix: "ai-app-workshop-",
			chips: ["MySQL", "RAG", "MCP"],
			badge: "前后端双系列",
		},
		{
			title: "AI 运营物料投放",
			abbr: "运营",
			desc: "前后端双系列做 App 首页 Banner 投放后台：后端覆盖规则引擎、投放位锁与 AI 评测，前端覆盖双角色表单与六人预演。",
			url: "/ai-ops-workshop/",
			category: "AI运营投放实战",
			chips: ["MySQL", "运营后台", "结构化输出"],
			badge: "前后端双系列",
		},
		{
			title: "AI 日志排障实战",
			abbr: "日志",
			desc: "React + Spring Boot 日志排障工作台：先落地受控两轮固定管线与证据防幻觉，再迭代演进到多工具自主调查 Agent 并量化对比收益。",
			url: "/ai-log-workshop/",
			category: "AI日志排障实战",
			slugPrefix: "ai-log-workshop-",
			chips: ["React", "Java", "Agent演进"],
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
};

export const CONTENT_MODULES = [
	...ROADMAP_GROUPS.flatMap((group) => group.modules),
	...PROJECT_GROUP.modules,
];
