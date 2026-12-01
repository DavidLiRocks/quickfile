# M02-0A 前端审查修复交接

日期：2026-12-01（Asia/Shanghai）。工程 `/Users/newmac/Documents/code/fast-file`，分支 `codex/0.2-experience`。`RV02-M0-002`、`RV02-M0-003` 已完成代码修复与定向回归，供独立复查；不据此宣告整个 M02-0 放行。没有 commit。

本轮写入：`src/editor/buffers.ts`、`src/formatters/xml.ts`、`tests/editor/buffers.test.ts`、`tests/formatters/formatters.test.ts` 及本报告。未修改 package/lock、Rust、NativeClient、AppShell、execution、主 spec、原审查附件、原预检报告或 `tests/editor/{run-browser,measure,memory}.mjs`，未重做预检与基线。

## RV02-M0-002：按真实 XML 属性保护源文

`formatXml` 使用开启 namespace 校验的 Saxes `opentag` 事件提取真实 `xml:space` 属性。事件与原始起始标签按文档顺序对应，自闭合元素也占一个位置；注释、PI、CDATA 内的伪标签不影响对应。属性值中的字符引用由解析器解码后判定，输出仍使用原始 slice，保留引号、实体、属性顺序和原换行。

`preserve` 向子元素继承，`default` 明确重置；保护节点保留自身文本逐字不变，递归时允许显式重置的后代格式化。普通属性值中的 `xml:space` 文字、其他 namespace 的 `space` 属性均不控制保护状态。混合正文仍采用原有保守保留策略。

新增 8 个 XML 回归样本：原审查负例、两种引号与属性值内 `>`、字符引用值、普通属性与其他 namespace 的伪属性、继承及 `default` 重置、注释/PI/CDATA/自闭合元素后的属性对应和幂等性。

## RV02-M0-003：保存捕获起预留可能变脏的当前正文

每个 buffer 记录所有未解决保存捕获对应的基线。正文只要不同于当前磁盘基线或任一待确认基线，就按当前完整 UTF-8/BOM/EOL 字节数占用预算，同一正文最多计一次。即使撤销到旧基线而呈现 clean，只要 ACK 可能使它变 dirty，仍保留占用。输入、格式化、undo/redo 和组合输入结束均使用同一预算检查；超限事务在改变正文/历史前被拒绝。

新增 `dirtyBudgetBytes` 表示实际 dirty 加预约占用，`dirtyBytes` 继续表示已接受正文的实际 dirty 字节。组合输入保留开始时正文的占用，临时组合文本在 `endComposition` 原子检查；成功 ACK 可以在组合期间推进基线。组合结束超限时只拒绝该组合事务，保留组合前正文和已经成功推进的保存基线。

预约的不变量：捕获只加入等于当前正文的候选基线，不会增加既有占用；编辑先检查相对所有候选基线的可能 dirty；ACK 将已经预约的候选变为实际基线并移除该候选，因此无需在提交成功后再查配额，不会因配额拒绝成功 ACK，也不丢弃已接受正文或伪造 clean。

新增 12 个保存回归：原反例与可用余额边界、保存期间继续输入和 ACK 后 undo/redo、超限格式化、未提交释放与重复释放、成功自动释放、真实 dirty 不随释放消失、多捕获独立释放/不重复占用、UTF-8/BOM/CRLF 精确字节、仅 EOL 差异、扩大正文的 undo、ACK 与超限组合回退，以及配额内组合在 ACK 前后完成的两个顺序。

## SaveCoordinator 对接约定

新增 API：`releaseSave(snapshot: SaveSnapshot): boolean`。释放已有预约返回 `true`；未知或已处理 snapshot 返回 `false`。它只释放捕获，不修改正文、revision、基线、dirty 或历史，也不执行原生取消。被释放的 snapshot 不能再用于 ACK。

| 保存状态 | 调用方操作 |
| --- | --- |
| `captureSave` 后尚未开始原生 I/O，包括仅检查输出 bytes | 已建立预约；使用完若不提交，调用 `releaseSave` |
| 已确认提交成功 | 调用 `acknowledgeSaved(snapshot, committedBaseVersion)`，内部自动释放该捕获 |
| 已确认不会提交：放弃尚未发出的请求、确定失败/冲突或确定取消完成 | 调用 `releaseSave`；当前正文仍 dirty 时，实际 dirty 占用继续存在 |
| 超时、失联、取消请求仅已发出等结果未知 | 保留 snapshot 和预约，先查明最终结果；不得在无条件 `finally` 中释放 |

`releaseClean` 在有未解决捕获时返回 `false`，避免旧 clean buffer 被移除后丢失成功 ACK 的接收对象。多个捕获各自持有预约，释放一个不会释放其他捕获；确认后只释放被 ACK 的那一个。原有 snapshot 身份、字节防篡改和 `baseVersion` 校验保留。

