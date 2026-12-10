/**
 * Mapbox GL JS / MapLibre GL + Deck.gl（MapboxOverlay）地理大屏图层配置生成器。
 *
 * 用法（安装 mapbox-gl 或 maplibre-gl，以及 @deck.gl/layers、@deck.gl/mapbox 后）：
 *   import { MapboxOverlay } from '@deck.gl/mapbox';
 *   import { ArcLayer, ColumnLayer } from '@deck.gl/layers';
 *   const specs = buildDeckLayerSpecs(SAMPLE_NODES, SAMPLE_ARCS);
 *   const overlay = new MapboxOverlay({
 *     interleaved: true,
 *     layers: [new ArcLayer(specs.arcLayer), new ColumnLayer(specs.columnLayer)],
 *   });
 *   map.addControl(overlay);
 */

export const SAMPLE_NODES = [
  { id: 'bj', name: '北京核心', lat: 39.9, lon: 116.4, qps: 1420 },
  { id: 'sh', name: '上海边缘', lat: 31.2, lon: 121.5, qps: 1180 },
  { id: 'sz', name: '深圳网关', lat: 22.5, lon: 114.1, qps: 980 },
  { id: 'fra', name: '法兰克福', lat: 50.1, lon: 8.68, qps: 470 },
  { id: 'sjc', name: '硅谷算力', lat: 37.3, lon: -121.9, qps: 810 },
];

export const SAMPLE_ARCS = [
  { id: 'bj-sh', fromId: 'bj', toId: 'sh', qps: 1180 },
  { id: 'bj-fra', fromId: 'bj', toId: 'fra', qps: 640 },
  { id: 'sh-sjc', fromId: 'sh', toId: 'sjc', qps: 920 },
  { id: 'bj-sz', fromId: 'bj', toId: 'sz', qps: 980 },
];

/** 将节点与连线转为 Deck.gl ArcLayer / ColumnLayer 标准 props */
export function buildDeckLayerSpecs(nodes = SAMPLE_NODES, arcs = SAMPLE_ARCS) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const resolvedArcs = arcs
    .map((a) => {
      const from = byId.get(a.fromId);
      const to = byId.get(a.toId);
      if (!from || !to) return null;
      return { id: a.id, from, to, qps: a.qps ?? 0 };
    })
    .filter(Boolean);

  return {
    arcLayer: {
      id: 'global-flight-arcs',
      data: resolvedArcs,
      getSourcePosition: (d) => [d.from.lon, d.from.lat],
      getTargetPosition: (d) => [d.to.lon, d.to.lat],
      getSourceColor: [56, 189, 248, 220],
      getTargetColor: [167, 139, 250, 220],
      getWidth: (d) => Math.max(2, Math.min(6, d.qps / 300)),
      greatCircle: true,
      pickable: true,
    },
    columnLayer: {
      id: 'edge-node-columns',
      data: nodes,
      diskResolution: 12,
      radius: 45000,
      extruded: true,
      elevationScale: 80,
      getPosition: (d) => [d.lon, d.lat],
      getElevation: (d) => d.qps,
      getFillColor: (d) => (d.qps > 1000 ? [56, 189, 248, 220] : [52, 211, 153, 210]),
      pickable: true,
    },
  };
}
