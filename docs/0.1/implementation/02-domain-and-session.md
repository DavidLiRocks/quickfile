# 02 领域模型、状态与会话

## 1. 身份和边界

- `documentId`：长期本地身份，不是文件名，也不是可读取的路径。
- `fileRef`：原生登记的本次会话引用，重启后重新签发；仅主应用可使用。
- `registrationId`：一次原生登记的运行时所有权 ID；同一文档重新登记后轮换。旧关闭或取消任务只能释放其持有的登记，不能删除较新登记；不写入会话文件。
- `readToken`：一次读取快照，绑定文件指纹与加载代次；重载后旧 token 不能继续读取。
- `generation`：主应用单调递增的活动阅读器版本，禁止用墙上时间替代。
- `sessionRevision`：会话状态提交版本，和渲染 generation 分开计数。

新文件在原生侧执行规范化真实路径比较；同路径或指向同一真实路径的符号链接合并。不要对整条路径一律转小写；按实际卷的大小写规则比较。已有路径由原生映射找到相同 `documentId`，新身份用该规范化路径与应用本地 salt 生成确定性摘要；摘要不记录在远端日志。硬链接合并不作为 0.1 必须行为。

路径失效时仍保留原持久化 ID；“重新选择文件”明确迁移该条目的绑定。原生路径可供主应用显示 tooltip，但不进入 HTML/图表 frame 消息。

## 2. 领域关系

```mermaid
erDiagram
    SESSION ||--o{ DOCUMENT : retains
    SESSION ||--|| LAYOUT : stores
    DOCUMENT ||--|| VIEW_STATE : remembers
    DOCUMENT ||--o{ OUTLINE_ITEM : derives
    DOCUMENT ||--o| READ_LEASE : activates
    READ_LEASE ||--o{ RESOURCE : owns
    DOCUMENT {
        string documentId PK
        string kind
        string fileRef
        number pinnedAt
        number lastActivatedOrder
        string status
    }
    SESSION {
        number schemaVersion
        number revision
        string activeDocumentId FK
    }
    VIEW_STATE {
        string kind
        string anchor
        number offsetRatio
    }
    OUTLINE_ITEM {
        string id PK
        string target
    }
```

图中的 `OUTLINE_ITEM`、`READ_LEASE`、`RESOURCE` 是运行时派生数据，不写入会话文件。

## 3. TypeScript 契约

以下类型是实现契约示意，落地时放入 `src/domain/`；所有持久化输入都须经过运行时校验。

```ts
type DocumentId = string;
type FileRef = string;
type DocumentKind = 'pdf' | 'markdown' | 'html';
type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';
type Pane = 'source' | 'preview';

interface RatioAnchor {
  id: string | null;
  ratio: number;              // 0..1，块内比例
  fallbackRatio: number;      // 0..1，锚点失效时回退
}

type ViewState =
  | { kind: 'pdf'; page: number; pageRatio: number;
      zoom: { mode: 'fit-width' } | { mode: 'fixed'; value: number } }
  | { kind: 'markdown'; sourceLine: number; sourceLineRatio: number;
      sourceX: number; preview: RatioAnchor; previewX: number;
      driver: Pane; syncEnabled: boolean; splitRatio: number }
  | { kind: 'html'; anchor: RatioAnchor };

interface DocumentEntry {
  id: DocumentId;
  fileRef: FileRef | null;     // 恢复时可能缺失或不可读
  registrationId?: string;    // 从原生登记/恢复结果取得，不持久化
  displayName: string;
  displayPath: string;
  kind: DocumentKind;
  pinnedAt: number | null;
  pinOrder: number | null;     // 时间相同时稳定排序
  lastActivatedAt: number;
  lastActivatedOrder: number;  // 同一毫秒多个动作也有稳定顺序
  status: LoadStatus;
  lastError: ReaderError | null;
  reloadError: ReaderError | null;
  viewState: ViewState;
  collapsedOutlineIds: Set<string>; // 仅本次会话
}

interface OutlineItem {
  id: string;
  label: string;
  level: number;
  target: OutlineTarget | null;
  children: OutlineItem[];
}

type OutlineTarget =
  | { kind: 'pdf'; page: number; x: number | null; y: number | null }
  | { kind: 'markdown'; blockId: string; sourceLine: number }
  | { kind: 'html'; anchorId: string };
```

