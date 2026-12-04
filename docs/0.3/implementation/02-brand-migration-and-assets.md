# 02 更名、数据迁移与品牌资产

状态：目标设计；M03-B 当前实现和验证见 实施记录（历史开发记录已归档）及迁移与恢复（历史开发记录已归档），不代替最终安装验收。依据：[品牌规格](../../specs/0.3/branding.md)。覆盖 F03-01、F03-02，关联 AC03-01–06。

## 1. 更名事务的范围

| 类别 | 新标识 | 必须一起修改 |
| --- | --- | --- |
| npm/Cargo/进程 | `quickfile` / `QuickFile` | manifest、lock、binary、窗口/菜单/网页 title、测试路径 |
| 主 bundle | `dev.quickfile.reader` | Tauri 全部配置、系统注册、日志、数据根 |
| 扩展 | `QuickFileQuickLook`、`dev.quickfile.reader.quicklook.markdown` | appex/executable/module/principal class、宿主嵌入、构建审计 |
| 协议与 IPC | `qf-html`、`qf-quicklook`、`quickfile:` | Rust 注册、Swift handler、TS 订阅、CSP/导航/源校验 |
| 内部命名 | `qf-` / `qf_`、`quickFile…`、`QUICKFILE_…` | CSS/DOM/data 属性、worker/frame 消息、观察器、环境变量 |
| 发布 | `QuickFile.app`、0.3.0 产物 | DMG/卷名、收据/安装校验、版本与签名 |

先制作逐命中清单，再按调用链替换，最后扫描活动源码、脚本、测试及包内资源。旧名例外使用确切路径/理由清单，限迁移兼容、升级说明、历史证据和第三方/用户内容；不对整个生产目录设置排除。

不改公开文件 UTI、不批量替换用户报告原件。按最新用户要求，安装流程为md/markdown/pdf设置默认打开并读回；以后不重复抢回用户后来更改的默认。仓库托管名/remote 调整另记平台结果；本目录设计不移动当前工作目录。

## 2. 数据格式和身份

现有 `Broker::identity(path)` 使用 salt 和规范化路径散列，逻辑 documentId 不包含 inode；因此同路径原子替换可保留文档身份，但登记/读写版本必须重新验证。迁移需成组保留 `identity-salt-v1` 和合法 `session-v2.json`，不能只复制会话后生成新 salt。

旧目录由平台应用目录解析器加已知旧 bundle ID 计算；不接受前端传入任意迁移路径。原件和备份只读保留，运行时 token/registrationId 不复制，恢复时重新授权。

旧 v1 会话先通过现有受校验迁移得到 v2；v2 不因更名改 schema。旧分栏比例不导入，新设置以 `theme=auto`、`locale=auto`、`split=minimum` 初始化。草稿没有旧版崩溃持久化能力，升级前需旧应用正常退出处理。

## 3. 可恢复的多文件提交

多个文件的 rename 不能声称是一个文件系统原子事务。采用启动期迁移日志与就绪标记控制可见性：

1. 独占新应用启动数据锁。若有本次迁移日志，先恢复日志，再判断新会话是否已有权威状态，防止把半提交文件误认作已有新用户数据。
2. 新根已有有效用户初始化记录/会话且无待恢复日志时直接使用；空列表也是有效状态，不从旧目录回灌。
3. 对候选旧会话、salt 和备份取校验快照；全部验证通过后写 `migration-v1.json`，记录 transactionId、源摘要、staging 文件、目标摘要和阶段，不记录正文。
4. staging 写入/同步后按 salt → session → settings 顺序发布各文件；正式读取服务此时仍未开放。每步更新日志，使用 create-new/已知摘要防止覆盖独立新状态。
5. 最后原子写 `initialization-v1.json`，含来源和已提交文件摘要，作为整组可用的提交点；完成后开放 SessionStore/SettingsStore 并清理 staging，保留迁移收据。
6. 中断后按日志/摘要重试未完成步骤；目标与预期不一致则停止自动恢复并保留所有版本，进入诊断/人工取舍。任何失败不预写成功标记。

图 D03-04：启动迁移状态机。

