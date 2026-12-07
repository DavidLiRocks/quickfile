# 04 macOS 文件类型绑定

F040-02 / AC040-07–11。用户操作的是 Finder 双击所用的系统默认应用。Quick Look 预览提供程序维持独立注册与选择。 [产品要求](../../specs/0.4.0/requirements.md#2-文件类型绑定)

## 1. 界面布局与交互

### D040-05 设置页布局草图

```text
┌ 设置 ──────────────────────────────────────────────────────────────────┐
│  通用    [文件类型绑定]                                        关闭    │
│                                                                        │
│  文件类型                 当前默认应用              操作               │
│  Markdown  .md .markdown  QuickFile                [选择应用…]         │
│  PDF       .pdf           预览                     [设为 QuickFile]    │
│  共享类型                 其他应用                 [查看影响范围]      │
│  特殊文件名               由 Finder 按文件处理    [打开方式说明]       │
│                                                                        │
│  状态区用于显示系统确认、已生效、待回读和失败                          │
└────────────────────────────────────────────────────────────────────────┘
```

标签页重用现有 SettingsDialog，通用页放置配色、语言与自动更新开关。文件绑定页在打开时读取系统结果，应用重新激活或系统回调后再刷新。使用 `tablist` / `tab` / `tabpanel`，方向键切换标签、Tab 到可操作行，状态通过行内文字和 `aria-live` 传达。关闭设置仍回到原焦点。系统确认等待期间可继续阅读，结果归属于该行的操作 ID。

## 2. 类型目录解析

| 输入 | 生成规则 |
| --- | --- |
| 共享文件类型清单中的扩展名 | 原生查询有效 UTType，检查应用声明，按 UTType 聚合同组扩展 |
| 系统实际为宽泛文本类型 | 只有可明确说明系统作用范围的组才提供 setter。确认前显示此变更可能影响使用同一 UTType 的其他扩展 |
| 动态、无法稳定解析、过宽类型或仅精确文件名 | 显示原因及 Finder“打开方式”说明。按文件名支持的条目无需合成新系统类型 |
| 默认 handler 与候选 app | 通过公开系统查询获取应用 URL。结合 Bundle ID、规范路径和可打开此 UTType 的能力。旧 app 已不存在时提供选项列表 |

枚举时通过有效 UTType 和已安装 app 的 `CFBundleDocumentTypes` 交叉核查。系统候选由 NSWorkspace 的公开内容类型查询返回有效应用 URL。相同 bundle ID 的其他物理副本应与当前 QuickFile 安装路径区分。当 Finder 默认与 Launch Services 的综合角色回读冲突时，行进入只读状态。查看和编辑角色可以各自有不同默认应用，界面会提示。以不同 macOS 版本的实测输出建立支持矩阵。 [既有类型声明](../../../src-tauri/tauri.conf.json)

## 3. 请求、回调与回读

### D040-06 修改默认打开应用

```mermaid
sequenceDiagram
    participant U as 文件类型绑定页
    participant A as Rust 绑定服务
    participant W as NSWorkspace
    participant L as Launch Services
    U->>A: 读取目录及当前应用
    A->>L: 解析实际类型与 handler
    L-->>A: 实际类型与当前默认应用
    A-->>U: 返回类型行与可用操作
    U->>A: 选中行与目标应用
    A->>L: 重新读取类型与当前应用
    A->>W: 一次异步系统请求
    W-->>A: 确认、拒绝或超时
    A->>L: 按实际类型回读
    L-->>A: 默认应用与路径
    A-->>U: 反馈结果与最新目录版本
```

1. 参数包含目录版本、所见 handler 和目标标识。若当前 handler 或类型解析在用户提交前变化，刷新目录并由用户重新选择。设置页不静默覆盖 Finder 中刚完成的变更。
2. 复用 `platform_associations.rs` 的正式安装检查与系统请求超时机制。一个 UTType 同时至多一笔已发出的请求。setter 调用前先持久化待回读意图，避免进程在发出后退出时丢失上一个应用记录。用户回应 macOS 自己的同意界面。以受控次数重新读默认 handler 的 bundle ID 与实际路径。回调成功且回读同意，才显示操作成功。
3. 记录“设为 QuickFile”之前的外部 handler，只有目标实际生效后才更新上一应用记录。QuickFile 重复绑定保留先前记录。切换至其他应用后复核实际路径。若上一个 app 被删除，新的候选列表仍可使用。
4. 磁盘分别记录已准备、可能已发出、已收到回调及已知终态。重启时清理确定未发出的意图，继续归并已收到成功回调的请求。若系统候选已不包含原应用的物理副本，且 Finder 当前默认应用与目标不同，则结束该请求并允许另选应用。存储恢复后补写已知终态并清理。
5. 超时后，回读可显示 Finder 当前使用所选应用。同一类型仍保持写入互斥，直到原请求的系统回调给出结果。Finder 的独立更改也可能产生相同回读。系统状态与本地回读无法确定请求结果时，重启仍保留待确认操作。

## 4. 安装器与迁移

- 移除正常启动对旧 `first_launch` 自动调用的依赖。保留已安装 0.3.1 用户的系统设置，旧 marker 可随安装继续存在。读取和决策都依据当前 macOS handler。
- 改造 `scripts/install-macos.sh`。标准模式安装、验证签名并处理自有 appex 注册，不调用默认 handler CLI。若向旧包保留可选的默认应用入口，须由显式参数单次选择。签名元数据检查、旧 CLI 参数及安装回执同步验证。0.4.0 的日常绑定从设置页执行。
- 回执分开记录 app 置换、默认 handler 变更与扩展注册。启用前和最终回读均核对活动 PluginKit 记录的路径、扩展点和已验签扩展的版本。Finder 双击和 Quick Look 真实请求分别测量，同时确认应用更新路径也不会触发设置 setter。 [现有安装流程](../../../scripts/install-macos.sh)

## 5. T040-03 只读实测

Apple Silicon / macOS 27.2.1（26B7131），用产品原生查询执行
`npm run test:rust -- probe_current_types -- --ignored --nocapture`。公开 API
读取了当前 Launch Services 记录，全程只读。下表的“本机 QuickFile 声明”指
候选中至少有一个 QuickFile 物理副本声明该类型。写入时仍以正在运行的正式安装为准。

| 共享清单扩展名 | 系统 UTType | 本机 QuickFile 声明或只读条件 |
| --- | --- | --- |
| pdf | `com.adobe.pdf` | 有声明 |
| md、markdown | `net.daringfireball.markdown` | 有声明，一行处理两个扩展名 |
| htm、html | `public.html` | 有声明，有效系统别名另含 shtm、shtml |
| txt、text | `public.plain-text` | 只读，类型覆盖范围较广 |
| log | `com.apple.log` | 有 Finder 默认和替代候选，当前包未声明此具体类型 |
| ini | `com.microsoft.ini` | 有 Finder 默认和替代候选，当前包未声明此具体类型 |
| cfg、toml | `public.toml` | 有 Finder 默认和替代候选，当前包未声明此具体类型，系统另列 config |
| csv、tsv | `public.comma-separated-values-text`、`public.tab-separated-values-text` | 各自有替代候选，当前包未声明这两个具体类型 |
| yaml、yml | `public.yaml` | 有替代候选，当前包未声明此具体类型 |
| json、xml、css、py | `public.json`、`public.xml`、`public.css`、`public.python-script` | 各自独立，有声明 |
| js、mjs | `com.netscape.javascript-source` | 有声明，系统另列 javascript、jscript |
| tsx | `com.microsoft.typescript` | 有声明。ts 的首选类型为视频，已从 tsx 的绑定范围排除 |
| ts、mts | `public.mpeg-2-transport-stream`、`public.avchd-mpeg-2-transport-stream` | 只读，分别映射为视频 |
| conf、properties、cjs、jsx、cts、pyi、go | 动态标识符 | 只读，系统无稳定类型 |
| README、LICENSE、.gitignore、.env | 逐文件名 | 只读 |

已查询到默认应用的类型中，Finder 查询和 Launch Services 综合角色回读一致；
部分查看和编辑角色不同。隔离标识的原生 WKWebView 已通过目录命令及调试包
写入拒绝检查。取消、未发出超时、迟到回读、上一应用删除和多副本区分由合成
夹具验证。真实 macOS 系统同意、授权后的回读、Finder 双击和 macOS 13 矩阵
需要隔离图形用户。Quick Look 的组件测试和安装器仿真已执行，实际提供程序分发
单列验收。