内部源行从 0 开始，所有页码从 1 开始，UI 行号从 1 开始；IPC 与持久化也使用此约定，避免每层自行加减。CSS 像素与设备像素分别命名 `cssPx` / `devicePx`。

## 4. 状态机与动作

```mermaid
stateDiagram-v2
    [*] --> idle: 注册条目
    idle --> loading: 激活
    loading --> ready: 当前代次准备完成
    loading --> error: 当前代次失败
    loading --> idle: 切走并取消
    ready --> idle: 切走并保存状态
    error --> loading: 重试或重新选择
    ready --> reloading: 重新加载
    reloading --> ready: 原子替换成功
    reloading --> ready: 失败并保留旧内容
    reloading --> idle: 切走并取消
    idle --> [*]: 关闭
    loading --> [*]: 关闭
    ready --> [*]: 关闭
    error --> [*]: 关闭
    reloading --> [*]: 关闭
```

`reloading` 是控制器中的过渡状态；`DocumentEntry.status` 保持 `ready`，另有 pending operation，失败写 `reloadError`。因此不需要把可读旧文档误标为 `error`。

| Action | 纯状态变更 | 副作用由 Controller 执行 |
| --- | --- | --- |
| `REGISTER_BATCH` | 合并身份、登记顺序，选择最后成功登记项 | 激活目标，局部错误提示 |
| `ACTIVATE` | 更新 MRU 与活动项 | 保存旧位置、取消旧任务、加载新正文 |
| `TOGGLE_PIN` | 设置 pin 时间/序号，或清空 | 请求会话保存 |
| `CLOSE` | 移除条目；活动项回退到最高 MRU | 释放资源、注销引用、保存 |
| `LOAD_READY/FAILED` | 检查 id + generation 后更新 | 无效结果自行清理 |
| `VIEW_CHANGED` | 更新阅读状态 | 防抖会话保存 |
| `RESELECT_MERGE` | 重新绑定或合并身份 | 取消旧读取，激活合并结果 |

store 不自行发 IPC。所有异步提交都携带 `{ documentId, generation }`，仅 store 与 host 当前值一致时才接收。

## 5. 排序与合并

- 固定项按 `pinOrder` 升序，`pinnedAt` 作为可读时间；读取旧记录没有顺序时按时间和稳定 ID 补序。
- 非固定项按 `lastActivatedOrder` 降序；后台加载完成不刷新 MRU。
- 同批登记使用单调序号记住输入顺序，只有最终激活项更新最近活动位置。
- 关闭活动项后，从剩余条目中选择 MRU 最大值，固定分组不自动拥有优先权。
- 重新选择后与已打开文件相同：合并为目标真实文件的已有 ID，取最早 pin 时间及对应顺序，采用发起重新选择条目的阅读状态；源 ID 的临时别名仅维持到当前动作提交，旧代次全部失效。
- 重新选择到不同格式时沿用 pin 与条目身份迁移流程，但阅读状态必须重建成新格式默认值，不能把 PDF 页码解释为 Markdown 行号。此规则不扩展支持格式范围。

## 6. RendererAdapter 接口

```ts
interface RendererAdapter {
  prepare(input: AuthorizedDocument, ctx: RenderContext): Promise<void>;
  mount(container: HTMLElement): Promise<void>;
  restore(state: ViewState): Promise<void>;
  capture(): ViewState;
  getOutline(): readonly OutlineItem[];
  navigate(target: OutlineTarget): Promise<void>;
  dispose(): Promise<void>;    // 幂等，可在 prepare 未完成时调用
}

interface RenderContext {
  documentId: DocumentId;
  generation: number;
  signal: AbortSignal;
  resources: ResourceScope;
  publish: (event: RendererEvent) => void;
}
```

`publish` 在 host 层再验证代次；格式适配器只能发布位置、局部诊断、大纲和可读状态，不能直接激活其他文档。链接交给统一 CommandRouter。

