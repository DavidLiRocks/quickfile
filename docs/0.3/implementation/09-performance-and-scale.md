# 09 高性能与规模工程

状态：目标设计和测量计划，未形成产品性能结论。对应 F03-12；指标预算唯一来源为 [PERF03-01–14](../../specs/0.3/performance.md)，本节不放宽门槛。

## 1. 从现有热点开始

| 当前入口/事实 | 风险 | 改造方向 |
| --- | --- | --- |
| `assertReadingOrder` 对每文档做数组 includes | 完整校验为 O(n²)，活动项更新也可能触发 | 维护顺序索引/Set，仅顺序变更做 O(n) 全校验 |
| `AppShell.render` 遍历全部文档和行 | 大列表 DOM/测量/监听等比例膨胀 | 选择器差分 + 窗口化行 |
| `SidebarDrag` 从当前 DOM 求落点 | 窗口化后只能在可见行排序 | 完整逻辑几何和稳定拖动宿主 |
| desktop client 单个 batch successes/failures 各限 256 | 千文件一次大 payload 会被拒绝 | 256 以内分段，保留同一批次/全局次序 |
| SessionStore 文件上限 16 MiB | 万条目/长路径可能触及真实上限 | 预检序列化字节并报告，不无限提高限制 |
| 已有 clean buffer keep=3、dirty/history 各25 MiB | 每文档缓存或预览常驻会破坏内存目标 | 继续小工作集/受限草稿，一份完整活动预览 |

不能只做 CSS/虚拟行后宣称规模完成。Store 校验、批量桥接、序列化、原生登记和实际渲染都要分段测量。

## 2. 索引和会话

内部维护 metadataById、groupById、pinned/reading 顺序、id→logicalIndex 和 orderRevision。顺序变更重建 O(n) 索引；单文档编辑/活动项/诊断变化只更新该文档，不再次校验整个顺序。完整导入/恢复校验仍检查重复、分组和所有成员，不能因优化省略外部数据验证。

对现有外部 SessionSnapshot v2 保留相同形状；快照在持久化合并点或明确查询时构造，而非每个按键/渲染帧复制全部元数据。SessionCoordinator 需要改造调用约定时，提供惰性 snapshot supplier/脏版本标记，并同步所有调用方；正常退出/移除前 flush 捕获最新完整合法状态。

有序组只保存文档 ID，不复制正文。测试观察器请求完整快照的成本与正式产品路径分开，不在每帧埋点调用全库序列化。

## 3. 批量登记和启动流水线

图 D03-20：大库元数据与活动正文分开。

```mermaid
flowchart TD
    Paths["批量文件或会话元数据"] --> Chunk["有界分段和取消检查"]
    Chunk --> Validate["路径 类型 大小和身份验证"]
    Validate --> Index["一次段提交显式顺序和索引"]
    Index --> Rows["可见行窗口和进度反馈"]
    Index --> Active{"仍为最新用户打开意图"}
    Active -->|是| Reader["仅最终活动文档读取和渲染"]
    Active -->|否| Keep["保留已登记项 不抢当前选择"]
    Reader --> Visible["正文首屏与版本确认"]
    Visible --> Lazy["离屏块 图表 PDF页按需处理"]
```

冻结的批次上下文包含 `{batchId, segmentIndex, globalInputOffset, acceptedCount, failedCount, done}`，每段总输入最多256，成功/失败的行inputIndex为段内0…255，全局位置由globalInputOffset+inputIndex计算；完整冻结的入口/ACK/取消/计时协议见 M03-0契约（历史开发记录已归档）。原生队列窗口和已确认清理保持有界，不把整个万文件正文或无限事件堆进 IPC。

同一批段提交在完整 order 上按输入序号累积，新文件最终倒序插入；重复项仅激活/引用原条目，不打乱原顺序。内部保留批次成功/失败计数、取消和ACK退役；界面不显示导入状态条或取消按钮，失败通过既有错误区反馈。关闭/退出中断保留已接受条目并停止未处理段，不静默回滚用户已看到的数据。

记录 navigationIntent，旧批次完成不得抢走用户后来主动选择。避免每段/每文件都启动完整正文；允许首个成功文件先显示，批次完成且意图仍有效时再激活最终成功项。1,000 批次总时延含原生校验/登记/排序，不把这些成本移出计时。

恢复先解析/校验整个受限会话和索引，后台记录不读取正文；必要的路径登记并发/分段且可让出线程，活动项优先。不能为快启跳过路径/类型校验后把未验证引用当能力。

## 4. 渲染、任务与缓存

普通首屏和异步图表完成分开；解析在 worker，Markdown 分块/图表按可见性调度，PDF 沿用页虚拟化，HTML 保留作者布局/隔离。完整 outline/anchor 索引应能定位离屏块，定位后按需挂载并重测。

每活动绑定一个 probe/preparation，渲染通道只保留正在执行和最新待处理意图；过时结果在提交前废止。不能用长按方向键排出100份完整预览。主活动产物一份，staging 的临时双份计入峰值且成功后立刻释放旧资源。

