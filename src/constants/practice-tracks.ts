import { algoTopics } from "./practice/algo";
import { javaTopics } from "./practice/java";
import { jsTopics } from "./practice/js";
import { nodeTopics } from "./practice/node";
import type { PracticeGroup, PracticeTrack } from "./practice/types";
import { typescriptTopics } from "./practice/typescript";

export const PRACTICE_GROUPS: readonly PracticeGroup[] = [
	{
		name: "前端",
		tracks: [
			{
				id: "js",
				name: "JavaScript",
				description: "从数据转换与异步协作，练到搜索、表单和看板。",
				topics: jsTopics,
			},
			{
				id: "typescript",
				name: "TypeScript",
				description: "从类型基础到运行时校验，交付类型安全的 SDK 和表单。",
				topics: typescriptTopics,
			},
		],
	},
	{
		name: "后端",
		tracks: [
			{
				id: "java",
				name: "Java",
				description:
					"从集合、对象与线程，练到 Spring Boot、事务和工单系统交付。",
				topics: javaTopics,
			},
			{
				id: "node",
				name: "Node.js",
				description: "从 CLI、异步与文件流，练到 HTTP 服务、队列和部署验收。",
				topics: nodeTopics,
			},
		],
	},
	{
		name: "算法",
		tracks: [
			{
				id: "algo",
				name: "算法与数据结构",
				description: "按数组、哈希、链表、树、图、回溯与动态规划逐步练习。",
				topics: algoTopics,
			},
		],
	},
];

export const PRACTICE_TRACKS: readonly PracticeTrack[] =
	PRACTICE_GROUPS.flatMap(({ tracks }) => tracks);

export function countPracticeExercises(track: PracticeTrack): number {
	return track.topics.reduce(
		(count, topic) => count + topic.exercises.length,
		0,
	);
}
