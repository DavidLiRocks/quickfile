# M0/M1 原生基础独立审查（第一段）

审查日期：2026-11-30（Asia/Shanghai）。结论：**2 项 P2 功能正确性问题待分派；本范围未确认 P1。C001 修复在新 M1 结构中保留，已有回归通过。** Cargo 测试通过不表示以下未覆盖分支正确，也不表示整个产品或发布验收通过。

本轮只新增本报告，未修改源码、测试、依赖、锁文件、其他 review 或 execution。没有新增/运行动态安全边界探测脚本，没有启动 GUI/系统打开操作，没有消息其他 chat 或 push。只复用已有 Cargo test/check；Cargo 自身生成的构建文件不算源码修改。

## 发现

### RN-01 [P2] SVG 的固定长度 MIME 前缀可能截断合法 UTF-8 字符

- 位置：[resources.rs:74](../../../src-tauri/src/resources.rs#L74)，相关读取为 48–52 行，拒绝分支为 95 行。
- 实际调用链：`NativeResourceScope.acquireImage('figure.svg', signal)` → `resolve` → `NativeClient.resolveResource` → `resolve_resource` → `Broker::resolve_resource` → `mime`。现有 Markdown 接线通过 `markdownResourceService.image` 调用相同方法；不依赖尚未实现的 HTML/UI。
- 证据：`mime` 最多读 512 bytes，却用 `std::str::from_utf8(bytes)` 校验整个**前缀**。完整文件 UTF-8 合法，并不保证该任意字节边界合法。一个正常的 `<svg ...><text>` 文档可在前 511 bytes 放 ASCII 开头/空格，第 512–514 bytes 放“中”的 `E4 B8 AD`，后接合法闭合标签；第一批只包含 `E4`，因此 `from_utf8` 必然返回不完整字符错误。扩展名虽为 SVG、真实文件大小也在预算内，仍落入 `RESOURCE_TYPE`，无法进入前端已有的完整解码/清理流程。
- 影响 / AC：合法本地 Unicode SVG 图片被显示为资源失败，影响 AC-28；HTML 相同资源路径也涉及 AC-16。该问题来自静态字节/调用链推导，本轮没有创建或执行该样本。
- 建议：文件头识别仅比较需要的 ASCII/BOM 标记，或只解码前缀中完整的 UTF-8 范围；不要把人为截断的尾部认作文件编码错误。完整 UTF-8 与 SVG 结构仍由完整内容解码/解析验证。由实现者增加“第 512 byte 切在多字节字符中间”的现有资源测试回归。

### RN-02 [P2] 请求级取消会污染共享资源缓存，后续有效请求无法恢复

- 位置：[scope.ts:33](../../../src/resources/scope.ts#L33)，相关缓存插入/复用为 30–39 行；底层取消检查在 `NativeClient.binary` 39–44 行及 `load` 64–69 行。
- 触发调用：同一个仍存活的 `NativeResourceScope` 内，先调用 `acquireImage('figure.png', requestA.signal)`，在其 `readResource` 尚未完成时只取消 `requestA`，保持 scope 的构造参数 signal 有效；随后以新的有效 signal 调用 `acquireImage('figure.png', requestB.signal)`。也可以在 A 未完成时先让 B 并发等待同一资源。
- 证据：第一次 `load` 和 `readResource` 捕获的是 A 的 signal，缓存保存这一次 promise；A 取消后 promise 拒绝，但没有 rejection 时的缓存移除。Rust `resolve_resource` 136–141 行会为同一规范路径返回原 descriptor/resourceId，因此 B 命中同一 rejected promise，不重新读取。缓存删除仅发生在成功取得的图片 handle 被释放时或整个 scope dispose；首个请求失败时没有 handle，无法走成功释放路径。并发 B 也会受 A 的取消影响。
- 影响 / AC：实现中已经公开的独立请求 signal 与共享去重互相干扰；单个请求的取消被扩大成整个文档 scope 中该资源的持续失败，涉及 AC-28 的合法资源加载及 AC-37 的任务取消。当前 Markdown 适配器通常对全部资源使用同一个适配器 signal，因此**不据此声称当前滚动操作必然触发**；这里审查的是已实现 ResourceScope API 的上述普通调用组合，不把未来 UI 缺失计为缺陷。
- 建议：共享底层读取绑定 scope 生命周期，独立 waiter 分别检查其 signal，避免首个 waiter 决定其他消费者的读取；同时在失败后按 promise 身份安全清理缓存，使有效重试可继续。增加“独立 A 取消、B 继续、C 后续重试”的现有单元回归。这里只提出修复方向，未修改实现或新增测试。

## C001 复核

先前 C001 为“登记后文件路径变成符号链接/目录仍可能签发读取引用”。本次检查到的修复链路：

1. `registry.rs:147–163` 规范化用户选择的路径，保存父 `Dir` capability 和最终文件名；`finish_registration` 170 行也调用公共 `open_registered`。
2. `broker.rs:69–91` 使用保留的父目录 handle 和 `follow(FollowSymlinks::No)` 打开最终文件名；对打开的同一个 handle 检查 `metadata.is_file()` 和容量。
3. `broker.rs:98–120` 的 `begin` 再次调用该 helper，未退回“只检查一次路径然后裸打开”的旧结构；资源根 clone 自同一个授权父目录 capability。
4. `broker.rs:150–176` 范围读取持续使用 lease 文件句柄，校验范围溢出/容量及前后 size/mtime；旧 handle 和正常替换后新 handle 的并存符合重载时保留旧正文的策略。
5. 已有 `registered_name_rejects_non_regular_replacements` 229–235 行分别把已登记名称替换为符号链接和目录，并断言后续 `begin` 失败；`regular_file_replacement_can_be_reloaded` 允许普通文件原子替换并确认新旧 lease 各自读取对应字节。这些测试本轮均通过。

结论限定为：C001 对已登记最终文件名的修复保留，静态调用链与现有回归相符。未新增祖先替换、并发目录切换或系统边界探测，也不把这些未执行项目写成额外通过结果。对应 AC-29、AC-37 原生部分。

## 其余普通正确性核查

| 项目 | 已查代码与结果 | 关联 AC / 边界 |
| --- | --- | --- |
| 打开和元数据登记 | picker 取消返回空批次；逐项结果保留 inputIndex；真实路径去重、大小写扩展名、容量校验；身份由持久 salt + 路径计算，运行时 fileRef 不落盘。 | AC-01–03 的原生调用逻辑；未再次操作系统选择器。 |
| 二进制范围与生命周期 | 原生命令返回 `tauri::ipc::Response`；每次最大 1 MiB，checked_add 防溢出；`end` 幂等，`release` 注销该文档全部 lease，资源 token 随 lease 消失。NativeDocumentSource 对取消后才返回的 lease 也 end，scope 先 dispose、finally end，重复 dispose 共享 promise。 | AC-05、AC-32、AC-37 的代码路径；未执行新的 IPC/GUI 集成。 |
| 资源额度/去重 | 原生单资源 20 MiB、每 lease 累计 100 MiB；按规范路径去重后才加总；CSS base 必须来自同一 lease 已登记 CSS；前端 reservations 使相同资源重复 acquire 不重复计量，最后图片消费者释放 Blob。 | AC-28–29；现有边界/预算 Rust 测试通过。RN-01/02 分别是尚未覆盖的识别和取消问题。 |
| 会话 revision/落盘 | mutex 串行 writer；拒绝低 revision/零 revision；进程内同 revision 仅相同序列化内容可重复确认；临时文件 create_new、0600、write_all、文件 sync、同目录 rename、目录 sync 后才确认 revision。 | AC-22、AC-26；现有并发写、失败重试和旧 revision 测试通过，未宣称断电不丢失。 |
| 会话恢复 | 有界读 16 MiB；未知字段/schema、非法状态、伪造引用拒绝；损坏文件改名备份；完整校验后登记引用；缺失文件保留失败条目，阅读 token/正文不写入 snapshot。 | AC-23–26；现有 round-trip、缺失、坏 JSON/半文件测试通过。 |
| 链接 token | 仅登记支持的本地引用/http(s)；gesture 绑定 readToken/linkId，5 s 内单次消费；本地目标经 capability 根约束登记，外部 URL 为已登记值并作为单个参数传给系统 opener。 | AC-19 的普通命令逻辑；未调用 opener 或执行新的权限探测。 |
| 错误结构 | 原生 string / ReaderError 两种返回经 client 转 ReaderFailure；资源错误保持 resource scope；正文/资源字节拒绝非 ArrayBuffer。 | 加载/资源失败流程；本轮没有扩展格式/UI 验收范围。 |

没有将“新进程 restore 后再次提交旧 revision”的拒绝列为缺陷：现有 coordinator 初始化 committed revision，后续 update 递增，正常调用并不重写已恢复的同 revision。也未把尚未交付的格式工具栏/会话 UI 当作原生代码缺陷。

## 生产测试入口排除

本轮中途 `main.rs`、`build.rs` 和测试配置发生外部改动，已重读最终版本并重跑检查：

- `Cargo.toml` 默认 feature 只有 `custom-protocol`；WDIO crate 为 optional，仅 `native-test` 启用。
- 最终 `main.rs:15/23/258/276` 的 Sample、preflight_samples、native_test_register、native_test_request_close 均受 `native-test` 条件编译保护；410–434 行才装测试插件/测试 handler，435–454 行生产 handler 不含它们。
- `build.rs` 的 AppManifest commands 只有在 `CARGO_FEATURE_NATIVE_TEST` 存在时加入上述测试命令。
- `capabilities/main.json` 无 WDIO 或 allow-preflight/native-test 权限；生产 `tauri.conf.json` 只启用 main capability，未启用 withGlobalTauri；专用测试配置才添加对应测试权限。
- 预检 samples bundle 资源已从生产 `tauri.conf.json` 移到 `tauri.native-test.conf.json`；M1 测试配置使用独立 identifier。

这是源文件/配置和编译分支检查，不是最终发布包的符号、端口、全资源清单或安装验证。完整发布资源检查留给协调后续指定范围。

## 执行的现有检查

在工作区执行，没有新增脚本或测试：

```sh
/Users/newmac/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml --locked --offline
/Users/newmac/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml --locked --offline
/Users/newmac/.cargo/bin/cargo check --manifest-path src-tauri/Cargo.toml --features native-test --locked --offline
```

首轮结果：13/13 tests 通过，default check 与 native-test check 通过。发现外部 main/build/config 更新后，针对最终快照复跑相同三条命令，结果仍为 **13/13 tests、default check、native-test check 全部通过**；复跑测试 8.02 s / 执行 0.07 s，两个 check 分别 6.12 s、16.03 s。工具链 `rust-toolchain.toml` 为 1.100.1，目标为 aarch64-apple-darwin。本轮未执行新 TS 动态脚本，NativeResourceScope 的取消组合未被当前 Cargo 测试覆盖，因此不能以 Rust 全绿否定 RN-02。

## 快照与并发变化

实现处于并行接线中，HEAD 只能作参照；复核时 HEAD 为 `e2515a8a64ad50eeb85c690d3fa34a7ec7169bb5`。问题所依赖的 resources.rs、scope.ts 以及以下 core 文件起止 hash 一致。最终源码/配置 SHA-256：

```text
d95f5ebc0145402ccf0573a61a2ff24ade1bafbcb04a66c4f50bcd3b4aeaf083  src-tauri/src/broker.rs
e120a277a1055bcb020cad1b6ec5df0df5fa74d8e0704b66614da0f1036612d0  src-tauri/src/registry.rs
22485f64d2cda353be61b94ad576ec7de65f95c0c553343f4a479a08358bd236  src-tauri/src/resources.rs
5f0f6549d577d5355dbc653db256e8c2e1d54badb48d1a00aa479eb54544a27a  src-tauri/src/session.rs
bc875dca4b80e4af4091cf23d69fe2530230bdccc3b72c0bd39f1d6ab10e1421  src-tauri/src/links.rs
ab4b3ae4f590fb4d45015f510456976073a6712dd91e22235ed3f4e0bed584aa  src-tauri/src/error.rs
374d60ba7461dff2abe6029b02338dd0a01f8f868c9bf7a8cfd0518eb310c831  src-tauri/src/main.rs
2e097e45e4f310ca57ab5312bcc1f53a18818cb5b999ae9a6e89527de6b4badc  src-tauri/Cargo.toml
c4338d484ef96c3cf803859ff06b63135941ce6b88a300da32f1e182e105472a  src-tauri/Cargo.lock
742ebfe57ea1e1103b5720bb6aefdd443c2b60c44a282df0c2389a349dc26a31  src-tauri/build.rs
9e646beafdad2db1f4106967497c6c91904dee275ee4f46071ed5619df3f2780  src-tauri/tauri.conf.json
839f77baf1617fbb5e4e0e344db0d5ca31636257cfb5a84ede77291d4ab84971  src-tauri/tauri.native-test.conf.json
9053ae83d9a781a53104440bdf2a5e601a54587e4b7d2c0534e965cb88c4abf9  src-tauri/tauri.m1-test.conf.json
174b69491de46fad385af4ace5acee9c10b487e64ae1f7542c9d51874c59fbb4  src-tauri/capabilities/main.json
843f59e68ee3119236fc4ea16dfbac63a53f3fed4a3d0d7365cd3d0554e52472  src/native/client.ts
52d0de54c7cb4e4c8d0f9651f34971454fe406c4638f48c7b738e77f2172827e  src/app/native-document-source.ts
9109d2b497f4bee01be43fcc389d9212d01bebd029c93c8f09ef9de39c32e02c  src/resources/scope.ts
a9276b4ed039877a9beff806a75db60c4930a19a41cf21c4cdfc36adcfc2d6f5  src/resources/contracts.ts
74b0537198a0feb510e70d7274eb0552d55c2b807254bb8078f1361376661873  src/resources/markdown-service.ts
131155e7f3ae00b58c14c596f7f1c0edeec6e132881b9feb765fa43c46731829  src/shared/scope.ts
```

下列外部改动已观察到，初读 → 重读；报告中的 main 行号使用重读版本：

| 文件 | 初读 SHA-256 | 重读 SHA-256 |
| --- | --- | --- |
| src-tauri/src/main.rs | b25e1f5d300c4a6c99b8f73512b82c0f8094a1081c31fc4c91c3065063998f70 | 374d60ba7461dff2abe6029b02338dd0a01f8f868c9bf7a8cfd0518eb310c831 |
| src-tauri/build.rs | ae50f65f94a97b9475348df76355a004da42239ecf7fe91b2717391ce1cca424 | 742ebfe57ea1e1103b5720bb6aefdd443c2b60c44a282df0c2389a349dc26a31 |
| src-tauri/tauri.conf.json | b3e1f953670fb71aff0d716da2bb9bd967d198190a0ba8a48c79b65fe9314e9a | 9e646beafdad2db1f4106967497c6c91904dee275ee4f46071ed5619df3f2780 |
| src-tauri/tauri.native-test.conf.json | 0d3c3b70946907a1c98ddbb4662f88cdcccbe931604c911558bf242a78222f64 | 839f77baf1617fbb5e4e0e344db0d5ca31636257cfb5a84ede77291d4ab84971 |
| src-tauri/tauri.m1-test.conf.json | 6523303917237b43bada021d9972a1a9cfbc74fe5c44a6c5731194d3c7ae6944 | 9053ae83d9a781a53104440bdf2a5e601a54587e4b7d2c0534e965cb88c4abf9 |

发现交由协调分派给 M1/M6；本 reviewer 不接管修复。外壳交互的后半段 review、真实格式/UI、最终发布包资源/预算不在本轮结论内。

## 2026-11-30 修复复查：RN-01 / RN-02 关闭

在完成独立 M3 小报告后，按协调追加的明确范围，只读复核 M1 的两项修复及已有回归。**RN-01、RN-02 均有代码和实际测试证据，关闭原问题**；上文保留为首次审查历史，不再表示两项仍未修复。本复查未修改源码或测试，也未新增系统/网络探测脚本。

### RN-01：关闭

- `src-tauri/src/resources.rs:73–87` 不再要求人为截断的 512-byte 前缀完整 UTF-8；前缀只用于识别 SVG 开头。随后从复位的文件 handle 执行完整 UTF-8 读取验证，不把截断前缀中的替代字符作为最终 SVG 内容。
- 既有 `svg_sniff_allows_multibyte_sequence_across_prefix_boundary_but_rejects_invalid_utf8`（235–263 行）构造前 511 bytes ASCII 后接中文，先明确断言前 512 bytes 不是完整 UTF-8，再经真实 Broker `resolve_resource` / `read_resource` 验证完整原始字节一致。另一个含 `0xff` 的完整非法文件仍返回 `INVALID_UTF8`。
- 独立运行完整已有 Cargo 测试 **14/14 通过**，其中包含这项新增回归。关闭的是“合法 SVG 因 MIME 前缀截断而误拒”，不扩展为整套 SVG/资源发布验收结论。

### RN-02：关闭

- `src/resources/scope.ts:8–13/120–153` 将缓存从单 promise 改为 `ResourceJob`，共享自己的 AbortController 和消费者计数。`resolve` 40–45 行及 inline 115–117 行的底层 load 不再捕获首个 waiter signal。
- 每个 waiter 经 `join` 单独监听取消；仍有消费者时不取消共享读取。最后一个未完成 waiter 离开时仅按 job 身份移除该缓存并中止 job；失败回调同样检查 `cache.get(key) === job`，不会让旧任务迟到的失败删除新 retry。scope dispose 仍取消全部 job。
- 现有 `tests/domain/native-source.test.ts` 63–98 行新增三项实际通过的 deferred 回归：单请求取消后新请求成功、旧字节迟到不替换成功缓存；并发 A 取消不影响 B，后续读取命中同一成功 URL；第一次读取失败后可重新读取成功。原有共享图片最后消费者才 revoke、重复 dispose/迟到 lease 释放测试仍通过。
- 独立定向运行 native-source **10/10 通过**；随后独立运行已有 domain 配置，**6 个文件、66/66 通过**（841 ms），确认其余基础逻辑未回归。此结论针对已报告的取消/失败缓存问题，不代替未执行的真实 GUI 或原生 IPC 集成。

执行命令：

```sh
/Users/newmac/.cargo/bin/cargo test --manifest-path src-tauri/Cargo.toml --locked --offline
npx vitest run -c tests/domain/vitest.config.ts tests/domain/native-source.test.ts
npx vitest run -c tests/domain/vitest.config.ts
```

复查源码/回归文件起止 hash 一致：

```text
87799dabde2c6915b857ba52dab2b8653cdebc7d27a7657b576af1e0541a44e3  src-tauri/src/resources.rs
25fd5ada6e47ef0f7acc5a19b502caf74b5eed1f1d03d592e6b4b1ca8c029cd2  src/resources/scope.ts
8899eefdbfd78897648ffcaa24a46d1858d027dbb89cfda4edc7e7fdae4d87f0  tests/domain/native-source.test.ts
```

与首次快照对应变更：resources.rs `22485f64…` → `87799dab…`；scope.ts `9109d2b4…` → `25fd5ada…`。M3 产品层另有三项待协调分派，见 `review-m3.md`，不与 RN-01/RN-02 的关闭混同。
