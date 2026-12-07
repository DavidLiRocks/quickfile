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

首轮 VM 迁移、系统 Quick Look、拼音和性能数字对应 `4724d27`。发布验收需使用包含体验优化的同一正式候选包重新核对这些场景及公开更新通道。 [正式发布任务](https://github.com/DavidLiRocks/quickfile/issues/17)

## 最近生成的文件

2026-12-07，PR #56 合入 `codex/0.4-integration`。原始功能提交为 `7c1ddc3`，冲突处理和按需加载原生客户端的提交为 `0d41fd0`，合并提交为 `45ae344`。 [PR #56](https://github.com/DavidLiRocks/quickfile/pull/56) · [合并提交](https://github.com/DavidLiRocks/quickfile/commit/45ae3447a268eb5cd62d90db5c4c9ecd10a20a51)

| 测试层 | 验证结果 |
| --- | --- |
| 集成构建与单测 | `npm run check` 通过，含 1,134 项 Vitest 和 176 项 Node 检查。Rust 283 项通过、3 项跳过，覆盖目录记忆、排序、50 条上限及过期候选。本机前端构建通过，首屏 JavaScript 为 204,664 / 204,800 B gzip。macOS CI 对相同 SHA-256 的首屏文件测得 204,927 B，超出门槛 127 B。 [合并提交 CI](https://github.com/DavidLiRocks/quickfile/actions/runs/47786372728) · [文档 PR CI](https://github.com/DavidLiRocks/quickfile/actions/runs/47789000096) |
| 集成浏览器 | Chromium 和 WebKit 各通过 6 项相关用例，覆盖最近文件选择、取消后焦点、选取器回退及阅读列表搜索入口。浏览器使用模拟原生传输。`shell.spec.ts` 另有 18 项失败，同一组用例在合并前的集成基线 `2204e80` 复现 |
| 原生桌面 | PR 作者在合并前报告了原生目录选择、创建时间排序、Markdown 和 HTML 预览及系统文件选取器回退的冒烟验证。合并后，本机 ad-hoc 签名的 0.4.0 安装包通过应用与扩展验签、Quick Look 注册回读和应用启动检查。正式候选的完整交互验收及端到端打开时延仍待测量 |

后续安装候选按 AC040-23–26 逐项留存产品证据。 [最近生成验收项](../../specs/0.4.0/acceptance.md#5-打开最近生成的文件)
