# M1 纯 TypeScript 基础模块独立功能审查

- 审查日期：2026-11-30，13:27–13:30（Asia/Shanghai）。
- 结论：在下列文件版本和纯 TypeScript 功能范围内，**未确认需要修复的 P1/P2 问题**。这不代表完整产品验收通过。
- 本次仅新增本报告；未修改源码、测试、依赖、锁文件、execution 或其他 review 记录，未操作或消息其他 chat，未 push。

## 依据与范围

先阅读了产品规格、验收标准、产品技术设计，以及实施设计 `01-system-architecture.md`、`02-domain-and-session.md`。逐项阅读了：

- `src/domain/**`：文档身份与阅读状态、默认值与不可变副本、错误、容量和范围检查、大纲类型。
- `src/app/document-store.ts`：批量登记与去重、pin/MRU、关闭与回退、加载代次、重载错误、重新选择合并、布局与折叠状态。
- `src/app/renderer-host.ts`、`src/renderers/contracts.ts`：读取与适配器契约、prepare/mount/restore 提交检查、取消、旧结果、保留正文重载、位置快照与资源释放。
- `src/session/**`：运行时校验与恢复、元数据快照、revision 初始化与确认、串行写入、防抖、flush 和失败重试。
- `tests/domain/**`：全部四个测试文件及 helper/config，核对其断言与未覆盖的组合路径。

## 验证与判断

独立执行：

```sh
./node_modules/.bin/vitest run --config tests/domain/vitest.config.ts
```

结果：**4 个测试文件、55 个测试全部通过**；Vitest 4.1.12，Node v26.13.1，darwin-arm64。测试开始于 13:27:48，用时 144 ms。复用了已有测试，没有向工程增加测试文件。

| 核查项 | 对应 AC / 设计约束 | 观察结果 |
| --- | --- | --- |
| 批量登记、重复身份、失败活动项、关闭回退 | AC-02–05；设计 02 §4–5 | 按 inputIndex 处理，末个成功登记项激活；去重保留状态；关闭非活动项不改变当前加载；关闭活动项按 MRU 回退。 |
| pin、重新 pin、重新选择合并 | AC-21、AC-24；设计 02 §5 | pin 使用单调顺序；合并保留最早 pin 对应的顺序和发起条目的位置；跨格式重建默认阅读状态。 |
| 旧加载结果和资源归属 | AC-05；设计 01 §4、§6 | open/prepare/mount/restore 后均检查当前任务；过期正文和错误不能提交；迟到读取结果自行释放；清理异常不阻止后续 lease 释放。 |
| 重载失败、重载期间继续阅读、重试 | AC-25；设计 01 §4、设计 02 §4 | 旧正文保留；位置事件使用当前操作代次；restore 期间位置改变会再次恢复；被替换正文的事件失效。 |
| 恢复与元数据校验 | AC-22–24、AC-26 的 TS 部分；设计 02 §7–8 | 校验 schema/数字/身份/活动项；缺失引用保留失败条目；快照排除正文与运行时派生数据；恢复后只需请求活动项加载。 |
| revision、防抖、失败重试 | AC-22 的 TS 部分；设计 02 §7 | 单通道串行写；确认 revision 必须精确匹配；视图更新合并；flush 排空更新；失败保留脏状态，后续更新或 flush 可重试。 |

另执行了两个一次性的纯计算组合用例：直接转译并调用本次源码，使用假的 DocumentSource、RendererAdapter、RendererSurface、SessionWriter；未调用 DOM、原生或外部应用，也未保存工程文件。

1. **失败重载后继续阅读并重试**：`activate(A, 1)` → `RELOAD` / `reload(A, 2)` 失败 → 保留的旧正文将 sourceLine 从 7 改为 67 并 publish view → 经 `VIEW_CHANGED` 更新 store → `reload(A, 3)` 成功 → 旧正文再 publish diagnostic → `clear(4)`。断言：失败后 status 仍为 ready，retainedBody 为 true；位置事件可被当前 store 接受；替换适配器 restore 收到 67；旧正文诊断被忽略；离开时 capture 为 67。全部通过。
2. **失败后的新视图更新触发防抖重试**：以 revision 41 初始化 → immediate 更新 42 写入失败 → 连续 view 更新 43、44 → 等待 520 ms → flush。断言：仅写入 `[42, 44]`，错误只上报一次，committedRevision 为 44，hasPendingChanges 为 false。全部通过。

