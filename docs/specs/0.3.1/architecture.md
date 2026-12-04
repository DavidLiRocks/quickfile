# QuickFile 0.3.1 技术设计

## 1. 隐藏视图准备

`MarkdownAdapter` 挂载 DOM 仍按预算分批。可见文档用 `requestAnimationFrame`，
并保留 32 ms 定时回退；隐藏文档用 `MessageChannel` 让出任务，不依赖绘制，也
不受隐藏 WebKit 嵌套定时器节流拖延。完成或取消时清理帧、定时器、端口和 abort
监听器。取消后不能继续操作被替换的文档。

此调整解决 Quick Look“宿主等准备完成才显示、准备等显示后才有动画帧”的循环
等待。普通滚动和图表后台暂停策略不因此取消。锁屏可能限制原生绘制/回执，原生
窗口验证应先检查会话已解锁，不能用锁屏白窗推导产品缺陷。

## 2. 数学解析与信任边界

新增 `renderers/markdown/math.ts` 插件，在 worker 中保留原 TeX、用 KaTeX
生成 HTML/MathML，并仅向 Markdown HTML 写入不带 URL 的不透明占位符。
adapter 分别净化作者 HTML 和 parser 拥有的数学输出，作者 HTML 不获得数学样式
与 MathML 权限。生成输出再次经过 DOMPurify，禁止活动标签与资源属性。

公式有独立长度、展开、输出和节点预算；每次调用使用隔离的宏环境。parser cache
epoch 更新，防止旧的无公式解析结果复用。标题数学保留可读大纲标签。

KaTeX 为锁定生产依赖，CSS 与字体离线打包。Quick Look CSP 仅开放自身/data 字体，
Swift 资源处理器支持 woff2/woff/ttf MIME；图片继续由 Blob/data 与现有资源政策处理，
SVG 继续净化。不开放外部字体、网络连接或作者资源 URL。Swift 仅记录经过格式和
长度限制的通用 renderer 错误码，诊断不记录用户文档内容。

## 3. 尺寸与历史生命周期

`quicklook/viewport.ts::isFullPreview` 和 Swift `PreviewPresentation` 同步定义
536×400 点阈值。Markdown runtime 用 ResizeObserver 更新模式，隐藏大纲和整个
工具栏；PDFKit view 在 layout 中用同一原生规则调整可用正文区域与大纲控件。

`PreviewHistoryAdmission` 分离 committed、presented、recorded 状态。成功提交
不再立即写历史。`viewDidAppear` / `viewDidLayout` 安排 200 ms 去抖任务，任务
同时检查请求 ID、生命周期和递增布局 epoch；执行时重新检查实际 bounds，再消费
本次源文件的 stamped identity。取消任务即使晚到，也不能越过 epoch/request fence。
`viewDidDisappear` 和失败/替换会清理 pending 工作和源身份。

收件箱格式、路径授权和主应用合并协议保持现有实现。macOS 仍决定预览提供程序；
声明支持 PDF 不表示当前系统会选 QuickFile 的 PDF 扩展。

## 4. 主窗口启动

Tauri 主窗口配置默认 `center=true`、`maximized=true`，在首屏显示时即使用大窗口。
AppController 初始化调用既有原生窗口几何命令并传入 `fitScreen=true`；保存尺寸
只作为无显示器信息的回退，不覆盖新的启动默认。

原生命令读取当前/主显示器的工作区，按显示器缩放换算逻辑尺寸，复用 CSS viewport
与原生内外框的实测装饰补偿和最小尺寸检查；设置后等待实际 CSS viewport 匹配，
再按工作区原点和实际外框计算居中位置。多显示器负坐标不应被硬编码为零。
显式的普通尺寸请求仍可不使用 fitScreen，必要时先退出 maximized 状态。

## 5. 回归、构建和发布绑定

- `tests/markdown`：分隔符、代码/货币、恶意 TeX、长度/节点预算与隐藏准备取消。
- `tests/document-preview`：默认合成长文与完整元素，无私人数据依赖；外部目录模式
  可验证本次七份修复后原件。主应用原生探针使用字节一致的临时副本，减少新测试
  身份对 Downloads 的授权请求，验证结束核对原件哈希。
- `tests/quicklook`：构建入口两浏览器、Swift 历史准入/PDF 布局、真实系统
  QLPreviewView 的 0→0→1→1 收件箱验证、QLPreviewPanel 窗口截图。
- 原件回归继续使用已有固定 manifest 和哈希，不以改写 fixture 消除失败。
- `scripts/release.mjs` 先构建与浏览器回归，再冻结生产源码指纹并执行正式 Tauri
  构建；检测编译前后源码变化、离线资源、测试驱动污染、签名和体积预算。
- DMG 只读挂载后逐文件与构建 app 比较；从 DMG 安装后再做主应用、系统预览、
  尺寸、列表和窗口位置验证。最终发布前确认源码/安装/包指纹一致。

发布证据和日志保留在忽略目录，不将本机绝对用户路径、完整原文、截图或临时
诊断 app 放入版本控制。Git 内的规格仅记录可公开的结果、产物 SHA-256 和限制。