```mermaid
stateDiagram-v2
    [*] --> Inspect
    Inspect --> Resume: 有迁移日志
    Inspect --> Ready: 已有有效新状态
    Inspect --> Validate: 新状态未初始化
    Validate --> Stage: 旧数据合法
    Validate --> Fresh: 没有旧数据
    Validate --> NeedsChoice: 旧数据损坏或不可用
    Stage --> Publish
    Publish --> CommitMarker
    CommitMarker --> Ready
    Resume --> Publish: 摘要一致且可恢复
    Resume --> NeedsChoice: 目标发生独立变化
    NeedsChoice --> Validate: 重试
    NeedsChoice --> Fresh: 明确开始新会话
    Fresh --> CommitMarker
    Ready --> [*]
```

未知未来 schema 保留字节，不覆盖；新会话已有数据时重试迁移必须明确选择，不能静默合并。升级失败回退旧程序时只使用保留的旧目录，不将 0.3 新写状态倒灌给 0.2。若旧程序仍运行，提示正常退出后重试，不杀进程/复制变化中的唯一会话。

## 4. 系统注册与扩展

更换 bundle ID 不保证 LaunchServices 自动迁移默认应用。验证记录要包括旧 provider 的状态、新 app/appex 路径、principal class、版本、签名和 Finder 实际使用者；构建/备份可启动副本按既有可恢复归档方式排除干扰。

应用不自动删除旧 app、不清用户旧数据、不全局清理系统缓存。升级说明先处理旧草稿/退出，再安装新 app、核对迁移；用户可选择 QuickFile 为默认，之后冷/热双击、打开方式和 Dock 拖入必须可用。

## 5. 新 icon 生成与资产链

图 D03-05：从设计到安装验收。

```mermaid
flowchart LR
    Brief["用户提供的 QuickFile 品牌定稿"] --> Candidates["选择应用 简化图标 Logo 与 Banner"]
    Candidates --> Master["原件校验和 1024 PNG 母版"]
    Master --> Sizes["小尺寸简化与完整 iconset"]
    Sizes --> Assets["PNG ICNS ICO 和前端资源"]
    Assets --> Bundle["构建包资源与 SHA 清单"]
    Bundle --> Install["安装后 Dock Finder 关于核对"]
```

当前素材来自用户提供的完整设计包。保留原件、来源哈希、选择理由、母版与小尺寸输出，
通过 `scripts/brand-assets.py` 再生成；本次不调用图像生成服务或记录未执行的 prompt。

资产覆盖规格要求的 16–512 pt @1x/@2x、32/128/256 PNG、icns/ico，以及仍发布的其他平台资产；采用固定转换命令和资产 SHA 清单。生成失败保留待交付状态。关于/网页/打包配置全部引用定稿，文件类型 icon 不混为应用品牌 icon。

## 6. 验证与回退

迁移故障注入覆盖每个发布步骤断电/写失败、源消失、目标已有状态、未来 schema、重复运行和 salt 不匹配。包标识验证包含所有测试/预检配置；协议与事件执行实际请求验证，不能仅靠文本扫描。

T03-005–010 的产物是命中清单、迁移夹具/收据、实际新 icon 和可安装包；只有 T03-044 的最终安装检查才能确认用户系统中的新身份，历史候选不复用为通过。


## 7. M03-B 实现对照

T03-005–007 的稳定更名 checkpoint 已独立 review 接受，见 handoff（历史开发记录已归档）。迁移实现落在 `migration.rs` / `migration_fs.rs` / `migration_records.rs` 与 main 启动门禁；纯会话验证入口签名由 M03-B 抽取、M03-1 保持。恢复选择使用先持久化的受限原生入口，支持重试/明确新会话/退出；完整内部记录、只读旧根、create-new 发布和故障测试见 迁移说明（历史开发记录已归档）。新设置的完整持久化服务/布局接入由 033/022 接续。

T03-010 的旧 user_deferred 状态已由 2026-12-04 用户提供的成套品牌素材替代。
当前以保留原始 PNG/ICO、透明边界归一化、Tauri 多尺寸转换为资产链；应用、扩展、
前端标识与文档已引用新稿，详见[品牌说明](../../branding.md)。这是用户提供的视觉定稿，
不再需要图像生成 API。资源与组件检查不代替新安装包的 Dock/Finder 显示验证。