## 未验证部分

本次结论限于上述纯 TypeScript 模块和契约中的常规功能。没有执行真实格式适配器、DOM/iframe、AppController/UI、原生文件入口或磁盘会话存储的集成；因此不能据此确认真实阅读位置、完整关闭流程、原子落盘和完整 AC 已通过。未审查 Rust、系统文件权限、网络或动态安全边界。后续阅读器和原生 UI 的交付情况不作为本轮发现。

## 审查版本

工作区基线 HEAD 为 `70caad9a9cd30dd250372bdedd66ab699513e892`；被审实现及测试当时为未跟踪文件，不能仅用 HEAD 标识。审查起止两次读取的以下实现和测试 SHA-256 一致。

```text
97998325f0d4dc5b3ae2b3cbd8ff6ebf53f93bf9c8c0edd2d13c2a969fc23956  src/domain/document.ts
18c0d971e66cd2c51a2368ce83e8fb3b3e85e1f7ab6fe3ce1fb8407639226730  src/domain/errors.ts
d9c077cb6c8b225fd53ac6b95602fa3edb99eb8c8313097b540c5ea1ee4fdb5d  src/domain/limits.ts
c8e997ec7d8db63bfb4d127f760b76ba9d76cfe8676e0fc81cc80c36060fbdc2  src/domain/outline.ts
6f8bd26a2d862658d147f8adb7f836117054af806cbc7aa4a250dc4a76a6d5a8  src/app/document-store.ts
84f9902d9f3b12b84d5f8bd0cd8b61cbbf1321e40cb2e4a99e500bb5a2af25da  src/app/renderer-host.ts
36f4be5f7533b2b50b623c407ecb26a48d199c24d204c4ef1064e3987576393e  src/renderers/contracts.ts
4e40fe8b56ffff872baf71e6d5a511925b973178dadc89469798b5cf2af131ae  src/session/coordinator.ts
d9e938e200cad56b2779f104c73ba18e040aaefea89b232e48777d1b702fffe1  src/session/schema.ts
339da0c40de4bf984ad52ea87fb602f9a1799809c69a665220f4058b6c330fa1  src/session/snapshot.ts
6d5242c9eed5c7b012a747838fae1b8150a76b295aab523f751b09b9adc916bc  tests/domain/document-store.test.ts
4aa94dc143aa66d2db741c6479d7b292b3016c29d44b3ccf287a837a3a3ca38b  tests/domain/helpers.ts
a247841c2f58618ead845022e820dcdbf1f18ce50f31da40c8266a317fe76b54  tests/domain/limits.test.ts
871e1ba610b963e92af8fd3eda6448a5407df6b12382552250e45c2caf95191c  tests/domain/renderer-host.test.ts
db52bf2edbdf50799eab65c91ca1c98d99cc902b328eadbeca410ad222c3362f  tests/domain/session.test.ts
4e2d88de7cde492c749ed23f0c93692aadfddaba1349d117eab0b1633bdc4a4e  tests/domain/vitest.config.ts
```

规格与设计 SHA-256：

```text
d6396e1640b953c951d08591e338f0690d5b2f189551c51dda70a5e6d8fb97bc  docs/specs/0.1/product.md
8c1d36e60fe8eb792bf29ad892ae382ff0e15cd7dee3676a0df16aba6de4d4a3  docs/specs/0.1/acceptance.md
bd23a0913d1b896d076d1369583ca883ce45c2a3c616c757f0756583321dd42b  docs/specs/0.1/architecture.md
864fe9afa3d149c9977a9c78edaa6f1a417ad39f099137ef2e3bb40a201a10f4  docs/0.1/implementation/01-system-architecture.md
db777c11a083815e6b45ec97ef69786ec1faf9edaeefa859178d32eb1771b9bc  docs/0.1/implementation/02-domain-and-session.md
```