缓存包含内容摘要/revision、引擎及配置、有效主题；不以文件路径单独作键。字节预算和 eviction 使用现有图表/PDF/clean-buffer上限，新增缓存前列分项成本，不通过无限缓存凑热切换达标。dirty/uncertain 保存预约不被 LRU 清理。

## 5. 埋点和计时

图 D03-21：从用户意图到实际内容绘制的分段观测。

```mermaid
sequenceDiagram
    participant A as 用户或系统意图
    participant C as 控制器
    participant N as 原生IO
    participant W as 解析格式化Worker
    participant V as 预览视图
    participant O as 性能采集器
    A->>C: intentReceived
    C-->>O: executionId 和操作起点
    C->>C: selectionPaintRequested
    C->>N: 授权读取
    N-->>C: ioComplete 和 lease版本
    C->>W: 解析格式化
    W-->>C: parseComplete
    C->>V: 原子提交目标版本
    V-->>O: firstReadable 和 interactive
    V-->>O: visibleImagesReady
    V-->>O: visibleDiagramsReady
    V-->>O: fullParseComplete 和 resourcesSettled
```

事件携 buildId、fixture ID/SHA、executionId、documentId、bufferRevision/generation、阶段和时钟域。终点确认目标正文确实绘制可读，不把 append DOM、rAF 回调开始、旧正文或错误占位当完成；安装版可用原生可观测/截图/轻量渲染标记交叉核对。

跨进程时间使用可关联单调时钟或显式校准/包络，不能直接相减原生绝对时钟与 JS performance.now。打点开销、诊断 feature 与正式 release 的差异需单列，正式性能不携测试桥接/示例资源。

## 6. 测试矩阵与判定

| 组 | 场景 | 主要指标 |
| --- | --- | --- |
| SCALE-20 | 原有混合文档和活动10图 | 旧预算、泄漏对照 |
| SCALE-1000 | 100固定/900阅读，恢复/批次/选择/排序/切换 | PERF03-02–13 |
| SCALE-10000 | 1,000固定/9,000阅读，极限/取消/失效文件 | 必跑压力报告与退化边界 |
| RENDER-STANDARD | 各格式/语言、首载/热访问、预览/双栏 | PERF03-06–08/11 |
| REPORT-REAL | 三份原件正文、图片、逐图和文尾 | PERF03-09 与原件正确性 |
| RENDER-LIMIT | 合法字节/行/页边界 | PERF03-10，不放宽复杂度/容量 |

每个时间场景至少20有效独立样本，保留全部 attempts/失败/timeout/取消；median/P95/max 可复算，nearest-rank P95 在20样本为第19项。失败不能删去凑通过；冷进程与OS页缓存冷热、首引擎与已加载、缓存命中/失效分开。

渲染执行以当前浏览器参照决策（历史开发记录已归档）为准：对照同系统WK版本、相同DOM/CSS/资源/工作集及节奏的最小渲染宿主。时延/帧、峰值、驻留与重复轮idle轨迹按匹配噪声范围比较，不要求QuickFile超越浏览器自身回收。30秒保观察点，原单臂固定B的负曲线留历史，不单独作本次失败。

RSS完整核coalition/出生/角色；WebContent/GPU对照与原生壳、Buffer/Undo开销分列，unknown不删除。每臂固定热身/控制窗，报告相对增量和原始总量；不逐轮抬B、混工作集或复制完整产品自我比较。见两臂设计（历史开发记录已归档）。

空约231MiB/千库约583MiB接受保持，20文档300MiB不再独立硬判渲染资源。匹配浏览器也有的峰值/不回落可以接受；额外持续保留、变慢或重复增长仍需定位。没有匹配数据标未验，不改旧raw或强GC/丢历史凑通过。文件规模/批次/取消/恢复和数据保护保持。

## 7. 出口与降级

T03-039–042 先定位分段瓶颈再优化，不能改样本/关安全检查/丢草稿达标。10,000压力必须报告但不虚构万文件性能承诺；1,000应用管理指标和渲染参照分别记录；本次用户口径已在spec明确修订，其他预算未调整不改。

所有格式与布局的测试最终在同一安装构建测量。当前工作是方案与任务拆分，现有探针/脚本存在不代表这些性能组已经执行。

## 8. M03-0采集器预检限制

`tests/m03-0/performance-report.mjs`补0.3分组、全部attempts/失败/timeout/取消及20样本nearest-rank P95/median/max验证，synthetic/browser始终标诊断层。既有model.mjs仍只有0.2指标，timing固定20样本编号、RSS非空统一300MiB/3轮，不能直接产生0.3千文件450MiB/5轮/100次/30min验收。C coalition helper仅做自身read-only预检，归属完整性与实际安装WK仍未验证。039–042必须接真实时序/版本与规模/RSS/资源趋势；M03-0没有产品性能通过。

SCALE-20/1000/10000固定seed/完整manifest摘要及100KiB标准文本/九代码样本见 `tests/m03-0/fixtures/scale-catalog.json`，完整条目由受限临时目录生成器展开；旧20混合MD/500KiB HTML+2MiB资源/200页PDF由既有fixtures入口继续复现，两个组的身份独立，不能混池。