后续 SaveCoordinator 应串行化同一文档的原生提交，等待前一保存结果解决后按新 `baseVersion` 捕获下一次保存；本轮未实现多份旧 `baseVersion` 提交的重排协议。Vitest 的 `raw` 辅助已在读取 bytes 后释放捕获；其他仅使用 `captureSave` 查看 bytes 的调用方（例如浏览器 fixture 的 `saveBytes`）接入时同样需要显式释放。本轮按范围只调整对应 Vitest，未修改浏览器 harness 或 Coordinator。

## 验证命令与结果

以下命令均在仓库根目录执行。

| 命令 | 结果 |
| --- | --- |
| `node_modules/.bin/vitest run --config tests/editor/vitest.config.ts` | exit 0，3 个测试文件、67/67 通过；原有 47 个用例加本轮 20 个样本 |
| `npm run typecheck` | exit 0，`tsc --noEmit` 通过；补完全部回归后再次执行通过 |
| `node_modules/.bin/eslint src/editor src/formatters tests/editor tests/formatters` | exit 0，无诊断 |
| `node_modules/.bin/tsx docs/0.2/implementation/review-m02-0-attachments/m0_frontend_probe.ts` | exit 1，停在第 19 行 `false !== true`：原探针断言 B 的越限编辑应成功，该缺陷断言现已失效。原探针及输出附件保持原样；此结果不作为产品测试失败或 XML 复查已执行的证据 |

另将原附件的两个样本按正确预期独立执行，命令如下；exit 0，实际输出为 `RV02-M0-003 DIRTY_LIMIT ACK accepted dirtyBytes=4 budget=4` 与原 XML 加一个终止 LF。

```sh
node_modules/.bin/tsx --input-type=module <<'TS'
import assert from 'node:assert/strict';
import { BufferStore, EDITOR_LIMITS } from './src/editor/buffers.ts';
import { formatXml } from './src/formatters/xml.ts';
const store = new BufferStore({ ...EDITOR_LIMITS, dirtyBytes: 10 });
const open = (id, text) => store.open({ documentId: id,
  bytes: new TextEncoder().encode(text), baseVersion: 'b1', writable: true });
open('a', '1234'); open('b', '56789');
assert.equal(store.apply('a', { changes: { from: 4, insert: 'x' } }).accepted, true);
const saved = store.captureSave('a');
assert.equal(store.undo('a').accepted, true);
assert.equal(store.dirtyBytes, 0); assert.equal(store.dirtyBudgetBytes, 4);
const result = store.apply('b', { changes: { from: 5, insert: '67890' } });
assert.deepEqual(result, { accepted: false, reason: 'DIRTY_LIMIT' });
assert.equal(store.get('b').state.doc.toString(), '56789');
store.acknowledgeSaved(saved, 'b2');
assert.equal(store.get('a').state.doc.toString(), '1234');
assert.equal(store.get('a').dirty, true); assert.equal(store.get('a').baseVersion, 'b2');
assert.equal(store.dirtyBytes, 4); assert.equal(store.dirtyBudgetBytes, 4);
console.log('RV02-M0-003 DIRTY_LIMIT ACK accepted dirtyBytes=4 budget=4');
const xml = `<r note="xml:space='default'" xml:space="preserve"><a/><b/></r>`;
assert.equal(formatXml(xml), xml + '\n');
assert.equal(formatXml(formatXml(xml)), formatXml(xml));
console.log('RV02-M0-002', JSON.stringify(formatXml(xml)));
TS
```

另一个 Vitest 边界样本先让 B 接受余额内的 6 字节正文，再 ACK A：两份正文保持，最终实际 dirty 和预算均为 10，验证配额内操作仍能成功，并非全面禁止其他文档编辑。

最终源文 SHA-256（`shasum -a 256`）：

```text
4db6c15a5217977802be9dbdcb194bf461fecaa4fba8427c651725846728e998  src/editor/buffers.ts
6e52faccf6ab399084409555dee1a9032a3331136b71ab89b922f4d5926329db  src/editor/eol.ts（未修改）
5c532df314f2e66d629558babda00c3ae5481561f912c079f1280b66190e24a9  src/formatters/xml.ts
0a6427c08b43d89efc4fd8199740a744ae3c51f111fadbd17304af41ec2b834c  tests/editor/buffers.test.ts
f5402909bceb3c8705ab4a2bfac6c8af2f8d84115121c808f9988d539efd865e  tests/formatters/formatters.test.ts
```

## 未覆盖边界

- 本轮验证为 BufferStore/formatter 单元逻辑与附件样本直调；未执行真实原生保存、Tauri IPC、WKWebView、macOS 输入法或浏览器/分发预检。组合用例不是实际输入法证据；相关证据由 root 接管。
- 未实现 SaveCoordinator 的原生取消、unknown 结果对账与关闭窗口流程。结果未知的预约会保守占用预算，须由对接方在查明提交结果后解决。
- XML DTD 仍明确拒绝；namespace 校验会拒绝未绑定前缀等 namespace 非良构输入。显式 `default` 不保证重排所有混合正文，保守分支允许保留原文。
- 未更改或复查原生 `RV02-M0-004`，未重新检查已关闭的 deadline 基线；这两个前端修复仍需独立复核。
