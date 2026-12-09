# 08 集成与发布验收记录

## 版本和追踪

0.4.0 按设置基础、更新、文件类型绑定、阅读列表搜索、最近生成的文件、验证工具和集成拆分工作。功能与 review 修复的提交及状态见集成 PR 和里程碑。 [PR #18](https://github.com/DavidLiRocks/quickfile/pull/18) · [0.4.0 里程碑](https://github.com/DavidLiRocks/quickfile/milestone/1)

| 范围 | 独立复审及系统证据 |
| --- | --- |
| 更新 | PR #29 和 #42 验证签名、退出、回滚、Finder 转交、偏好竞争和更新后扩展。隔离 WKWebView 从 `6aeb940` 生成测试签名 0.4.0 与 0.4.1。安装目录只读时草稿和磁盘原文保留，取消退出也保留草稿。保存后重启到 0.4.1 并恢复会话。安装 app 和扩展哈希与候选相同，临时安装位置读回一条 0.4.1 扩展记录。 [功能记录](https://github.com/DavidLiRocks/quickfile/issues/13) |
| DMG 迁移和 Quick Look | 公共 0.3.1 更新至 `6aeb940` 的 0.4.0 DMG，实际路径为 `/Applications/QuickFile.app`。保留 3 个文档、2 个固定项、PDF 第 2 页和偏好，实看 .md/.markdown 的系统面板截图中有各自的标题、正文和表格。安装期间记录了 4 个由 QuickFile 处理的类型的临时回读，首次启动后回到原值，其他应用的回读始终相同。 [虚拟机报告](https://github.com/DavidLiRocks/quickfile/actions/runs/47752765796) |
| 设置文件类型与 Finder | 上述 VirtualMac2,1 / macOS 15.8.2，从实际设置将 PDF、JSON 分别切换到 Preview、Xcode，再切回 QuickFile。系统读回了四次新值。随后 Finder 的 ⌘O 冷启动 QuickFile 并打开两份合成文件，另外 14 种类型的默认值及原阅读项顺序保持一致。同一最终 0.4.0 DMG 也通过上述迁移、两种 Markdown 和 Finder 改绑的复跑。两次报告均未出现独立系统确认弹窗。授权取消、迟到回调、同类型和多安装目录由平台测试覆盖。 [最终 DMG 的 Finder 与 Quick Look](https://github.com/DavidLiRocks/quickfile/actions/runs/47754572835) |
| 检索 | 逐文件语义、中文组合输入事件、原列表组序和 native 释放由浏览器及 Rust 回归覆盖。优化 WKWebView 的性能与已安装包的 AX 批次分别记录。最终 DMG 的真实系统简体拼音确认了候选期间保持原列表、上屏后才过滤和清空恢复。 [检索证据](reading-list-search-evidence.md) |
| 基线回归 | 现行的原始文档发布检查通过。更旧的 M0 预检在当前 Chromium 和 WebKit 上对 0.4 候选及主分支 `4ba476f` 均为 10 通过、14 失败。 [基线缺陷 #46](https://github.com/DavidLiRocks/quickfile/issues/46) |

## 首轮集成候选

产品提交为 `4724d27ea7ee04891df2621fcb04f557cd17dd15`。本机通过 TypeScript、ESLint、1,130 项 Vitest、176 项 Node、274 项 Rust（3 项可选探针跳过）、两种浏览器各 14 项的设置退出、8 项原始预览回归及 25 项 Quick Look 浏览器检查。macOS 15 runner 的首屏为 204,409 / 204,800 B gzip，测试签名 DMG 为 20,156,545 B。验包核对 DMG、独立 app、版本绑定的更新归档及 30 个文件。 [构建、验包与安装检索](https://github.com/DavidLiRocks/quickfile/actions/runs/47752930299)

测试签名 DMG 的 SHA-256 为 `e81de41929d144bb5ef7acc76a8eb3774b6ee3323e4bbb050e1cec1e1da5f11e`。可重跑的 macOS VM 工作流与聚焦 AX 采集器保存在独立验收分支。 [VM 工作流](https://github.com/DavidLiRocks/quickfile/blob/d81e90c094b324f8a6407853e36eae3e20b729a3/.github/workflows/isolated-macos-acceptance.yml) · [AX 采集](https://github.com/DavidLiRocks/quickfile/blob/d81e90c094b324f8a6407853e36eae3e20b729a3/tests/acceptance-04/SearchObserver.swift)

检索中最慢的纯文本全量和混合全量 AX P95 分别为 1.05 秒和 2.31 秒，其他指标及统计边界见检索证据。 [同包结果](reading-list-search-evidence.md#已安装的兼容候选)

测试更新密钥只签发隔离候选。Apple 应用包为 ad-hoc 签名。稳定 GitHub Release 所需的生产更新签名密钥、公开资产和公开地址的最终核对由 #17 跟踪。 [发布验收](https://github.com/DavidLiRocks/quickfile/issues/17)

## 本机体验优化

本机安装的体验候选采用产品提交 `83d013c`，包含设置布局及配色、文件绑定筛选、About、更新浮层与更新偏好默认值的后续改动。测试签名 DMG 安装后核对了应用签名、运行版本和 Finder 默认应用。 [体验优化跟踪](https://github.com/DavidLiRocks/quickfile/issues/51)

| 范围 | 验证结果 |
| --- | --- |
| 设置及绑定 | Chromium 和 WebKit 各通过 10 项文件绑定用例，覆盖实用候选筛选、当前应用预选、刷新、焦点和待确认状态。本机回读同一安装版显示 9 行，Markdown 位于首行 |
| 更新 | Chromium 和 WebKit 各通过 14 项设置退出及更新场景，覆盖安装版本和目标版本、关闭自动更新后的重读与写入确认。Rust 通过 274 项检查，跳过 3 项可选探针，覆盖缺少偏好、已保存的关闭选择及写入恢复。本机已安装版本显示自动更新开启 |
| About 与渲染 | 已安装应用的原生 About 暴露 GitHub 地址与可点击链接。主应用链接系统 WebKit，主窗口有嵌入式 Web Area。Quick Look 扩展链接系统 WebKit 和 PDFKit |

首轮 VM 迁移、系统 Quick Look、拼音和性能数字对应各自的历史候选。正式发布需对同一最终候选复核这些场景及公开更新通道。 [正式发布任务](https://github.com/DavidLiRocks/quickfile/issues/17)

## 集成修复索引

| 范围 | 修复与追踪 |
| --- | --- |
| 发布验包 | 兼容旧安装回执，拒绝错误清单、归档布局及同路径旧扩展回执。隔离环境检查失败即停止，调用 CI 配置的 Cargo。 [#20](https://github.com/DavidLiRocks/quickfile/issues/20) · [#24](https://github.com/DavidLiRocks/quickfile/issues/24) · [#25](https://github.com/DavidLiRocks/quickfile/issues/25) · [#28](https://github.com/DavidLiRocks/quickfile/issues/28) · [#44](https://github.com/DavidLiRocks/quickfile/issues/44) |
| 更新生命周期 | 修复自动偏好写入阻塞时的退出、更新延期后的草稿恢复、安装许可与下载代次、并发替换回滚和迟到 Finder 打开事件。提示覆盖 14 种界面语言。 [PR #29](https://github.com/DavidLiRocks/quickfile/pull/29) · [PR #42](https://github.com/DavidLiRocks/quickfile/pull/42) · [#33](https://github.com/DavidLiRocks/quickfile/issues/33) |
| 文件关联和 Quick Look | 保留待回读请求和之前的默认应用，过滤系统类型冲突，修复相同安装路径下的新扩展注册重试。 [#26](https://github.com/DavidLiRocks/quickfile/issues/26) · [#27](https://github.com/DavidLiRocks/quickfile/issues/27) · [PR #47](https://github.com/DavidLiRocks/quickfile/pull/47) |
| 搜索、阅读和首屏 | 排除输入前已显示的性能采样，连续输入时优先当前视口，普通文本队列独立于 PDF，方向键同步焦点。修复重新选择文件的注册归属、macOS 15 PDF 兼容及首屏体积余量。 [#21](https://github.com/DavidLiRocks/quickfile/issues/21) · [#38](https://github.com/DavidLiRocks/quickfile/issues/38) · [#39](https://github.com/DavidLiRocks/quickfile/issues/39) · [#40](https://github.com/DavidLiRocks/quickfile/issues/40) · [PR #43](https://github.com/DavidLiRocks/quickfile/pull/43) · [PR #48](https://github.com/DavidLiRocks/quickfile/pull/48) · [PR #50](https://github.com/DavidLiRocks/quickfile/pull/50) |
| 本地 HTML 与 Markdown Quick Look | `.htm` 有原生注册和打包回归，内联脚本有系统 WKWebView 验证。Markdown 大纲已实测平滑滚动，点击前仍观察到宿主派发延迟。受限图像的目录授权在隔离 Finder 扩展中验证。 [PR #8](https://github.com/DavidLiRocks/quickfile/pull/8) · [PR #9](https://github.com/DavidLiRocks/quickfile/pull/9) · [PR #10](https://github.com/DavidLiRocks/quickfile/pull/10) · [PR #11](https://github.com/DavidLiRocks/quickfile/pull/11) |
| 本机设置和窗口 | 验证本机设置、About 和渲染宿主。将文件监视计时和描述符测试移到独立子进程。普通窗口在本机首次打开及两次重启时核对，外接屏回退由几何测试和隔离安装的屏外坐标场景覆盖。 [PR #52](https://github.com/DavidLiRocks/quickfile/pull/52) · [PR #55](https://github.com/DavidLiRocks/quickfile/pull/55) |

## Beta 与之后的主分支

- `v0.4.0-beta` 指向 `8ffc6df`。以 PR #60 的本机安装验收为据，退出应用后新建、复制的 HTML 继续按目录规则用 QuickFile 打开，切回 System 后恢复原文件和副本的先前关联。HTTP 和 HTTPS 默认处理程序仍为 Safari。PR #59 曾合入后被 `181cca7` 回退，Beta 的 HTML 关联行为以 PR #60 为准。 [Beta](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.0-beta) · [PR #60](https://github.com/DavidLiRocks/quickfile/pull/60)
- Beta 之后的 PR #62 增加触控板 PDF 缩放。macOS arm64 本机安装通过，用户在 `4423828` 上确认交互；两个浏览器共通过 24 项 PDF 测试，并在简体中文界面核对 4 项搜索和阅读布局检查。 [PR #62](https://github.com/DavidLiRocks/quickfile/pull/62)

## 最近生成的文件

2026-12-07，PR #56 合入 `codex/0.4-integration`。原始功能提交为 `7c1ddc3`，冲突处理和按需加载原生客户端的提交为 `0d41fd0`，合并提交为 `45ae344`。 [PR #56](https://github.com/DavidLiRocks/quickfile/pull/56) · [合并提交](https://github.com/DavidLiRocks/quickfile/commit/45ae3447a268eb5cd62d90db5c4c9ecd10a20a51)

| 测试层 | 验证结果 |
| --- | --- |
| 集成构建与单测 | `npm run check` 通过，含 1,134 项 Vitest 和 176 项 Node 检查。Rust 283 项通过、3 项跳过，覆盖目录记忆、排序、50 条上限及过期候选。本机前端构建通过，首屏 JavaScript 为 204,664 / 204,800 B gzip。macOS CI 对相同 SHA-256 的首屏文件测得 204,927 B，超出门槛 127 B。 [合并提交 CI](https://github.com/DavidLiRocks/quickfile/actions/runs/47786372728) · [文档 PR CI](https://github.com/DavidLiRocks/quickfile/actions/runs/47789000096) |
| 集成浏览器 | Chromium 和 WebKit 各通过 6 项相关用例，覆盖最近文件选择、取消后焦点、选取器回退及阅读列表搜索入口。浏览器使用模拟原生传输。`shell.spec.ts` 另有 18 项失败，同一组用例在合并前的集成基线 `2204e80` 复现 |
| 原生桌面 | PR 作者在合并前报告了原生目录选择、创建时间排序、Markdown 和 HTML 预览及系统文件选取器回退的冒烟验证。合并后，本机 ad-hoc 签名的 0.4.0 安装包通过应用与扩展验签、Quick Look 注册回读和应用启动检查。正式候选的完整交互验收及端到端打开时延仍待测量 |

2026-12-08，PR #58 合入主分支 `b0246b8`，将最近生成扩展为多目录、90 项，并加入 PDF、监控文件夹设置及对话框内的路径打开。主分支前端和 macOS CI 通过。最终安装候选按 AC040-23–27 留存证据。 [PR #58](https://github.com/DavidLiRocks/quickfile/pull/58) · [主分支 CI](https://github.com/DavidLiRocks/quickfile/actions/runs/48020574520) · [验收项](../../specs/0.4.0/acceptance.md#5-打开最近生成的文件)

## 文件缺失与监控文件夹引导候选

PR #64 在 `06c835c` 本机构建并安装，确认应用签名、安装后二进制匹配及主窗口启动。验证记录覆盖原生缺失错误、文件监视、会话恢复、原位替换、草稿保护、空目录引导及英文标题大小写。相关 Chromium 和 WebKit 用例共 56 项，使用模拟原生接口；本机 Rust 检查 293 项通过，跳过 3 项可选探针。

本机首屏为 204,707 / 204,800 B gzip。相同版本的 PR macOS CI 测得 204,987 B，超过门槛 187 B，在运行该工作流后续 Rust 和预览检查前停止。前端 CI 通过。PR #64 后续已合入。正式候选的同包验收和稳定通道记录见下文。 [PR #64](https://github.com/DavidLiRocks/quickfile/pull/64) · [macOS CI](https://github.com/DavidLiRocks/quickfile/actions/runs/48038166503/job/147380201180) · [#17](https://github.com/DavidLiRocks/quickfile/issues/17)

## 0.4.0 正式签名候选

正式候选基于 `5622f5ec2d05033c8b362d3b58d6fb55e03e4297`。构建回执的 458 个源码输入逐项与该提交匹配。主分支前端和 macOS CI 通过，正式包原始文档预览检查通过。 [主分支 CI](https://github.com/DavidLiRocks/quickfile/actions/runs/48201974924)

| 范围 | 验证结果 |
| --- | --- |
| Developer ID 与 Apple 公证 | DMG 附带并通过 Apple 公证票据校验。Gatekeeper 接受 DMG 与取出的应用。DMG 为 20,281,908 B，SHA-256 为 `431d46fc0a4d9546972d0bf75f978749e5ed47be7960ce1e8bdedd3c81dc9cdd`。 |
| Tauri 更新 | 主程序含生产公钥和 GitHub 稳定端点。验证版本绑定到 0.4.0 的归档签名、清单、版本专属 URL 和最低 macOS 版本。DMG、独立应用和更新归档中的 33 个文件逐项匹配。 |
| 构建预算 | 首屏 JavaScript 203,172 / 204,800 B gzip。DMG 大小在 25 MiB 门槛内。 |
| 安装迁移和 Finder | macOS 15.8.2 隔离机从公开 0.3.1 原路径升级，保留 3 个文档、2 个固定项、PDF 第 2 页、偏好和 16 种默认应用读回。系统 Quick Look 显示两种 Markdown 的正文和表格。PDF 和 JSON 从设置切换到 Preview 和 Xcode，再切回 QuickFile 并从 Finder 冷启动打开。 [安装和 Finder](https://github.com/DavidLiRocks/quickfile/actions/runs/48214107012/job/147997487894) |
| 简体拼音 | 用系统输入法实测，候选显示期间保持原列表，提交“季度”后只保留预期项，清空后恢复原列表。 [拼音](https://github.com/DavidLiRocks/quickfile/actions/runs/48214107012/job/147997487485) |
| 已安装版检索 | 千条目纯文本和 950 文本加 50 PDF 共 9 场景，各 20 轮，全部达到精确终态计数。聚焦 AX 读回的最慢场景 P95 为输入 53 ms、清空 70 ms、首路径 402 ms、首正文 494 ms、首次 PDF 689 ms。纯文本和混合库的最慢全量终态 P95 分别为 1.06 s 和 2.40 s。 [纯文本](https://github.com/DavidLiRocks/quickfile/actions/runs/48214107012/job/147997487543) · [混合库](https://github.com/DavidLiRocks/quickfile/actions/runs/48214107012/job/147997487542) |

首轮使用整栏的 AX 采样记录了最高 135 ms 的清空上界。第二轮用相同 DMG 在输入和清空端点读取搜索标题与对照行，并在首轮样本保留整栏见证。计时覆盖实际键盘事件到 AX 读回。 [首轮原始数据](https://github.com/DavidLiRocks/quickfile/actions/runs/48213372770) · [聚焦采样和复跑](https://github.com/DavidLiRocks/quickfile/actions/runs/48214107012)

`v0.4.0` 指向上述验收源码。先从公开版本地址下载五项资产并与候选逐字节比较，再设为 Latest，从稳定地址匿名下载清单和签名归档。两次均验证了 Tauri 版本签名、DMG 校验和，以及归档和 DMG 中的 33 个应用文件。 [正式 Release](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.4.0) · [稳定清单](https://github.com/DavidLiRocks/quickfile/releases/latest/download/latest.json)
