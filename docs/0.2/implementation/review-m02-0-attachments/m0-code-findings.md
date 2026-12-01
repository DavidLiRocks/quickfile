# M02-0 实质代码审查发现

日期：2026-12-01（Asia/Shanghai）。审查共享分支当前落盘原型，未将待实施能力列为缺陷；生产代码未修改。`RV02-M0-001` 的 deadline 基线已关闭，不重复执行。

复现命令（仓库根目录）：

```sh
node_modules/.bin/tsx docs/0.2/implementation/review-m02-0-attachments/m0_frontend_probe.ts
```

原始结果见 [m0-frontend-probe.txt](./m0-frontend-probe.txt)。探针对已确认的错误结果断言，用于稳定复现，不是修复后应继续通过的产品验收测试。

## RV02-M0-002 — P1：XML 将普通属性值中的 xml:space 文字当作真实属性

- 状态：**closed（2026-12-01 独立复验）**；修复及新指纹见下方 002/003 复查记录。以下原发现与旧指纹保留为历史证据。
- 位置：`src/formatters/xml.ts` 第 29–30 行（正则识别 xml:space），第 39–46 行（空白改写）；实际行号与指纹以本附件对应输出为准。
- 文件 SHA-256：`05c90fc4bdda524319daac0e9ae2722687af7c0c7c4faecb04660cb438afa84c`。
- 步骤：对有效 XML `<r note="xml:space='default'" xml:space="preserve"><a/><b/></r>` 调用 `formatXml`。
- 实际：输出根元素内部新增 `\n  <a/>\n  <b/>\n`。正则先命中 `note` 的引号内文本，误判为 default，忽略真正的 `xml:space="preserve"`。
- 预期：protected 子树内文本逐字保持；可以改别处排版或明确拒绝不支持结构，不能插入受保护的正文空白。
- 影响：显式源文格式化会改变 XML 明确要求保留的文本节点；后续正常保存将把语义变化写盘。关联 AC02-33/32、T00-03。
- 建议：使用 Saxes 解析出的真实 attribute/namespace 信息识别 xml:space，并将其与 raw slice 节点对应；不要在整段 start tag 上用未感知引号的正则寻找属性。加入“前置普通属性值含同名伪属性”的回归。

## RV02-M0-003 — P2：保存确认可使 dirty 正文越过总配额

- 状态：**closed（2026-12-01 独立复验）**；修复及新指纹见下方 002/003 复查记录。以下原发现与旧指纹保留为历史证据。
- 位置：`src/editor/buffers.ts` 第 54–58 行（预算只看当前 dirty）、第 152–157 行 `acknowledgeSaved`（直接替换基线并重算 dirty）。
- 文件 SHA-256：`cb827fdd455168544d70e2674c66b7bfeecc4b956395fdeaa1bebce98f6771d7`。
- 步骤：用 `dirtyBytes=10` 的同一实现，打开 A=`1234`、B=`56789`；将 A 改为 `1234x` 并捕获保存；保存未确认时 undo A（旧基线下 clean）；将 B 改成 10 字节（接受，预算已满）；随后确认 A 的保存成功。
- 实际：A 当前仍为 `1234`，相对已提交的 `1234x` 必须 dirty；总量从 10 直接变成 14，所有编辑与 ACK 都成功。附件已稳定输出 `dirtyBytes=14, limit=10`。
- 预期：允许保存期间输入/撤销，同时维持全局配额；绝不能在提交成功后通过丢文本、回滚 ACK 或伪造 clean 来修复超限。
- 影响：真实 25 MiB 配额可被同类合法交错绕过；后续编辑被超限阻断，内存预算与承诺不一致。关联 AC02-35/40/51、T00-02。
- 建议：捕获未确认保存时预留“基线推进后当前正文可能变 dirty”的预算；后续事务使用保守预留计算，并在确定结果后释放。配额测试覆盖保存中撤销至旧 clean、他文档耗尽余额、ACK 推进基线的顺序。

### RV02-M0-002/003 独立复查记录（2026-12-01）

已阅读 [修复交接报告](../m02-0a-fixes.md)和实际实现；本 chat 独立运行原始探针、正确预期的复查探针及相关定向测试，没有借用实施方通过数。

| 对象 | 本次审定 SHA-256 |
| --- | --- |
| `src/formatters/xml.ts` | `5c532df314f2e66d629558babda00c3ae5481561f912c079f1280b66190e24a9` |
| `src/editor/buffers.ts` | `4db6c15a5217977802be9dbdcb194bf461fecaa4fba8427c651725846728e998` |
| `tests/formatters/formatters.test.ts` | `f5402909bceb3c8705ab4a2bfac6c8af2f8d84115121c808f9988d539efd865e` |
| `tests/editor/buffers.test.ts` | `0a6427c08b43d89efc4fd8199740a744ae3c51f111fadbd17304af41ec2b834c` |
| `tests/editor/fixture.ts` | `9490ed3aff39a36dd7fcd1ac1f78b90b9b3fe2114d0ff8e81d09862226ce80ba` |

