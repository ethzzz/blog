import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { createModelSlot } from "./model-slot.js";
import { pickPart } from "./picking.js";
import "./style.css";

const chapters = [
  ["画出第一帧", "缩窄窗口，确认立方体保持比例。"],
  ["坐标变换和相机", "拖动视角，再点「复位视角」。"],
  ["材质、灯光和阴影", "用「开关灯光」对照同一物体的画面。"],
  ["模型与动画", "确认盖板在动。模拟失败后点击「重新加载模型」。"],
  ["射线拾取", "点击盖板或按 Tab 和 Enter，核对下方选中项。"],
  ["测量绘制次数", "切换普通网格和实例化，比较 Calls 与三角面数量。"],
  ["交付查看器", "走完加载、选择、暂停、复位和失败后的重试。"],
];
const parts = new Map([["base", "基板"], ["cover", "检修盖板"]]);
const stage = document.querySelector("#stage");
const task = document.querySelector("#task");
const status = document.querySelector("#status");
const viewport = document.querySelector("#viewport");
const canvas = document.querySelector("#canvas");
const actions = document.querySelector("#actions");
const partList = document.querySelector("#parts");
const selection = document.querySelector("#selection");
const metrics = document.querySelector("#metrics");
const modelUrl = import.meta.env.BASE_URL + "models/inspection-panel.gltf";

function frameObject(root, camera, controls) {
  const bounds = new THREE.Box3().setFromObject(root);
  if (bounds.isEmpty()) return;
  const { center, radius } = bounds.getBoundingSphere(new THREE.Sphere());
  const vertical = THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2;
  const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
  const distance = (1.25 * Math.max(radius, 0.01)) / Math.sin(Math.min(vertical, horizontal));
  const direction = new THREE.Vector3(0.8, 0.55, 3).normalize();
  camera.position.copy(center).addScaledVector(direction, distance);
  camera.near = Math.max(0.01, distance - 3 * radius);
  camera.far = distance + 20 * Math.max(radius, 1);
  camera.updateProjectionMatrix();
  controls.target.copy(center);
  controls.update();
  controls.saveState();
}

