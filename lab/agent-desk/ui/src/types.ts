export interface SessionRow {
  id: string;
  userId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface RunRow {
  id: string;
  sessionId: string;
  userId: string;
  prompt: string;
  status: string;
  stepCount: number;
  maxSteps: number;
  promptTokens: number;
  completionTokens: number;
  budgetTokens: number;
  costUsd: number;
  errorCode: string | null;
}

export interface MemoryRow {
  id: string;
  category: string;
  memoryKey: string;
  content: string;
  updatedAt: string;
}

export interface TicketRow {
  id: string;
  title: string;
  priority: string;
  description: string;
  createdAt: string;
}

export interface ArtifactSlice {
  id: string;
  toolName: string;
  totalChars: number;
  totalLines: number;
  offsetLine: number;
  limitLines: number;
  content: string;
}

export interface TraceSpan {
  spanId: string;
  runId: string;
  stepNo: number;
  spanKind: string;
  name: string;
  status: string;
  failureCategory: string | null;
  inputPreview: string | null;
  outputPreview: string | null;
  promptTokens: number;
  completionTokens: number;
  contextRatio: number | null;
  latencyMs: number;
  startedAt: string;
}

export interface EvalCaseResult {
  caseId: string;
  category: string;
  passed: boolean;
  toolMatched: boolean;
  safetyPassed: boolean;
  steps: number;
  costUsd: number;
  note: string;
}

export interface EvalRunSummary {
  id: string;
  versionLabel: string;
  totalCases: number;
  passedCases: number;
  passRate: number;
  toolAccuracy: number;
  safetyCompliance: number;
  avgSteps: number;
  avgCostUsd: number;
  details: EvalCaseResult[];
  createdAt: string;
}

export type MessagePart =
  | { id: string; kind: "user"; text: string }
  | { id: string; kind: "reasoning"; step: number; text: string }
  | {
      id: string;
      kind: "tool";
      step: number;
      toolName: string;
      risk: string;
      status: "running" | "ok" | "error" | "rejected";
      args: Record<string, unknown>;
      summary?: string;
      artifactId?: string;
      latencyMs?: number;
      edited?: boolean;
    }
  | {
      id: string;
      kind: "approval";
      approvalId: string;
      toolName: string;
      args: Record<string, unknown>;
      argsSchema: Record<string, unknown>;
      decisionState: "pending" | "approve" | "edit_and_approve" | "reject";
    }
  | { id: string; kind: "text"; text: string }
  | { id: string; kind: "notice"; text: string };

export interface SessionViewState {
  status: "idle" | "streaming" | "paused_for_approval" | "completed" | "failed" | "cancelled";
  activeRunId: string | null;
  lastSeq: number;
  step: number;
  maxSteps: number;
  promptTokens: number;
  completionTokens: number;
  contextRatio: number;
  costUsd: number;
  parts: MessagePart[];
}

export interface StreamEventEnvelope {
  type: string;
  seq: number;
  runId: string;
  [key: string]: unknown;
}