- **002 closed**：Saxes 开启 namespace 验证，以真实 `opentag` attribute value 建立与 raw tag 顺序对应的数据；不再对属性值内部文字做正则匹配。独立原 XML 样本与异引号/值内 `>`、字符引用、CRLF/继承样本均逐字保留 protected 子树，格式化幂等；其他 namespace 的同名属性不错误保护，真实 default 可重置。未确认此次修复引入新问题。
- **003 closed**：pending 保存候选基线计入 `dirtyBudgetBytes`，当前正文只占一次；编辑、undo/redo、格式化与组合结束均按该预算校验，ACK 仅把已预约候选变成实际基线。原反例中的 B 越限编辑在正文/历史改变前被拒绝；A 的成功 ACK 仍接受，正文/选区状态与 undo/redo 保留。余额内 B 的 6 字节编辑仍可成功，ACK 后总量恰为 10，未用“拒绝所有编辑”规避问题。
- 独立检查 `releaseSave` 的重复释放、多个 capture 各自持有、成功自动释放、已释放 snapshot 不可 ACK，以及有预约时 `releaseClean` 拒绝回收。fixture 的 `saveBytes` 确实在只读观察后于 finally 释放该观察捕获，未伪造长期在途预约。UTF-8/BOM/CRLF 的字节与占用也已验证。
- 补充独立样本也通过：配额内中文组合在 ACK 前结束/在组合期间 ACK 两种顺序均保留正文且可一次撤销；保存期间继续输入，ACK 仅确认原捕获、后续输入仍 dirty；通过实际 `text-client.querySave` 替身返回 unknown 后保持预约和不可回收状态，超限编辑仍被拒绝，稍后确定成功 ACK 可正常推进。该 unknown 样本验证的是调用方按现有契约不释放 capture；尚未实施的 SaveCoordinator 结果对账不据此标为完成。
- 原探针保持原样独立运行，退出码 1，停止于“B 越限编辑应成功”的旧缺陷断言；这是缺陷不再复现的证据。它未执行到 XML 分支，因此 **002 的关闭依据是独立复查探针与 XML 回归，不是这个退出码**。输出见 [m0-frontend-original-on-fixed.txt](./m0-frontend-original-on-fixed.txt)。
- [独立复查探针](./m0_frontend_recheck.ts) exit 0，原始两个样本及上述有效边界通过，前后指纹不变；[原始输出](./m0-frontend-recheck.txt)。
- 定向 `vitest --config tests/editor/vitest.config.ts` 独立 **67/67 passed**（[输出](./m0-frontend-fixed-unit.txt)）；对 buffers/xml 及其两个测试文件定向 ESLint exit 0。实施方的全工程 typecheck 结果仅作为交接信息，本轮未重复无关全库。
- 契约边界保留：capture 结果未知时持有预约；只有确认未提交才 release，成功则 ACK。同文档原生提交仍须由后续 SaveCoordinator 串行化。上述闭环不代表 Coordinator、原生取消、实际 WKWebView/IME 或产品 AC 已通过。

```sh
node_modules/.bin/tsx docs/0.2/implementation/review-m02-0-attachments/m0_frontend_recheck.ts
node_modules/.bin/vitest run --config tests/editor/vitest.config.ts
```

## RV02-M0-004 — P1：校验暂存句柄后按可替换路径提交，错误内容被确认成功

- 状态：**closed（2026-12-01 第二次独立复查）**。原始 P1 错误覆盖及首次复查发现的 P2 FIFO 阻塞均已修复并通过原样本复验，详见下方第二次记录。以下原发现与旧指纹保留为历史证据。
- 位置：`src-tauri/src/save.rs` 第 449–460 行按 `temp.file` 校验已上传字节，第 516–518 行按 `temp.name` 执行 rename，第 523–545 行仍按旧 `temp.file` 生成 committed 基线。
- 文件 SHA-256：`d56bdc9359201b70d08010b6c661aeee7689934c9704b6b78d25a4517f20a5a9`；完整依赖模块指纹见原始输出。
- 步骤：在独立临时目录创建源文 `old`，正常登记、读取、beginSave、上传 `new`；提交前仅移除同目录 `.fast-file-save-*.tmp` 并在同一路径放 `wrong` 普通文件，或放指向另一个 `wrong` 文件的符号链接；再正常 commit。源文 `old` 在提交前始终未改变。
- 实际：两种变体均返回 `Committed`、无 warning，摘要声称为 `new`；磁盘实际为 `wrong`，符号链接变体还把源文件路径变成了符号链接。原 `old` 已被替换；摘要/身份记录来自不再对应暂存路径的旧句柄。
- 预期：提交前验证将被 rename 的暂存目录项仍为原先独占创建、已校验的同一普通文件；暂存被替换应失败并保留原文件，不能把不同对象提交后报成功。
- 影响：错误覆盖与虚假成功，后续前端可把未实际保存的源文标 clean；突破符号链接保护。该复现仅在可恢复的合成目录执行。关联 AC02-35/38/48、T00-04。
- 建议：把临时目录项身份纳入最终提交校验，使用 nofollow 打开并比较 dev/inode/type 及最终摘要；选择平台上可用的更强原子提交原语或明确剩余竞争窗口。清理时也应只删除仍归本事务所有的暂存项，不能把对源目标的校验当作对暂存来源的校验。
- 证据：[m0_native_probe.py](./m0_native_probe.py)、[m0-native-probe.txt](./m0-native-probe.txt)。脚本在临时 Cargo 工程直接导入生产 broker/text_read/save；没有改写函数或使用 mock 磁盘。

