# 05 活动文件监视与自动更新

状态：待实施设计。对应 F03-06、AC03-20–32；契约入口见 [03](03-domain-settings-and-contracts.md)。本节的同路径原子替换保存扩展是必需改造，不是现有保存能力声明。

## 1. 监视对象和后端

新 Rust ActiveFileWatchService 只持一个当前活动绑定。默认选用跨平台原生通知库的非递归目录监视（版本/许可/后端细节在 T03-023 预检后锁定），过滤已登记父目录中的目标名；必要时同时持文件句柄核对身份，不枚举目录和读取其他文件。

关注路径而非持续跟随 inode：原位写、临时文件 rename 覆盖、删除/重建都能触发核对；移到新目录不追踪，符号链接/目录/危险目标拒绝。父目录自身失效时标记 unavailable，恢复激活/焦点时重试建立。

切换先递增前端 activationEpoch 废止旧结果，原生原子替换唯一 watch handle；旧停止回执晚到只清理精确旧 handle，不能停止新绑定。窗口失焦仍保留当前一份，退出/无活动项释放；Quick Look 不接此服务。

## 2. 状态机和可靠提示

图 D03-11：更新协调状态机。

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Checking: 激活 建立绑定后首次核对
    Checking --> Ready: 快照与显示一致
    Ready --> Debouncing: 文件变化提示
    Debouncing --> Checking: 200毫秒或1秒上限
    Checking --> Preparing: 有合法新版本且干净
    Checking --> Conflict: 有草稿
    Checking --> Deferred: 保存或组合输入中
    Preparing --> Ready: 提交屏障通过
    Preparing --> Checking: 版本或绑定已变化
    Deferred --> Checking: 临界操作结束
    Conflict --> Checking: 用户确认加载磁盘
    Conflict --> Conflict: 保留草稿或新外部提示
    Checking --> Unavailable: 文件或监视不可用
    Unavailable --> Checking: 新事件 恢复焦点或重试
    Ready --> Idle: 切换或退出
    Preparing --> Idle: 切换或退出
    Conflict --> Idle: 切换或退出
```

事件 `quickfile:file-change` 仅唤醒。原生保留当前 handle、递增 sequence、最新 hint/监视状态；前端订阅完成后查询状态再强制探测，激活/恢复焦点/睡眠恢复同样查询。单个唤醒丢失不等于丢失原生状态，查询恢复时不扫描后台列表。

普通事件合并 200 ms，连续写 maxWait=1 s；绑定最多一个 probe/preparation 和一个 pending 标志。探测忙时新事件只推进序号，结束后若 pending 立即重新核对，避免无限排队。原生事件后端异常可降级到仅此文件的有界轮询，模式与实际时延明确诊断/测量，不伪报原生监视正常。

## 3. 稳定磁盘快照

1. 用 broker 内部保存的父目录能力和目标名打开普通文件，no-follow 校验；检查类型、大小和编码/页数等既有限制。
2. 捕获打开句柄和目录目标的文件身份、size、纳秒时间/状态；有界读取/计算摘要，结束后重查身份与版本。内容读取、摘要和候选基线来自同一份字节。
3. 读取中有变化则废止候选、合并重试；不能拼接多个版本，也不能将 size/mtime 相同视为内容一定相同。
4. 返回 opaque candidate/probeToken 和 diskRevision。定期/首次强制核对计算内容摘要；重复事件摘要相同且身份不变可不重建预览。
5. 候选字节允许为空；文件始终在写但解析暂不合法时保留旧有效预览并标旧，不把零字节本身当作错误。

PDF 按 100 MiB 上限有界读/摘要或验证 lease；成本独立测量，不能在主线程同步散列。hash 核对可能需要全量 IO，它是活动文件成本，不能扩散为全库轮询。

## 4. 准备、登记与提交

图 D03-12：干净文档的更新时序。

```mermaid
sequenceDiagram
    participant FS as 文件系统
    participant W as Rust WatchService
    participant C as 更新协调器
    participant T as TextSession
    participant B as BufferStore
    participant P as PreviewHost
    FS->>W: 写入或同路径替换
    W-->>C: 绑定和变化序号提示
    C->>C: 合并并捕获 BufferVersion
    C->>W: 探测稳定候选
    W-->>C: probeToken 和 diskRevision
    C->>T: 准备替换并保留候选基线
    T-->>C: PreparedReload
    C->>C: 重新核验绑定 保存状态 输入和最新版本
    C->>T: 必要时采用新登记并转移旧基线所有权
    T->>B: 同步 compare-and-replace
    B-->>T: 新 revision 和干净磁盘基线
    T->>T: 释放旧基线和旧编辑历史
    T->>P: 按新 revision 渲染并恢复锚点
    P-->>C: 同版本正文 大纲 诊断
