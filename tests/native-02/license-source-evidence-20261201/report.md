# Cargo 缺失许可证原文：最终采集与校验报告

日期：2026-12-01（Asia/Shanghai）。本分工采集 Rust/cargo 侧原文，未修改 scripts/licenses.mjs、native/source/package。发布构建读取本地 supplement，无须联网。本报告步骤只写 tests 证据，不再改 scripts 或启动应用。

## 交付与冻结

- scripts/license-fallbacks/cargo/manifest.json：18 个精确 package/version，9 份复用原文，总计 33,962 字节。
- 每项 package.sourceCommit 与 registry 对应 .cargo_vcs_info.json 的 git.sha1 完全一致；全部文件 SHA-256 匹配且非空，没有把版本 tag 当作 SHA。
- 只读确认 9 份原文和 manifest 均与初次归档提交 584d506 字节一致。最终 provenance 提交及各原文摘要见 frozen-input-check.json；cargo fallback 工作区已确认无未提交差异。
- root 已告知 node scripts/licenses.mjs 全量 440 项 notice / empty 0，并严格通过 cargo commit 与 fallback 哈希校验。本线程没有重跑会写产物的聚合器，也不冒称由本线程执行该全量检查。
- 最后一轮补充 provenance/validation 曾在 release 期间改变生产输入清单，守卫按预期拒绝交付，root 保留了该日志。root 随后提交最终 provenance，并将 validation 移到 tests/native-02/product-evidence/license-fallbacks/validation.json；本报告只读取这些已归档记录。未将该次守卫拒绝记成发布通过。

## 原文来源的关键例外

**objc2 系列**：5 个不同发布 commit 的根 LICENSE.md 都指向同一 policy git blob 540ae4c81adb5f64a9f61e222b688880da24300e。该文只有许可说明/链接，不单独充当 MIT 全文。保留该 policy，并选择其允许的 MIT 许可选项，使用同一上游仓库的真实历史 LICENSE.txt：commit 757cd841d0293341dbefd9b99d7548dec244ffde，原文版权为 Steven Sheldon，没有填造作者或年份。API 历史记录逐一验证该 commit 是 5 个发布 commit 共同许可历史中的真实父提交；cfb199226661ec6e4939fcd7cd7531b3c5453076 明确移除原 LICENSE.txt 并新增 policy。下载全文 git blob e9ab3babc0d8602b83dccde8a462f8f3dc1e52ad 与被移除文件一致。manifest 顶层始终绑定各 crate 的准确发布 commit，历史全文另有明确 file.sourceCommit/sourceUrl。

**UNIC**：unic-ucd-ident 的真实发布 commit 不同于其余 4 项，逐项绑定，不复用错误版本身份。两提交的 LICENSE-MIT/LICENSE-APACHE/COPYRIGHT.md/AUTHORS 原文字节已验证相同，只保存一组原文并保留各包的实际 sourceUrl/sourceCommit。

**selectors**：精确提交 635e1a19d02960588a00e189bd4bd5bdb150ec3d 的完整非截断树无 MPL 全文，未误用同仓库其他组件的 MIT/Apache 许可证。该提交 selectors/lib.rs 与 registry 发布源码逐字节相同，其开头原始声明明确引用 https://mozilla.org/MPL/2.0/。保留该未改写声明及其精确源 URL/摘要，另取被明确引用的 Mozilla 官方完整 MPL 2.0 原文 https://www.mozilla.org/media/MPL/2.0/index.txt（16,726 字节，含 Exhibit A/B），没有使用无归属 SPDX 模板。

**alloc-stdlib**：保存准确发布 commit 仓库根 LICENSE，原有 Dropbox 版权、三项 BSD 条件及免责声明保持原样。

## 校验过程与实际失败记录

validation-snapshot.json 是 root 迁移后验证记录的副本，记录 18 项逐项 VCS/hash 检查。provenance-snapshot.json 记录真实源 URL、下载响应、原始字节摘要、git blob 校验、本地发布源码比对与 API 历史验证。最终原文下载全部成功，无未解决下载失败。

曾有一次历史校验断言过严：假定刚新增的 LICENSE.md blob 等于后来 policy 的当前 blob。API 实际显示初始为 9de93213964bc863a1cd8ab876fc067596426995，后来为 540ae4c81adb5f64a9f61e222b688880da24300e；该失败与修正已记录为 validationAttempts，不涉及许可证字节、package commit 或 SHA-256 不匹配。最终分别验证真实全文的删除/父提交关系和各发布 commit 的当前 policy 原文。

## 精确包绑定

| Package | Version | registry git.sha1 | 原文/声明文件数 |
| --- | --- | --- | --- |
| alloc-stdlib | 0.2.4 | `ae42d22078b98549e987d2f03d12df7b984fde47` | 1 |
| block2 | 0.6.2 | `b4167b582b2f75f9a1be75495c41b765344fd03c` | 2 |
| dispatch2 | 0.3.1 | `8852b424193ca41602281b3d7540d7c8ed51e49a` | 2 |
| objc2 | 0.6.5 | `d7d2fa23ceaa5e6096c923b081040e5d81b3b9df` | 2 |
| objc2-app-kit | 0.3.2 | `7b1abfd750a2cacaea71d6a56ecfb83cb7de560b` | 2 |
| objc2-core-foundation | 0.3.2 | `7b1abfd750a2cacaea71d6a56ecfb83cb7de560b` | 2 |
| objc2-core-graphics | 0.3.2 | `7b1abfd750a2cacaea71d6a56ecfb83cb7de560b` | 2 |
| objc2-encode | 4.1.0 | `8d214f5477365ffcbcbb7de058c86ed9a518efb7` | 2 |
| objc2-exception-helper | 0.1.1 | `8d214f5477365ffcbcbb7de058c86ed9a518efb7` | 2 |
| objc2-foundation | 0.3.2 | `7b1abfd750a2cacaea71d6a56ecfb83cb7de560b` | 2 |
| objc2-io-surface | 0.3.2 | `7b1abfd750a2cacaea71d6a56ecfb83cb7de560b` | 2 |
| objc2-web-kit | 0.3.2 | `7b1abfd750a2cacaea71d6a56ecfb83cb7de560b` | 2 |
| selectors | 0.36.1 | `635e1a19d02960588a00e189bd4bd5bdb150ec3d` | 2 |
| unic-char-property | 0.9.0 | `5878605364af97a3358368a6eaef02104af2e016` | 4 |
| unic-char-range | 0.9.0 | `5878605364af97a3358368a6eaef02104af2e016` | 4 |
| unic-common | 0.9.0 | `5878605364af97a3358368a6eaef02104af2e016` | 4 |
| unic-ucd-ident | 0.9.0 | `8a6ce83063d90b91ae2ce59eddb803edd393fca9` | 4 |
| unic-ucd-version | 0.9.0 | `5878605364af97a3358368a6eaef02104af2e016` | 4 |

## 锁屏诊断附件

已归档的只读系统快照位于 tests/native-02/product-evidence/visibility-diagnostic-20261201/。实际观测为 2026-12-01 13:26:35 +08:00：锁屏、前台 loginwindow、活动显示器列表为空，M2D 实例为空。该附件 README.md 明确此快照不能倒推此前每次失败时的状态。本轮只引用已有记录，没有重新观测或启动应用；对应 native 回合未完成部分继续 unverified。