```sh
/usr/bin/python3 docs/0.2/implementation/review-m02-0-attachments/m0_native_probe.py
```

### RV02-M0-004 第一次复查记录（2026-12-01，已被第二次修复取代）

- 此次 `src-tauri/src/save.rs` SHA-256：`295dff4d644bd2415b5eda42ab30056627d9841cc59725fa28b13bbda9008a9f`；`tests/native-02/save.rs`：`a1ecebcb7555d5eef1a755c68ec9c561a848eabf2abc52c80a12b6c6c6fca09f`。所有参与原生模块和 Cargo.lock 指纹在复查前后保持相同，完整清单见输出。
- 原始探针保持未修改并独立运行：[m0-native-original-on-fixed.txt](./m0-native-original-on-fixed.txt)。实际现在返回 `SAVE_STAGING_REPLACED`，磁盘仍为 `old`；旧探针“应返回 Committed”的缺陷断言以退出码 101 失败，表明原始错误覆盖不再复现。旧成功复现输出未被覆盖。
- [独立复查探针](./m0_native_recheck.py) 扩展运行普通文件替换、符号链接、删除、原地篡改与正常保存控制组。前四种安全失败且源文件不变，控制组保存 `new` 成功；核对替代文件/链接未被误删除、原地篡改的自有暂存已清理、query/abort 终态一致。原生模块自带测试独立 **28/28 passed**（包含实施方新增回归；这是轻量 broker/text_read/save 工程，不是整应用 47 项测试的复述）。

**此版本剩余 P2：FIFO 暂存目录项让身份校验及 Drop 清理阻塞（现已关闭）。**

- 位置：当前 `src-tauri/src/save.rs` 第 106–116 行 `Staging::verify_name`，先以 `read(true)` 阻塞打开目录项，之后才检查 `is_file`/identity；第 137–141 行 `Drop` 同样调用它。提交入口第 483 行也调用该检查。
- 可复现步骤：正常 beginSave/upload；仅移除暂存路径，调用 `mkfifo(stage, 0600)` 以同名 FIFO 替换；不创建任何写端；分别从独立线程调用 commit 或 abort。探针等待调用已开始后观察 250 ms，再显式连接外部 FIFO 写端以释放测试，避免留下挂起线程。
- 实际：commit 等待 252.6 ms、abort 等待 255.0 ms 均未返回；只有探针连接写端后才分别得到 Failed/Aborted。打开只读 FIFO 的系统语义要求写端，若没有写端，该调用没有自身期限；此处不是仅仅超过某项 250 ms 性能目标。源文件在整个测试中保持 `old`。
- 影响：提交/取消占住事务 mutex；提交还占住文档 gate。其他查询/离开保护可能等待同一保存；reap 使用 try_lock，无法靠空闲 TTL 回收正被阻塞的事务。该复现不表明原 P1 覆盖仍存在，而是此次安全清理新增的可操作性回归。
- 建议：使用目录相对的 nofollow metadata（例如 `fstatat(..., AT_SYMLINK_NOFOLLOW)`）先检查类型与 dev/inode；或使用 `O_NONBLOCK|O_NOFOLLOW` 打开、检查普通文件后再读取。Drop 必须避免对不可信目录项进行可能等待外部 peer 的阻塞打开。保留剩余 check/rename 外部竞争窗口的真实边界，不据此声称跨程序事务已完全消除。
- 关闭条件：无 FIFO 写端时 commit/abort 也能及时返回受控终态，原文件与替代项保留正确；上面四种攻击样本、正常保存和相关 Rust 回归仍通过。此次复查保持 reopened，未另开重复问题；第二次复查结果如下。
- 完整输出：[m0-native-recheck.txt](./m0-native-recheck.txt)。探针退出码 0 表示成功观察并记录当前行为，其中 FIFO 阻塞是缺陷证据，不能解读为全部回归已通过。

