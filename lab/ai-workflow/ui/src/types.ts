import type { Node, Edge } from "@xyflow/react";
import {
  Braces,
  CircleStop,
  GitBranch,
  Globe,
  Play,
  Repeat2,
  Sparkles,
} from "lucide-react";

export const palette = {
  start: {
    title: "开始",
    hint: "接收运行输入",
    icon: Play,
    color: "#178464",
    text: "",
  },
  ai: {
    title: "AI 模型",
    hint: "用提示词处理文本",
    icon: Sparkles,
    color: "#7355db",
    text: "仅回复紧急或常规。故障及中断为紧急，其他为常规。\n反馈内容：{{prev}}",
  },
  http: {
    title: "HTTP 请求",
    hint: "查询已配置的服务",
    icon: Globe,
    color: "#2674cd",
    text: "{{prev}}",
  },
  condition: {
    title: "条件分支",
    hint: "按文本匹配分流",
    icon: GitBranch,
    color: "#c37a1e",
    text: "紧急",
  },
  map: {
    title: "逐行循环",
    hint: "批量应用文本模板",
    icon: Repeat2,
    color: "#147e94",
    text: "· {{item}}",
  },
  text: {
    title: "文本处理",
    hint: "组合变量和固定内容",
    icon: Braces,
    color: "#5367b9",
    text: "{{prev}}",
  },
  end: {
    title: "结束",
    hint: "返回处理结果",
    icon: CircleStop,
    color: "#c95778",
    text: "{{prev}}",
  },
};
export type Kind = keyof typeof palette;
export type Block = {
  id: string;
  label: string;
  kind: Kind;
  text: string;
  x: number;
  y: number;
};
export type Graph = {
  name: string;
  nodes: Block[];
  edges: { source: string; target: string; port: string }[];
};
export type FlowNode = Node<
  { label: string; kind: Kind; text: string; state?: string },
  "block"
>;
export type Step = {
  id: string;
  label: string;
  state: string;
  input: string;
  output: string;
  ms: number;
  attempts: number;
};
export type Run = {
  id: string;
  version: number;
  input: string;
  state: string;
  steps: Step[];
  created: string;
};
export type Version = { id: number; name: string; created: string };
export type Health = { live: boolean; private: boolean; customLookup: boolean };
export const statuses: Record<string, string> = {
  running: "运行中",
  ok: "已完成",
  skipped: "已跳过",
  failed: "失败",
  success: "运行成功",
  interrupted: "已中断",
};

export function block(
  id: string,
  kind: Kind,
  x: number,
  y: number,
  label: string,
  text = palette[kind].text,
): Block {
  return { id, kind, x, y, label, text };
}
const link = (source: string, target: string, port = "out") => ({
  source,
  target,
  port,
});
export const examples: { graph: Graph; input: string }[] = [
  {
    graph: {
      name: "客服工单智能分流",
      nodes: [
        block("start", "start", 184, 0, "接收客户反馈"),
        block("priority", "ai", 184, 142, "判断工单优先级"),
        block("route", "condition", 184, 284, "是否为紧急工单"),
        block(
          "urgent",
          "end",
          0,
          462,
          "转交值班工程师",
          "紧急工单 · 15 分钟内响应\n{{input}}",
        ),
        block(
          "normal",
          "end",
          368,
          462,
          "进入常规队列",
          "常规工单 · 1 个工作日内响应\n{{input}}",
        ),
      ],
      edges: [
        link("start", "priority"),
        link("priority", "route"),
        link("route", "urgent", "yes"),
        link("route", "normal", "no"),
      ],
    },
    input: "客户反馈：支付页面一直报错，所有用户都无法提交订单。",
  },
  {
    graph: {
      name: "并行生成服务摘要",
      nodes: [
        block("start", "start", 184, 0, "接收服务请求"),
        block("policy", "http", 0, 170, "查询响应时限"),
        block("lines", "map", 368, 170, "整理反馈清单"),
        block(
          "summary",
          "text",
          184,
          340,
          "合并并行结果",
          "服务约定：{{policy}}\n客户反馈：\n{{lines}}",
        ),
        block("result", "end", 184, 490, "返回摘要"),
      ],
      edges: [
        link("start", "policy"),
        link("start", "lines"),
        link("policy", "summary"),
        link("lines", "summary"),
        link("summary", "result"),
      ],
    },
    input: "紧急：导出订单失败\n财务人员需要今天的汇总单",
  },
  {
    graph: {
      name: "未命名工作流",
      nodes: [block("start", "start", 184, 0, "开始")],
      edges: [],
    },
    input: "",
  },
];
export function toNodes(graph: Graph): FlowNode[] {
  return graph.nodes.map(({ id, x, y, ...data }) => ({
    id,
    position: { x, y },
    type: "block",
    data,
  }));
}
export function toEdges(graph: Graph): Edge[] {
  return graph.edges.map(({ source, target, port }) => ({
    id: [source, port, target].join("-"),
    source,
    target,
    sourceHandle: port,
  }));
}
export function serialize(
  name: string,
  nodes: FlowNode[],
  edges: Edge[],
): Graph {
  return {
    name,
    nodes: nodes.map(({ id, position, data }) => ({
      id,
      ...position,
      label: data.label,
      kind: data.kind,
      text: data.text,
    })),
    edges: edges.map(({ source, target, sourceHandle }) => ({
      source,
      target,
      port: sourceHandle || "out",
    })),
  };
}