```

在 TextSession 内增加带 guard/AbortSignal 的准备入口，并让提交受同文档生命周期通道管理，复用 BufferStore.prepareFromDisk/commitLifecycle 和 prepared 所有权回调。手动重载复用这条底层路径，差别在于触发原因与是否已有 discard grant。

同路径新文件要通过候选授权核对后才更新登记；新增 `adopt_document_probe`（见03与 M03-0契约（历史开发记录已归档））以operationId + expected WatchHandle + probeToken + diskRevision + observedSequence做CAS，原子返回新登记和转移旧编辑baseline owner，旧读lease仍按原所有权释放。登记更新与 JS buffer 交换之间有异步间隙，必须再次 matches(expectedBuffer)：若用户此时输入，保留草稿，通过现有 transfer/adopt 规则转移旧编辑基线 owner，但不把 baseVersion 改成外部新版本。

干净时换入新缓冲区、清旧撤销；dirty 时记录 observed disk revision 并提示，保留旧正文/撤销/编辑基线。用户确认放弃的 discard grant 精确绑定当时 BufferVersion；确认期间新输入使授权失效，必须重新取舍。

## 5. 保存竞争与原子替换冲突

图 D03-13：保存和外部更新的决策。

```mermaid
flowchart TD
    Change["检测磁盘版本变化"] --> Saving{"保存中或结果未确定"}
    Saving -->|是| Reconcile["等待或查询原保存结果 不换基线"]
    Reconcile --> Verify["重新核对磁盘字节和身份"]
    Saving -->|否| Verify
    Verify --> Own{"等于已确认自身保存"}
    Own -->|是| Merge["合并事件 保留保存后的新输入"]
    Own -->|否| Dirty{"当前有草稿"}
    Dirty -->|否| Reload["提交合法新版本"]
    Dirty -->|是| Keep["保留草稿及编辑基线"]
    Keep --> Decision{"用户动作"}
    Decision -->|加载磁盘| Discard["确认精确草稿版本后重读"]
    Decision -->|保留| Pending["维持外部变化状态"]
    Decision -->|明确覆盖| Grant["原生签发当前磁盘版本的一次授权"]
    Grant --> Save["保存时再次核验目标和版本"]
```

现有 SaveService 在 `disk.identity != baseline.identity` 时返回 FILE_REPLACED，甚至已有 overwrite grant 时也按旧 baseline 拒绝。这不足以实现 spec 中同路径替换后的显式覆盖，T03-027 必须调整：

- 普通文件且仍位于登记目标路径的身份变化，先产生 typed conflict，不能静默覆盖；目录/符号链接/权限变化仍失败。
- 用户明确覆盖后，grant 绑定 documentId、当前 registrationId、旧 baseVersion、**当前磁盘身份与内容版本**，单次消费；不能将旧编辑基线提升为新磁盘基线来假装无冲突。
- grant 有效时以授权的当前身份/版本作为 expected；提交前后重新 capture 和紧邻 rename 的核对都要匹配该 expected，外部再次替换/写入则重新冲突，不能套用上次授权。
- 有在途/uncertain 保存先 resolve/query；原登记失效不抹掉已 committed 终态。保存捕获后继续输入保持 dirty；自身保存事件只按已确认摘要合并，不设时间窗口忽略所有事件。

自动监视不签发覆盖授权。编辑基线转移、candidate 采用和显式覆盖分别测试，禁止为了支持原子替换而允许不可信路径写入。

## 6. PDF、阅读位置与诊断

PDF 使用独立 range lease/renderer generation，不调用文本 BufferStore。新 PDF 在 staging surface 完成首屏/页数/书签校验后交换，旧产物保持到成功提交，失败仍可读且标旧；旧 range 任务不能拼入新 PDF。页数减少夹取到末页，缩放保留。

文本记录源码选区/横向位置、语义锚点与展开状态；新文本位置失效时按邻近块/比例夹取。HTML 旧预览因解析失败保留时，版本滞后必须可见，不能将新源文与旧正文称为同步。

missing/unavailable/parse failure 进入已有诊断集合，按文档/错误去重，不反复弹框。恢复合法文件时干净文档自动恢复，dirty 文档继续保护。移除/切换释放候选/计时器/观察器；父目录仍有效时保留当前文件名监视以识别重建。

## 7. 验证矩阵与出口

T03-023–029 覆盖原生后端、可靠查询、候选租约、前端提交、保存冲突、PDF 和整链故障。至少测试：事件丢失后查询、same size/mtime、原子替换、A→B→A、IME、新输入晚于读取、保存 ACK 丢失、保存后外写、消失/重建、symlink/目录拒绝、句柄释放和 P95 更新预算。

AC03-20–32 必须有实际文件系统和安装版证据；模拟事件通过不能代替 watcher 工作，确定性的版本/内容保护也不能用概率性压力测试替代。

## 8. M03-0冻结的补充边界

- PDF旧range lease并非内容快照：仅比较size/mtime时可读到外部原位写的新字节。025/028必须使用同一份有界不可变候选字节为全部range提供数据，跨range/同size/恢复mtime回归不得拼页；不能用一次摘要后继续读可变fd冒充快照。
- 采用/释放都有operationId和结果查询；同ID同规范化payload重复返回原回执，同ID不同payload拒绝。候选30s、回执至少5min（原生单调时钟），有界容量满时拒绝新操作并可重试，不丢已提交结果来腾位。切换/取消释放未采用候选，已采用baseline必须由TextSession明确释放。
- 采用的登记CAS和旧baseline owner转移在同一原生临界段；登记成功后JS开始输入只保留草稿，继续使用旧baseVersion。丢ACK先查询get_document_probe_result；未知/过期不得猜测失败再回滚所有权。
- 现有transfer成功后重试BASE_EXPIRED由025/027修复为带operationId的幂等结果与get_text_baseline_transfer_result；查询不受新registration失效掩盖。无法恢复时阻止保存并重新核对所有权，不释放可能仍在使用的旧baseline。
- 029覆盖adopt/transfer/release丢ACK、TTL/容量、晚到释放、same-size/restored-mtime PDF及输入晚于登记CAS；M03-0原生探针仅复现限制，实际服务正确性仍待这些任务。
