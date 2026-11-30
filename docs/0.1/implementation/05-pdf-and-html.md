# 05 PDF 与 HTML 渲染设计

## 1. PDF 输入与适配器

采用锁定版本的 `pdfjs-dist`；复用核心、worker、文本层和链接解析 API，不直接嵌入包含编辑/查找等额外 UI 的完整 viewer。API 名称和参数在 M0 针对所选版本确认。

`NativeRangeTransport` 连接 PDF.js 范围请求与 `read_document_bytes`。先检查 100 MiB 文件上限，再打开 PDF；解析出 `numPages` 后检查 1000 页上限。无网络 URL 输入，不启用 PDF JavaScript、表单执行或附件动作。

范围请求默认块 256 KiB、最多 2 个并发、8 MiB 短期 LRU；相邻请求允许合并。缓存与 PDF.js 自身内存叠加计量，不能把缓存上限当作整个 PDF 内存上限。PDF.js 请求终止时关闭原生 read lease。

## 2. 页面虚拟化和坐标

```mermaid
stateDiagram-v2
    [*] --> placeholder: 创建页占位
    placeholder --> queued: 可见或邻近
    queued --> rendering: 调度 renderTask
    rendering --> visible: canvas + text + links 就绪
    rendering --> placeholder: 取消 / 代次失效
    visible --> placeholder: 离开保留窗口并回收
    queued --> placeholder: 已离屏
    placeholder --> [*]: 文档销毁
    rendering --> [*]: 取消并销毁文档
    visible --> [*]: 文档销毁
```

- 先用第一页纵横比估计占位高度，其他页尺寸以有限并发后台读取并更新前缀高度索引，不等待 1000 页全部测量才显示首页。
- 索引按页保存 `{ widthPt, heightPt, heightCssPx, measured }`；滚动位置通过前缀和二分查页，更新页面尺寸时保持当前页内锚点。Fenwick tree 可在混合尺寸多页场景提供更新/查找；若数组已满足预算则使用更简单的数组。
- canvas/text/link layer 只保留可见页及前后各最多两页；渲染并发 1，目标页优先。页面占位和最小元数据可常驻，完整页面代理引用受控回收。
- 每页 canvas 初始像素预算 8,000,000，设备像素比上限 2；`scaleDevice = min(dpr, sqrt(budget/(widthCss*heightCss)))`，必要时降采样但不改变 CSS 页面尺寸。
- canvas 之外的文本层和链接层必须使用相同 viewport/旋转/缩放坐标，防止选中文本和点击区域错位。页文本超出节点预算时按页给出局部降级，不把扫描图像误当解析失败。
- `fit-width` 根据阅读区可用宽度减页边距计算；50%–200% 固定缩放限制在 UI 和适配器双层验证。缩放前保存页号与页内比例，重建后恢复。
- 页码输入使用 1 起始整数，空值/越界不调用 PDF API；Enter 或失焦提交，失败恢复当前页值。

## 3. PDF 大纲和链接

通过 `getOutline()` 建树；命名目的地解析到 page ref，再缓存为页码。支持锁定版本常用的 XYZ/Fit/FitH 等目标形式，目标含旋转时使用 PDF viewport 坐标转换，不能直接把原始 y 当 CSS 像素。

高亮选择不晚于当前页/页内位置的最近目标；同一目标多个书签取大纲顺序第一个。无效目的地保留 label、target 为 null，点击不跳错页。无书签只给出空状态，不分析文字推断大纲。

内部链接交统一导航；http/https 外链登记后交 CommandRouter；Launch、JavaScript、附件、GoToR 等不在本地文档打开规则中的动作不执行。加密 PDF 识别后取消加载并显示当前版本不支持密码 PDF，不弹空白密码框。

离开文档按顺序取消页面 render task、解除文本/链接事件、销毁 loading/document task、worker、range transport、canvas 与 Blob，最后释放 read lease；已取消任务的 promise 必须接住取消异常。

## 4. HTML 管线与隔离

```mermaid
flowchart TB
    Read["UTF-8 HTML"] --> Parse["Worker：HTML AST / 容量计数"]
    Parse --> Policy["结构清理 / URL 登记 / 标题锚点"]
    Policy --> CSS["CSS AST 与本地依赖重写"]
    CSS --> Final["最终 HTML 清理 / CSP / 应用桥接"]
    subgraph Trusted["主应用"]
        Host["HtmlAdapter / FrameHost"]
        Proxy["LinkRouter / OutlineController"]
    end
    Final --> Host
    subgraph Untrusted["opaque iframe，无 allow-same-origin"]
        Content["静态文档 / 自带样式"]
        Bridge["仅应用 nonce 脚本"]
    end
    Host -->|"srcdoc 与随机会话信息"| Content
    Host <-->|"限定 postMessage"| Bridge
    Bridge --> Content
    Host --> Proxy
```

采用 `parse5` 等非执行式 HTML AST 解析，避免原始用户 HTML 在主应用 DOM 中先触发资源/导航。初次 AST 和节点限额判断在 worker；最终可呈现内容再经过 DOMPurify 的 HTML 策略及自有 URL 属性检查。

具体处理次序：

