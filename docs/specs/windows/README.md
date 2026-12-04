# QuickFile Windows x64 支持规格

2026-12-04 草案，基线为 [QuickFile 0.3.1](../0.3.1/README.md)（`9cdbb98`）。
Windows 用户需要能直接打开和编辑本地文档。该版本的 Tauri 构建、启动锁、
文件快照和保存依赖 macOS 或 Unix 接口，需逐项适配。

首批目标为 Windows 11 x64（`x86_64-pc-windows-msvc`）和本地 NTFS 卷。
先使桌面应用能构建、启动和阅读，再验收保存与恢复，最后交付 NSIS 安装包。
发布版本号待定。此处记录计划交付的行为，实际结果由候选包的验证记录给出。

| 文档 | 内容 |
| --- | --- |
| [行为要求](requirements.md) | 开发启动、文件读写、系统集成和发布范围 |
| [技术设计](architecture.md) | 平台构建、原生文件访问、启动和保存事务、系统打开 |
| [验收标准](acceptance.md) | 用例、执行入口、同包验证与发布条件 |
| [安装说明](installation.md) | Windows 安装、升级、卸载与构建回执 |
| [阶段 2 验证记录](stage-2-validation.md) | Windows NTFS 写回、活动文件监视和生产 WebView2 重启实测 |
| [阶段 3 验证记录](stage-3-validation.md) | NSIS 同包验收、Explorer 系统入口及本地与托管验证状态 |
| [阶段 3 评审复验](stage-3-review-validation.md) | 新候选、运行中安装保护、退出交接、便携版共存及预览诊断 |
| [阶段 3 预览复验](stage-3-preview-validation.md) | Windows 内置脚本加载故障、同包复测与体积核对 |
| [阶段 3 最终候选复验](stage-3-final-review-validation.md) | 最终包摘要、真实旧版升级、安装完成页、顺序交接及 IPC 回退 |
| [阶段 3 安装回滚与交接复验](stage-3-handoff-recheck.md) | 升级失败回滚、三批次交接及离线首个 PDF |
| [阶段 3 取消与系统入口复验](stage-3-cancel-scope-validation.md) | 最新候选、取消语义与真实 Windows Shell 路径 |

| 需求 | 交付行为 | 主要位置 |
| --- | --- | --- |
| FWIN-01 | Windows 原生开发启动和生产构建 | 行为 §1，技术 §1–2，验收 §1 |
| FWIN-02 | 打开本地文档并离线阅读 | 行为 §2，技术 §3–4，验收 §2 |
| FWIN-03 | 编辑、显式保存和冲突保护 | 行为 §3，技术 §4，验收 §3 |
| FWIN-04 | 核对活动文件的外部变化 | 行为 §4，技术 §4，验收 §3 |
| FWIN-05 | 恢复会话和设置，适配窗口操作 | 行为 §5，技术 §2、§5，验收 §1、§4 |
| FWIN-06 | 资源管理器打开、实例转发和外链 | 行为 §6，技术 §5，验收 §4 |
| FWIN-07 | NSIS 安装包、Windows CI 和同包发布 | 行为 §7，技术 §1、§6，验收 §5 |
| FWIN-08 | Apple Silicon DMG 与 Quick Look 回归 | 行为 §8，技术 §1–2、§6，验收 §5 |

Windows 上的阅读列表、文件类型、文档编辑、资源授权和容量边界均沿用项目现有定义。
本规格补充 Windows 的实现和验证要求。参见 [0.2 文件类型矩阵](../0.2/file-types.md)、
[0.3 产品规格](../0.3/product.md)和 [0.3.1 规格](../0.3.1/README.md)。
