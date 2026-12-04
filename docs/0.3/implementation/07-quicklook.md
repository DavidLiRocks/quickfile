# 07 Quick Look 大纲与独立宿主

状态：待实施设计。对应 F03-01、F03-03、F03-07、F03-10，关联 AC03-33–38/53。范围仍为 `.md` / `.markdown` 只读预览。

## 1. 组件与权限

图 D03-16：Swift 与共享前端的边界。

```mermaid
flowchart TB
    Host["Finder Quick Look 宿主"] --> Swift["QuickFileQuickLook PreviewViewController"]
    Swift --> Read["当前文件有界 UTF8 只读"]
    Swift --> Scheme["qf-quicklook 静态资产"]
    Swift --> Auto["系统外观和有序语言偏好"]
    Read --> Bridge["主 frame 类型化桥接和 requestId"]
    Auto --> Bridge
    Scheme --> Web["非持久 WKWebView"]
    Bridge --> Web
    Web --> Adapter["共享 MarkdownAdapter"]
    Adapter --> Tree["共享 OutlineController 和 TreeView"]
    Adapter --> Diagram["共享离线图表服务"]
    Tree --> Nav["仅当前 adapter 内部导航"]
```

不接主应用 CommandRouter/SessionStore/BufferStore/SettingsStore/watcher。当前三项 entitlement 保持现有必要范围；不为偏好同步新增 App Group、目录读取或主窗口唤起能力。宿主顶部“打开”按钮继续由系统提供并遵守默认应用。

## 2. 桥接和请求

Swift 输入扩展为 `{requestId, name, text, systemAppearance, preferredLanguages}`；环境字段有枚举/数量/长度校验，JS 复用自动主题/语言解析，不信任正文中任何配置。优先以原生观察到的 appearance 为来源，媒体查询作为受控备用，不注入主应用显式偏好。

`window.quickFileQuickLook` 和 Swift evaluateJavaScript/handler 两侧同时更名。资源继续仅当前请求目录内、系统实际授予范围；桥接严格主 frame + scheme + requestId。outline/current-heading 事件在 adapter 发布后只交给本次树，导航回调验证当前请求。

## 3. 预览与取消时序

图 D03-17：快速切换时先废止旧请求。

```mermaid
sequenceDiagram
    participant H as Quick Look 宿主
    participant S as Swift 控制器
    participant J as 预览入口
    participant A as MarkdownAdapter
    participant T as 大纲视图
    H->>S: 预览文件 A
    S->>J: render A 与环境快照
    J->>A: prepare mount restore
    A-->>T: 当前请求大纲
    H->>S: 快速切换文件 B
    S->>S: 先废止 A 的 requestId
    S->>J: render B
    J->>A: 取消 A 并释放资源
    A-->>J: A 的晚到结果
    J->>J: 身份不符 丢弃
    J->>T: 为 B 创建独立树状态
    J->>A: 准备 B
    A-->>T: B 的 outline 和 currentHeading
    J-->>S: B 正文已提交
```

释放函数绑定具体 run，不能在 await old dispose 后无条件清空新根节点。每个 request 持有独立 AbortController、资源 URL、观察器和树监听；取消、pagehide、宿主销毁均幂等释放。准备 watchdog 延续现有约束，正文完成回调不等待离屏图表。

## 4. 大纲与响应式

直接复用 [04](04-outline-layout-and-sidebar.md) 的默认根展开/深层收起、祖先高亮与键盘，导航调用 adapter.navigate。标题有目标时定位，窄窗覆盖面板随后收起并归还正文焦点；折叠分支不关闭面板。

有标题默认显示，无标题默认隐藏且 icon 可打开空状态。216 px 默认宽度；内容 <536 px 转右侧覆盖，正文布局宽度不压缩，极窄时面板不超宿主且切换入口可达。按 request 保留本次显隐/展开，换文件/关闭重置。

Escape 优先关扩展内最上层覆盖/放大视图，没有浮层时不消费，交系统关闭。不要用全局 keydown 拦截空格；在已获焦的原生语义控件上按键行为与宿主关闭分别实测。resize/全屏更新测量但不重新解析整篇或恢复默认树。

## 5. 构建和交付

`build-quicklook.mjs`、`quicklook-bundle.mjs`、Tauri macOS.files 与 plist 同步 `QuickFileQuickLook.appex`；新模块/principal class/二进制/ID 前缀、0.3.0 版本和签名一致。共享树/语言资产纳入离线清单与源指纹。

T03-030–032 先交付大纲/布局/宿主独立生命周期，T03-037 接入共享 14 语言与主题目录后再关闭 AC03-38；前一阶段通过不代表完整语言能力已交付。最终 Finder 由 T03-044/043 核实实际 provider 和全部功能。

ChatKit 原件必须在真实新扩展逐图成功；其他 HTML 原件仍走主应用，不扩展 Quick Look 文件类型。测试包括无主应用进程、系统打开按钮、取消/切文件、极窄/全屏、权限失败及资源释放。
