/**
 * 3D 地理飞线与数字孪生大屏核心纯函数（零外部依赖，便于 Node 单测与浏览器共用）。
 */

/** 经纬度转 Three.js 右手坐标系球面坐标（Y 轴朝北极） */
export function latLonToVec3(lat, lon, radius = 1.95) {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (lon + 180) * (Math.PI / 180);
  return {
    x: -radius * Math.sin(phi) * Math.cos(theta),
    y: radius * Math.cos(phi),
    z: radius * Math.sin(phi) * Math.sin(theta),
  };
}

/** 计算两点间 3D 二次贝塞尔飞线的抬升中点（避免跨洲飞线穿入地球内部） */
export function arcMidpoint(a, b, radius = 1.95) {
  const mx = (a.x + b.x) * 0.5;
  const my = (a.y + b.y) * 0.5;
  const mz = (a.z + b.z) * 0.5;
  const len = Math.hypot(mx, my, mz) || 1;
  const dist = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const lift = radius + 0.35 + dist * 0.24;
  return {
    x: (mx / len) * lift,
    y: (my / len) * lift,
    z: (mz / len) * lift,
  };
}

/** 区分 OrbitControls 拖拽与 Raycaster 点击拾取（默认阈值 6px） */
export function isClickNotDrag(downX, downY, upX, upY, thresholdPx = 6) {
  return Math.hypot(upX - downX, upY - downY) <= thresholdPx;
}

/** 裁剪每帧 delta 时间，防止后台切回标签页时动画飞帧 */
export function clampFrameDelta(deltaSec, maxSec = 0.05) {
  if (!Number.isFinite(deltaSec) || deltaSec < 0) return 0;
  return Math.min(maxSec, deltaSec);
}

/** 裁剪设备像素比，防止 4K / Retina 高分屏过采样拉满 GPU */
export function clampPixelRatio(dpr, maxDpr = 2) {
  if (!Number.isFinite(dpr) || dpr <= 0) return 1;
  return Math.min(maxDpr, dpr);
}
