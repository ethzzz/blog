# dataviz-3d-workshop —— 3D 数据大屏与数字孪生实战配套代码

对应博客系列：**3D 数据大屏与数字孪生实战**（`/blog/dataviz-3d-workshop/`），线上完整大屏演示见 `https://haolo.cloud/tools/dataviz`。

## 目录结构

| 文件 | 对应章节 | 作用 |
| --- | --- | --- |
| `geo-math.mjs` | 第 02、03、05 章 | 经纬度转球面坐标、贝塞尔飞线拱高、射线点击防拖拽判定、帧间隔安全裁剪 |
| `deckgl-mapbox-layers.mjs` | 第 02 章 | Mapbox GL / MapLibre GL + Deck.gl（`ArcLayer` / `ColumnLayer`）图层配置生成 |
| `geo-math.test.mjs` | 第 02、05 章 | 零外部依赖的 Node 原生自动化回归测试 |

## 运行测试

```bash
node --test lab/dataviz-3d-workshop/geo-math.test.mjs
```
