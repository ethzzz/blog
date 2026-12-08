# Three.js 设备面板查看器

先在解压目录用 Node.js 24 运行 `npm ci` 和 `npm run dev`。打开终端显示的地址，选择与文章编号相同的章节。Windows PowerShell 可执行 `npm.cmd ci` 和 `npm.cmd run dev`。

| 章节 | 页面里的操作 | 先读的代码 |
| --- | --- | --- |
| 01 | 确认立方体转动，缩窄窗口 | `main.js` 的 resize 和 render |
| 02 | 拖动视角，再点复位 | `frameObject` 与场景分组 |
| 03 | 切换灯光，对照颜色和阴影 | `mount` 中的灯光与地板 |
| 04 | 切换模型，试一次加载失败再重试 | `model-slot.js` 的 load 和 clear |
| 05 | 点击画布或按键选中部件 | `picking.js` 与 `selectPart` |
| 06 | 切换普通网格和实例化，比较 Calls | `createMarkers` 与 render |
| 07 | 暂停动画、复位，构建后重跑 | 查看器的挂载、清理和异常回退 |

使用快照先看预期结果，再回到自己逐章书写的代码修改。章节链接和验收条件在 [Three.js 学习路线](https://haolo.cloud/blog/threejs-roadmap/)。

### 构建验收

运行 `npm run build`，再运行 `npm run preview`。打开预览地址并切到 07，检查模型切换、失败重试、键盘选择和暂停。静态产物在 `dist/`，模型是随工程保存的同源资源。