```sh
/usr/bin/python3 docs/0.2/implementation/review-m02-0-attachments/m0_native_recheck.py
```

### RV02-M0-004 第二次独立复查：closed（2026-12-01）

| 审定文件 | SHA-256 |
| --- | --- |
| `src-tauri/src/save.rs` | `ada7427043d6889644cf3432517292f3dd7b687bcd93a3bbd63cd00fed14c3e5` |
| `src-tauri/src/text_read.rs` | `6a09a3cae45c8642be7da443ed7651e3acf2f0da65e49d99353c6c78037ab86a` |
| `tests/native-02/save.rs` | `bdbd61537f7e2af8a8988684d8786890aa62aebce42e23b6fa8eed8ef822f802` |

- 实际修复审查：`save.rs` 第 106–123 行在目录相对 nofollow 打开时加入 `O_NONBLOCK | O_NOCTTY`，之后检查普通文件类型及 dev/inode；`verify_bytes` 仍校验最终正文摘要，提交前仍复核身份。Drop 只清理已确认仍属于该事务的目录项。非阻塞标志避免为检查 FIFO 类型而等待写端。
- 使用同一 [独立复查探针](./m0_native_recheck.py)，设置 `REVIEW_REQUIRE_NO_FIFO_WAIT=1`：FIFO commit 在 250 ms 观察窗内返回 `Failed/SAVE_STAGING_REPLACED`，FIFO abort 返回 `Aborted`，两者均未创建救援写端；均核验替代目录项仍是 FIFO，源文件保持 `old`。若探针等待写端才返回，该模式会明确失败。
- 其余同样本同时通过：普通暂存替换、符号链接替换、删除、原地内容篡改安全失败，原源文不变；替代文件/链接不被误删、自有篡改暂存可清理、query/abort 终态一致。正常控制组仍成功保存 `new`，非全面拒绝保存。
- 相关生产模块的 Rust 测试独立 **30/30 passed**，含新增 FIFO 提交/取消/清理及源文件/资源 FIFO 回归；完整 [原始结果](./m0-native-fifo-fixed-recheck.txt)。该工程仍只包含 broker/text_read/save，未冒充整应用测试或实际安装验收。全部参与源文件、测试及锁文件指纹在运行前后不变；原始缺陷与首次 reopened 输出均保留。
- **剩余边界明确保留**：nofollow、身份/摘要复核与 rename 之间仍是多个文件系统操作，不能据此声称消除所有外部进程在最后检查后替换/修改目录项的竞态；Drop 的身份检查与 unlink 也非跨进程事务。本次关闭基于具体错误提交样本和无 peer FIFO 阻塞均被修复，不是声称具备系统未提供的跨应用原子 compare-and-replace。

```sh
REVIEW_REQUIRE_NO_FIFO_WAIT=1 /usr/bin/python3 docs/0.2/implementation/review-m02-0-attachments/m0_native_recheck.py
```

## IPC 客户端独立检查

`src/native/text-client.ts` SHA-256：`86a51b87d290ac2a79718f73167f9b2a069ccf39cf808e340f9cbf4025eba85b`。已独立执行 `node_modules/.bin/vitest run --config tests/domain/vitest.config.ts tests/domain/text-client.test.ts`，11/11 通过；覆盖迟到 lease、retain 失败/取消清理、分块读取/二进制响应、raw chunk 隔离复制及 conflict/unknown 保留。尚未确认该文件新增缺陷；该结论不代替真实 Tauri IPC/WKWebView 验证。原始结果见 [m0-text-client-unit.txt](./m0-text-client-unit.txt)。

现有编辑/格式化测试也已独立执行，47/47 通过（[原始结果](./m0-frontend-unit.txt)）；以上 3 项问题来自原有用例未覆盖的独立负向样本，不能由该通过数关闭。

原生探针随后在同一临时 Cargo 工程独立运行生产模块自带的 broker/text_read/save 测试，26/26 通过（同一 [原始结果](./m0-native-probe.txt)）。该工程未包含 Tauri 窗口/IPC 层；不冒充整应用 Cargo 测试或真实安装验收。运行结束再次核对 7 个原生源文件字节均未变化；前端相关文件最终 SHA-256 也与复现输出相符。

当前结果：**RV02-M0-001–004 全部 closed，本轮已登记代码问题无未关闭项**。未将调度报告的浏览器 14 项作为本 chat 独立验证或实际 WKWebView/IME/产品 AC 证据。此处的问题闭环不等于 M02-0 整体放行，完整阶段出口仍需独立证据审定；原复现及历次复查证据均保留。
