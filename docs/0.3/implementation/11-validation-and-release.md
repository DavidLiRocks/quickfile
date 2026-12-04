# 11 验证与发布门禁

状态：验证计划，全部结果待执行。日期：2026-12-02。对应 AC03-01–66、PERF03-01–14；不将设计、源码存在或历史候选当作通过。

## 1. 证据分层

| 层 | 作用 | 不能代替 |
| --- | --- | --- |
| 纯函数/契约单元 | DTO、版本、CSS/图表策略、顺序索引、设置解析 | 真实浏览器/原生权限/视觉 |
| Worker/适配器集成 | 解析、图表、清理、版本提交和资源预算 | Swift/WK、Finder、安装注册 |
| 浏览器产品壳 | DOM、键盘、布局、虚拟列表、焦点、双栏、诊断 | 原生文件/系统菜单/真实 WK 性能 |
| Rust/Swift native | 迁移、监视、保存/冲突、设置、Quick Look bridge | 主应用完整视觉/跨候选性能 |
| 安装产品 | Finder、LaunchServices、实际 WK、文件事件、全屏、菜单、图标 | 其他 OS/未覆盖物理输入 |
| 性能/长稳 | 同一最终候选时间、RSS、句柄、规模、离线 | 功能正确性本身 |

每条证据记录 build/source SHA、fixture ID/SHA、executionId、环境和原始文件路径。失败/未验证保留。fixture 内容视为不可信数据，运行器不执行其脚本/命令或访问其外部链接。

## 2. 需求和验收追踪

| 范围 | AC | 主要测试/证据 |
| --- | --- | --- |
| 身份/迁移/icon | 01–06 | 新旧安装、故障注入、包 plist/签名/资产/LaunchServices receipt |
| 大纲/布局/模式 | 07–19 | unit + browser/installed 键盘、屏幕测量、旧比例升级 |
| watcher/重载/保存 | 20–32 | 真实 FS 原子替换/连续写/IME/uncertain/PDF/句柄 |
| Quick Look | 33–38、53 | Finder 空格、独立新 appex、权限/切换/三图/大纲 |
| 设置/主题/语言 | 39–49、38、48 | 菜单/全屏/14语言/RTL/主题/CAS/失败/IME |
| 完整/性能 | 50、60–66 | 最终包、规模/渲染/内存/压力/30min/宣传证据 |
| 原件兼容 | 51–55、61 | 三份固定 SHA、最小安全反例、主应用/Quick Look |
| 侧栏区域焦点 | 56–59、60 | 空白/容器/按钮/全序/虚拟行/排除上下文 |

AC03-51–55 必须使用原件 manifest；AC03-60–66 必须绑定性能报告中的同一候选。单元测试、单次解析或预览源码显示不足以满足对应 AC。

## 3. 预览回归门禁

每次修改 HTML parser/CSS/resource、Mermaid policy/runner、Markdown adapter、RendererHost、主题、Quick Look 或大纲时：

1. 运行 CSS/图表最小正向与危险反例，检查诊断码、source mapping、资源权限和 SVG 清理。
2. 读取固定 manifest，主应用默认预览、双栏、重载/自动更新、文尾、标题定位和释放；HTML 不执行原件脚本。
3. 运行 ChatKit 三 Mermaid 图和 Quick Look 独立宿主；图表必须实际可见/放大，源码降级不算通过。
4. 运行 TalkLite/Arm-Lite 完整视觉与大纲检查；记录长文、表格、代码、图片、CSS变量和窗口尺寸。
5. 保存截图/trace/诊断/时间；新错误与已知边界逐项分类。原件字节哈希变化阻断门禁并要求样本评审。

## 4. 文件监视与交互门禁

真实安装测试按 AC03-20–32：活动 A/B 后台、原地/rename/同 size/mtime、写入中改写、删除/重建、目录/symlink/权限、IME/dirty/save uncertain、睡眠/失焦/A→B→A。每个场景观测事件序列、registration/epoch、磁盘摘要、buffer revision、预览/大纲版本和资源释放。

侧栏区域焦点按 AC03-56–59：鼠标点击空白/标题，Tab 容器/按钮，上下/边界/跨组/无活动/虚拟回收；在编辑器、输入、菜单、拖动、分隔线和 RTL 中验证排除。检查每次激活只发一个 command，不把正文 focus 作为通过条件。

## 5. 性能运行手册

按 [09 设计](09-performance-and-scale.md) 和 [性能 spec](../../specs/0.3/performance.md)：