1. 解码/行数/节点容量检查，移除用户脚本、事件、自动刷新 meta、base、frame/object/embed、表单动作、下载/导航主动属性；表单控件可禁用保留排版，不能提交。
2. 除资源解析器处理的字段外，删除所有可联网属性，如 src/srcset/poster、SVG 外部 href、link preload/prefetch、CSS import/url；允许的资源改成内部 ID 后由受限 Broker 重建。
3. 根正文提取 h1–h6 及原锚点；分配应用内部 anchorId，不改变作者 CSS 依赖的原 id。重复原 id 的链接取第一个合法目标，内部大纲始终使用唯一 ID。
4. 结构化处理所有 `<style>`、外部 CSS、style 属性；本地资源先解析、缺失则诊断。图表扩展不作用于 HTML 的代码块。
5. 构建完整 iframe 文档：CSP 放在最早位置，注入最小默认底色与桥接。清除文档自带 CSP，避免其覆盖应用策略或破坏桥接；应用策略始终更严格。

## 5. CSS 和资源的渐进处理

CSS 的基址是其原文件目录；内联样式以根 HTML 为基址。资源经原生 Resolver 授权读取后，CSS AST 重写为内联样式，已验证的图片和字体转为受限 data URL。循环 import、超深层、缺失依赖只丢弃该依赖并汇总说明。`style` / `link` 的媒体条件必须保留并经过结构化校验，不能将打印样式变为无条件屏幕样式。

这是 M0 真实 WKWebView 预检后的兼容性决策：原先的 Blob CSS/图片/字体方案在 opaque frame 中未通过，内联 CSS 和被动 data 资源通过。保留 sandbox；同时核算读取去重预算与序列化展开预算，不能因重复嵌入绕过累计上限。实际资源和复查证据见 `m0-preflight.md`、`m5-implementation.md`、`review-m5.md`。

首屏可先呈现结构及已就绪样式，晚到的图片/字体重测时保存章节锚点；原生累计资源预算对同一资源去重。恢复阶段不会等待不在当前视口的所有图片。大文档 AST 完成后分批序列化，不能把节点超限检查推迟到整页 DOM 已挂载之后。

支持的是静态文档阅读，复杂 CSS 不保证与完整在线浏览器像素一致。`@font-face` 使用本地已授权字体；禁止公网请求与依赖远程样式的回退。布局后无可见正文且无被动图片时给出“可能依赖脚本”的提示，不笼统宣称所有空白都是脚本原因。

## 6. iframe CSP 与桥接

HTML iframe 只使用 `sandbox="allow-scripts"`，不含 `allow-same-origin`、forms、popups、downloads、top-navigation。这里的 script 权限只供应用桥接；用户脚本在构建前删除，CSP 仅允许每次随机 nonce 的桥接。

已落地的 iframe 策略：

```text
default-src 'none';
script-src 'nonce-<per-frame-random>';
style-src 'unsafe-inline';
img-src data:;
font-src data:;
connect-src 'none';
frame-src 'none'; object-src 'none';
form-action 'none'; base-uri 'none';
```

上述只针对 HTML iframe；主应用需保留 IPC，不能复制此策略给外壳。桥接使用随包的 `/runtime/html-product-bridge.js` classic IIFE 外部脚本，并附每 frame 随机 nonce；token/generation 通过应用生成的脚本属性传入。`srcdoc` 继承父 CSP，子 nonce 无法授权被父 `script-src 'self'` 拒绝的内联脚本，因此不能再将桥接函数字符串注入为内联代码。父 CSP、opaque sandbox 和作者脚本移除规则保持生效；M5-F01 的双浏览器与 M6 的真实 WKWebView 回归分别记录。

```mermaid
sequenceDiagram
    participant Host as 主应用 FrameHost
    participant Frame as HTML iframe
    participant Outline as 大纲
    Host->>Frame: srcdoc / nonce / sessionToken
    Frame-->>Host: READY(version, sessionToken)
    Host->>Host: 检查 source、token、generation、schema
    Host->>Frame: NAVIGATE(anchorId, requestId)
    Frame-->>Host: POSITION(anchorId, ratio, requestId)
    Host->>Outline: 更新当前章节
    Frame-->>Host: 用户可信点击 LINK(linkId)
    Host->>Host: 校验登记链接并转统一命令
```

消息 envelope 为 `{ version: 1, sessionToken, generation, requestId?, type, payload }`；只允许 READY、POSITION、LINK、DIAGNOSTIC 和主应用发出的 NAVIGATE/MEASURE。每一类设字段、字符串长度及频率上限，不接受任意 selector、HTML、JS、URL 或文件路径。

父页面验证 `event.source === iframe.contentWindow`；opaque origin 为 `null`，不能只比较 origin。子页面也校验 `event.source === parent` 与 token。父向 opaque 子 frame 发消息可能需 targetOrigin `*`，安全性来自 source + token + schema + 不含敏感路径；切换时销毁旧 frame 与 token。桥接超时显示可恢复提示，不能留下永久 loading。

## 7. HTML 位置与卸载

在 iframe 内测量根正文标题和正文块，滚动用 rAF 节流向父上报当前锚点及相对偏移；普通章节无标题时生成应用内部块锚点，并保留整篇比例回退。隐藏标题可保留在大纲但不作为可见位置高亮的有效目标。

点击大纲按内部 ID 定位，fragment 缺失给轻量提示；图片/字体完成后只在未被新用户输入打断时修正原恢复锚点。卸载先撤销桥接监听，再移除 iframe，最后释放样式、图片、字体 Blob 引用。重载失败保留旧 frame，成功后原子替换。
