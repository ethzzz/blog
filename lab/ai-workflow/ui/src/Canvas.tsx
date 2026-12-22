import { useEffect, useRef } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  type NodeProps,
  type Edge,
  type ReactFlowProps,
} from "@xyflow/react";
import { Check, GripVertical, Plus } from "lucide-react";
import { type FlowNode, type Kind, palette } from "./types";

export function Glyph({ kind }: { kind: Kind }) {
  const { icon: Icon, color } = palette[kind];
  return (
    <span className="glyph" style={{ color, background: color + "13" }}>
      <Icon size={18} strokeWidth={2.1} />
    </span>
  );
}

function Card({ data }: NodeProps<FlowNode>) {
  const branch = data.kind === "condition";
  return (
    <div className={"card " + (data.state || "")}>
      {data.kind !== "start" && (
        <Handle type="target" position={Position.Top} />
      )}
      <div className="cardTop">
        <Glyph kind={data.kind} />
        <div>
          <small>{palette[data.kind].title}</small>
          <strong>{data.label || "未命名节点"}</strong>
        </div>
        {data.state === "ok" && <Check size={16} color="#16805a" />}
      </div>
      {branch && (
        <div className="ports">
          <span>包含「{data.text}」</span>
          <span>否则</span>
        </div>
      )}
      {branch ? (
        <>
          <Handle
            type="source"
            id="yes"
            position={Position.Bottom}
            style={{ left: "25%" }}
          />
          <Handle
            type="source"
            id="no"
            position={Position.Bottom}
            style={{ left: "75%" }}
          />
        </>
      ) : (
        data.kind !== "end" && (
          <Handle type="source" id="out" position={Position.Bottom} />
        )
      )}
    </div>
  );
}
const nodeTypes = { block: Card };
type Props = ReactFlowProps<FlowNode, Edge> & {
  epoch: number;
  insert: (kind: Kind, x: number, y: number) => void;
  onTemplate: (index: number) => void;
};
export function Editor({ epoch, insert, onTemplate, ...flow }: Props) {
  const instance = useRef<ReactFlowInstance<FlowNode, Edge> | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      instance.current?.fitView({
        padding: 0.18,
        maxZoom: 1.15,
        duration: 220,
      }),
    );
    return () => cancelAnimationFrame(frame);
  }, [epoch]);
  function add(kind: Kind, clientX?: number, clientY?: number) {
    if (!instance.current || !surface.current || !(kind in palette)) return;
    const box = surface.current.getBoundingClientRect();
    const point = instance.current.screenToFlowPosition({
      x: clientX ?? box.left + box.width * 0.74,
      y: clientY ?? box.top + box.height * 0.44,
    });
    let y = point.y - 35;
    const x = point.x - 115;
    if (clientX === undefined) {
      while (
        flow.nodes?.some(
          (n) =>
            Math.abs(n.position.x - x) < 235 && Math.abs(n.position.y - y) < 96,
        )
      )
        y += 110;
    }
    insert(kind, x, y);
  }
  return (
    <>
      <aside className="library">
        <h2>节点库</h2>
        <p className="tip">拖入画布或点击添加</p>
        <div className="palette">
          {(Object.keys(palette) as Kind[]).map((kind) => (
            <button
              key={kind}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData("application/flowdesk", kind);
                event.dataTransfer.effectAllowed = "copy";
              }}
              onClick={() => add(kind)}
            >
              <Glyph kind={kind} />
              <span>{palette[kind].title}</span>
              <GripVertical size={15} className="grip" />
            </button>
          ))}
        </div>
        <div className="templates">
          <h2>流程模板</h2>
          <button onClick={() => onTemplate(0)}>客服工单智能分流</button>
          <button onClick={() => onTemplate(1)}>并行生成服务摘要</button>
          <button onClick={() => onTemplate(2)}>
            <Plus size={15} />
            新建空白流程
          </button>
        </div>
      </aside>
      <div
        ref={surface}
        className="surface"
        onDragOver={(event) => {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDrop={(event) => {
          event.preventDefault();
          const kind = event.dataTransfer.getData(
            "application/flowdesk",
          ) as Kind;
          if (Object.hasOwn(palette, kind))
            add(kind, event.clientX, event.clientY);
        }}
      >
        <ReactFlow
          {...flow}
          nodeTypes={nodeTypes}
          onInit={(api) => {
            instance.current = api;
          }}
          fitView
          fitViewOptions={{ padding: 0.18, maxZoom: 1.15 }}
          minZoom={0.2}
          maxZoom={1.7}
          deleteKeyCode={["Backspace", "Delete"]}
          defaultEdgeOptions={{ style: { stroke: "#9991bd", strokeWidth: 2 } }}
        >
          <Background
            color="#c6cada"
            variant={BackgroundVariant.Dots}
            gap={19}
            size={1.1}
          />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </>
  );
}