function createMarkers(instanced) {
  const geometry = new THREE.BoxGeometry(0.12, 0.18, 0.12);
  const material = new THREE.MeshBasicMaterial({ color: "#0e7490" });
  const group = new THREE.Group();
  const mesh = instanced ? new THREE.InstancedMesh(geometry, material, 300) : null;
  const transform = new THREE.Matrix4();
  for (let i = 0; i < 300; i++) {
    const x = ((i % 20) - 9.5) * 0.25;
    const z = (Math.floor(i / 20) - 7) * 0.25;
    if (mesh) mesh.setMatrixAt(i, transform.makeTranslation(x, 0, z));
    else {
      const marker = new THREE.Mesh(geometry, material);
      marker.position.set(x, 0, z);
      group.add(marker);
    }
  }
  if (mesh) {
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  return {
    root: group,
    dispose() {
      group.removeFromParent();
      mesh?.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}

function addButton(parent, label, handle, signal) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", handle, { signal });
  parent.append(button);
  return button;
}

function mount(level, signal) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#e5edf7");
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 60);
  camera.position.set(2, 1.4, 4);
  camera.lookAt(0, 0, 0);
  const controls = level >= 2 ? new OrbitControls(camera, canvas) : null;
  const hasModel = level >= 4 && level !== 6;
  const disposables = [];
  let frame = 0;
  let lost = false;
  let animated = level === 1 || level === 4 || level === 5 || level === 7;
  let previousTime;
  let model;
  let modelSize = 1;
  let markers;
  let instanceMode = false;
  let highlight;
  let cube;
  let slot;

  function requestFrame() {
    if (!frame && !lost && !signal.aborted) frame = requestAnimationFrame(render);
  }

  function render(time) {
    frame = 0;
    const delta = previousTime === undefined ? 0 : Math.min((time - previousTime) / 1000, 0.05);
    previousTime = animated ? time : undefined;
    if (level === 1) cube.rotation.y += delta * 0.7;
    if (animated) slot?.update(delta);
    highlight?.update();
    renderer.render(scene, camera);
    if (level === 6) {
      const { calls, triangles } = renderer.info.render;
      metrics.textContent = `Calls ${calls} · 三角面 ${triangles}`;
    }
    if (animated) requestFrame();
  }

  const resize = () => {
    const { clientWidth: width, clientHeight: height } = viewport;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    requestFrame();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(viewport);
  resize();
  controls?.addEventListener("change", requestFrame);
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    lost = true;
    cancelAnimationFrame(frame);
    frame = 0;
    status.textContent = "三维上下文已暂停。部件说明仍可查看，恢复后可继续操作。";
  }, { signal });
  canvas.addEventListener("webglcontextrestored", () => {
    lost = false;
    previousTime = undefined;
    status.textContent = "三维上下文已恢复";
    requestFrame();
  }, { signal });

  if (level <= 3) {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = level < 3
      ? new THREE.MeshBasicMaterial({ color: "#2874a6" })
      : new THREE.MeshStandardMaterial({ color: "#2874a6", roughness: 0.45 });
    cube = new THREE.Mesh(geometry, material);
    cube.castShadow = true;
    const assembly = new THREE.Group();
    assembly.add(cube);
    scene.add(assembly);
    disposables.push(geometry, material);
    if (level >= 2) {
      assembly.rotation.y = Math.PI / 8;
      cube.position.x = 0.35;
      frameObject(assembly, camera, controls);
    }
  }
  if (level >= 3) {
    const fill = new THREE.HemisphereLight(0xebf3ff, 0x354e60, 1.4);
    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(3, 4, 5);
    renderer.shadowMap.enabled = true;
    key.castShadow = true;
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(8, 8),
      new THREE.MeshStandardMaterial({ color: "#ced9e3" }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.75;
    floor.receiveShadow = true;
    scene.add(fill, key, floor);
    disposables.push(key.shadow, floor.geometry, floor.material);
    if (level === 3) addButton(actions, "开关灯光", () => {
      fill.visible = key.visible = !fill.visible;
      requestFrame();
    }, signal);
  }

  function selectPart(id) {
    highlight?.removeFromParent();
    highlight?.dispose();
    highlight = undefined;
    if (id && model) {
      let selected;
      model.traverse((node) => {
        if (node.userData.partId === id) selected = node;
      });
      if (selected) {
        highlight = new THREE.BoxHelper(selected, 0x145ea8);
        scene.add(highlight);
      }
    }
    selection.textContent = id ? `已选中 ${parts.get(id)}` : "未选中部件";
    for (const button of partList.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.partId === id));
    }
    requestFrame();
  }

  if (controls) addButton(actions, "复位视角", () => controls.reset(), signal);
  if (hasModel) {
    slot = createModelSlot(scene, {
      onModel(root) {
        model = root;
        model.scale.setScalar(modelSize);
        frameObject(model, camera, controls);
        if (level >= 5) selectPart(null);
        requestFrame();
      },
      onStatus(message) { status.textContent = message; },
    });
    addButton(actions, "切换模型尺寸", () => {
      modelSize = modelSize === 1 ? 1.4 : 1;
      void slot.load(modelUrl);
    }, signal);
    addButton(actions, "模拟加载失败", () => {
      void slot.load(import.meta.env.BASE_URL + "models/unavailable.gltf");
    }, signal);
    addButton(actions, "重新加载模型", () => { void slot.load(modelUrl); }, signal);
    void slot.load(modelUrl);
  } else {
    status.textContent = "三维预览已就绪";
  }
  if (hasModel && level >= 5) {
    for (const [id, label] of parts) {
      const button = addButton(partList, label, () => selectPart(id), signal);
      button.dataset.partId = id;
      button.setAttribute("aria-pressed", "false");
    }
    selectPart(null);
    let start;
    canvas.addEventListener("pointerdown", (event) => {
      if (event.isPrimary && event.button === 0) start = [event.pointerId, event.clientX, event.clientY];
    }, { signal });
    canvas.addEventListener("pointercancel", () => { start = undefined; }, { signal });
    canvas.addEventListener("pointerup", (event) => {
      const point = start;
      start = undefined;
      if (point?.[0] === event.pointerId && Math.hypot(event.clientX - point[1], event.clientY - point[2]) < 8) {
        selectPart(pickPart(event, canvas, camera, model));
      }
    }, { signal });
  }
  if (level === 6) {
    const show = () => {
      markers?.dispose();
      markers = createMarkers(instanceMode);
      scene.add(markers.root);
      frameObject(markers.root, camera, controls);
      requestFrame();
    };
    addButton(actions, "普通网格", () => { instanceMode = false; show(); }, signal);
    addButton(actions, "实例化", () => { instanceMode = true; show(); }, signal);
    show();
  }
  if (level === 7) {
    const button = addButton(actions, "暂停动画", () => {
      animated = !animated;
      previousTime = undefined;
      button.textContent = animated ? "暂停动画" : "播放动画";
      requestFrame();
    }, signal);
  }

  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    controls?.dispose();
    highlight?.dispose();
    markers?.dispose();
    slot?.dispose();
    for (const resource of disposables) resource.dispose();
    renderer.dispose();
  };
}

let lifecycle;
let dispose;
function openChapter() {
  lifecycle?.abort();
  dispose?.();
  dispose = undefined;
  lifecycle = new AbortController();
  const signal = lifecycle.signal;
  const level = Number(stage.value);
  const current = new URL(location.href);
  current.searchParams.set("stage", stage.value);
  history.replaceState(null, "", current);
  task.textContent = chapters[level - 1][1];
  for (const container of [actions, partList, selection, status, metrics]) container.replaceChildren();
  try {
    dispose = mount(level, signal);
  } catch (error) {
    console.error(error);
    status.textContent = "三维预览无法启动，请检查浏览器的 WebGL 2 支持。";
    if (level === 5 || level === 7) {
      for (const label of parts.values()) {
        addButton(partList, label, () => { selection.textContent = `已选中 ${label}`; }, signal);
      }
    }
  }
}

for (const [index, [label]] of chapters.entries()) {
  stage.add(new Option(`${String(index + 1).padStart(2, "0")} · ${label}`, String(index + 1)));
}
const requested = Number(new URLSearchParams(location.search).get("stage"));
stage.value = Number.isInteger(requested) && requested >= 1 && requested <= chapters.length ? String(requested) : "1";
stage.addEventListener("change", openChapter);
openChapter();
import.meta.hot?.dispose(() => {
  stage.removeEventListener("change", openChapter);
  lifecycle?.abort();
  dispose?.();
});
