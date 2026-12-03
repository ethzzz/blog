export type PracticeExercise = {
	id: string;
	title: string;
	difficulty: "简单" | "中等" | "困难";
	task: string;
	example: string;
	checks: readonly string[];
	hint: string;
	reviewPost: string;
};

export type PracticeTopic = {
	id: string;
	title: string;
	exercises: readonly PracticeExercise[];
};

export type PracticeTrack = {
	id: string;
	name: string;
	description: string;
	topics: readonly PracticeTopic[];
};

export type PracticeGroup = {
	name: string;
	tracks: readonly PracticeTrack[];
};