- 先冻结安装候选、fixture manifest、OS/设备/显示、采集版本；关闭 devtools。冷/热/缓存命中、首次引擎与已加载、浏览器壳与安装 WK 分列。
- 每个指标/格式/规模/入口至少20独立有效样本；保存全部 attempts，包含失败/timeout/cancel，报告 median/P95/max。P95 使用 nearest-rank 第19项；少于20标未验证。
- 起点为已确定意图/进程启动，终点验证目标 document/revision 的真实内容可读/交互；分别标 firstReadable、interactive、imagesReady、diagramsReady、fullParse、resourcesSettled。
- RSS 采用完整应用 coalition/等价归属，记录主进程/WebContent/GPU/worker；稳定期静置5秒后≥3样本，动作峰值单列。归属不完整不做“低于预算”结论。
- SCALE-1000：恢复、批量登记/取消、列表焦点/滚动/拖动、格式首次/热切换、外写、RSS/资源；SCALE-10000：恢复/滚动/操作/压力退化与可恢复性；30min 混合长稳保留顺序/草稿/可退出。
- 旧性能工具的 root/coalition 关联须核对实际 QuickFile 路径和出生时间，拒绝 preflight、legacy app、重复 PID 或跨候选拼接。采集器自身开销写入 receipt。

当前渲染门槛：依2026-12-04用户决定，与同版本浏览器在匹配内容/DOM/资源/工作集/负载下的时延、帧、峰值和idle曲线一致；旧纯渲染毫秒、120/300/450MiB和自身B的30秒硬判留历史，不要求优于浏览器。无匹配参照标未验，不自动通过。文件登记/恢复、选择反馈、更新、取消/容量与安全正确性和包体门槛继续执行；见当前设计（历史开发记录已归档）。

## 6. 发布流程

图 D03-23：最终候选门禁。

```mermaid
flowchart TD
    Source["冻结源和 lock"] --> Unit["契约和策略单元"]
    Unit --> Browser["浏览器产品回归"]
    Browser --> Native["Rust Swift 原生回归"]
    Native --> Build["同一 QuickFile 安装候选"]
    Build --> Fixtures["三份原件和 Quick Look"]
    Fixtures --> Scale["千文件 万文件 长稳性能"]
    Scale --> Artifact["包内资源 签名 注册 icon 许可"]
    Artifact --> Report["机器收据和人工发布报告"]
    Report --> Decision{"全部必须门禁均 passed"}
    Decision -->|是| Release["可进入发布与分发验证"]
    Decision -->|failed 或 unverified 或 blocked| Hold["保留未完成 阻断发布声明和分发通过"]
    Hold --> Repair
    Decision -->|证据不一致或缺失| Repair["回到所属阶段修复"]
    Repair --> Unit
```

必须门禁出现 failed、unverified 或 blocked 时，不得宣称0.3完成或对外分发通过；仅记录未完成并修复/补验，不能以“已披露限制”代替通过。全部必须门禁passed后方可进入发布；签名/公证/Gatekeeper分发条件仍须按实际方式满足。

同一安装候选必须贯穿 Fixtures/Scale/Artifact；不能用不同构建的成功项拼接。发布报告列 AC/F03/PERF 状态、环境、SHA、失败/未验证、风险、用户影响和回退步骤。图标、命名残留、包内 plist/协议/appex、资源/许可证/锁文件均取最终包实测。

签名/公证/Gatekeeper 若环境不可用，记录 unverified 并阻断声称分发通过；不把 ad-hoc 本机构建当对外信任。升级失败保留旧目录/包和迁移收据，支持回退/重试。

## 7. 结果归档结构

建议最终收据：

```text
artifacts/0.3.0/<candidate>/
  source-inputs.json
  build-receipt.json
  fixture-manifest.json
  acceptance-results.json
  performance/attempts.jsonl
  performance/report.json
  performance/rss.jsonl
  preview-regressions/
  quicklook/
  migration/
  screenshots-and-traces/
  licenses-and-assets.json
```

收据中的“passed”只允许由真实步骤写入；工具启动但没有实际操作/安装/完整采样时为 unverified。历史附件、旧候选和当前候选分目录，避免报告引用漂移。

## 8. 出口

T03-043–046 以本文件为执行手册。全部需求已拆为设计/任务/验证；现在仍是待实施计划。下一步应从 T03-001–004 开始冻结基线、契约、原件和测量环境，再按阶段图推进。