`capture()` 读取适配器维护的最新位置快照，不跨 iframe 同步访问 DOM。HTML 在每次位置消息后更新缓存，正常退出/切换前可请求一次有限等待的测量刷新；响应失效或超时仍使用最后有效快照，不让关闭流程被 frame 永久阻塞。

## 7. 会话持久化

磁盘文件位于 Tauri `appDataDir`，文件名 `session-v1.json`，由 Rust 管理。主应用提交的 `fileRef` 由原生映射成持久路径；不接受前端提交任意路径来扩展已登记的文件集合。

```json
{
  "schemaVersion": 1,
  "revision": 12,
  "activeDocumentId": "local-doc-id",
  "documents": [
    {
      "id": "local-doc-id",
      "path": "/example/document.md",
      "kind": "markdown",
      "pinnedAt": null,
      "pinOrder": null,
      "lastActivatedAt": 1796011200000,
      "lastActivatedOrder": 3,
      "fingerprint": { "size": 1024, "modifiedMs": 1796011000000 },
      "viewState": {
        "kind": "markdown", "sourceLine": 0, "sourceLineRatio": 0,
        "sourceX": 0, "previewX": 0,
        "preview": { "id": null, "ratio": 0, "fallbackRatio": 0 },
        "driver": "source", "syncEnabled": true, "splitRatio": 0.5
      }
    }
  ],
  "layout": { "sidebarVisible": true, "outlineVisible": true,
              "windowWidth": 1180, "windowHeight": 800 }
}
```

这是字段示例，路径不会在真实产物中写死。状态校验拒绝非有限数字、未知格式、重复 ID、无效活动项与超出文件容量的正文注入；比例与尺寸在恢复时钳制。会话文件按实际长度设置防御性读取上限，不能因一个异常文件分配无限内存；具体上限在 M0 确定并记录，不把它变成侧栏条目数限制。

```mermaid
sequenceDiagram
    participant Store as DocumentStore
    participant Coord as SessionCoordinator
    participant Native as 原生单写者
    participant Disk as 应用数据目录
    Store->>Coord: 状态变化，revision 加一
    Coord->>Coord: 元数据尽快提交，滚动防抖 500ms
    Coord->>Native: saveSession(revision, snapshot)
    Native->>Native: 验证 revision 与 fileRef
    Native->>Disk: 写同目录临时文件并 flush
    Native->>Disk: 原子替换 session-v1.json
    Native-->>Coord: committedRevision
    Coord->>Coord: 若仍有更新，继续提交最新快照
```

- 一个写入通道串行处理。晚到的低 revision 不得覆盖新状态；重启后以磁盘 revision 初始化递增值。
- pin/关闭/活动项尽快排队；滚动合并为最新快照，切换与正常退出时 flush。
- 收到窗口关闭请求后先阻止立即销毁、刷新快照，再关闭；超时或写入失败提示可恢复错误，不无限循环关闭事件。macOS 菜单退出与窗口关闭分别接入，0.1 不新增驻留后台功能。
- 临时文件与目标在同目录；正常提交后再确认 revision。支持平台的文件和目录同步策略在原生测试中验证，不能把“调用 rename”自动等同于断电绝不丢失。
- schema 未知、JSON 损坏或字段不合法时将原文件保留为带时间标记的备份，再回到空会话；只显示一次恢复提示。
- 原始正文、PDF 页面、Blob URL、读取 token、错误堆栈和大纲折叠状态不写磁盘。

## 8. 恢复流程

先显示外壳，再读取、校验会话与文件元数据，批量重建条目及原生引用；只为活动项加载正文。缺失/无权限项保留为可重新选择的失败条目，不把整个会话判为损坏。

指纹未变时按原锚点恢复；文件变化时依次尝试稳定标题/内容锚点、邻近源行或页号、滚动比例，最终钳制到有效范围。Markdown 同步关闭时分别恢复两栏；开启时先恢复驱动栏再映射目标栏。后续图片/图表完成沿用同一锚点恢复机制，不反复抢走用户新位置。
