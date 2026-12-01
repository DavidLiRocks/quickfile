# M02-0 增量审查：共有资源/链接边界与默认构建隔离

日期：2026-12-01（Asia/Shanghai）。本轮只读生产代码，仅写审查附件和临时测试工程。未执行正式构建、修改自动生成权限、锁文件、产品代码或现有验收记录；未重复 AC 表，也未审查并行 M1 的领域/会话功能。

**结论：本轮限定范围内未确认新增代码缺陷。** 001–004 保持 closed。PDF/HTML 共用的根目录、symlink、CSS base 与 FIFO 拒绝样本通过，8 项现有定向 Rust 回归通过。默认 feature/handler/capability 的静态配置一致；正式安装产物的实际 invoke 隔离仍为 **unverified**。

## 1. 版本与证据范围

| 文件/对象 | 实际审查指纹 |
| --- | --- |
| `src-tauri/src/resources.rs` | `d948405f94f1398688c8f15989cb61caf6d10e354c03e66e52ec266f0f639390` |
| `src-tauri/src/links.rs` | `2cf5c6c01e3c792b67dfff5936df3959bcfbdb26404e93900d1938f656b98577` |
| `src-tauri/src/broker.rs` | `97680a04de35e78f5166eb336901bf9187b6548d7f6a8487bcc19516d1216878` |
| 静态 handler 审查的 `src-tauri/src/main.rs` | `9bf05bc4bab2ef54e7b434b4acf0e632371268d99fba0168202f86181d6c313d` |
| `src-tauri/build.rs` | `24931bf5ea0e02e20f188a5e89d9e9ea8c8361737f2636e49c93b2e0f6f9fdb8` |
| 本轮最终读取的 `tests/native-02/evidence/default-isolation.json` | `06fd0be2577036e98c65cc92a0d6cae2ddc7e2f3bd359f6dc776d8498f1b839e` |

动态资源/链接验证先冻结文件字节到临时工程，再编译运行，避免并行编辑改变被测代码。该测试使用 registry 的 M0 指纹 `c231b095d70adf81baa8da065b974b83eb33e79229d909e4c3e3150b41f37740`；后续静态证据扫描时 registry/main 已有并行改动，差异分别记录于 JSON，不作为 M0 缺陷，也不把旧二进制指纹套到 M1 源码。全部测试模块指纹见 [native-boundary-probe.txt](./native-boundary-probe.txt)；配置/证据扫描指纹见 [default-isolation-review.json](./default-isolation-review.json)。

## 2. 共有读路径审查与独立验证

- `resources.rs:27–44` 的单次 URL 解码及禁止绝对路径、网络路径、反斜线、冒号、NUL、残留百分号规则未因新解析器放宽。`passive_path` 第 50–90 行逐分量处理相对路径与 symlink，越过根的 `..`、绝对 symlink 和超过 40 次的 symlink 链拒绝。最终读取仍用原 `Dir` capability，未改为 ambient 路径读取。
- `resources.rs:164–180` 只接受当前 scope 内已登记且 MIME 为 CSS 的 base，使用已归一化 CSS 实体所在目录。父样式的目录可影响相对解析，不能改变资源根。`links.rs:99–126` 同样使用原 scope 根解析本地文档链接，再通过该 capability 打开父目录；新流程没有省略手势消费、类型校验和登记步骤。
- `resources.rs:188–203` 与 `broker.rs:87` 附近的最终打开使用 nofollow 和 `O_NONBLOCK|O_NOCTTY`，先核对普通文件再进入 MIME/内容读取。新路径解析用 metadata/read_link，不再为 canonicalize 最终目标而先阻塞读取 FIFO。

[独立探针](./native_boundary_probe.py) 在 **native-02 disabled** 的程序中分别建立 PDF 与 HTML 的旧内容读租约，实际验证：

| 样本 | 实际结果 |
| --- | --- |
| 普通图片、`./`、根内 `css/../image.png`、相对文件 symlink、相对目录 symlink | 可读，指向同一资源的路径复用 token |
| CSS 的 `../`、嵌套 import 的 `../../`、指向不同目录的 CSS symlink | 在根内按真实 CSS 实体目录解析；带不同标记的图片字节确认未错用原 symlink 目录 |
| 非 CSS base、伪造 base、另一租约的 CSS resourceId | 全部拒绝，未借另一 scope 扩展 base 授权 |
| 越根 `..`、相对 symlink 逃逸、绝对 symlink、循环 symlink、单/双重编码逃逸、远程/绝对路径 | 全部拒绝；绝对 symlink 即使目标在根内，旧 cap canonicalize 与新流程也同为拒绝 |
| 根内本地文档 symlink 与外部文档路径 | 根内正确登记同一规范身份，越根/危险 scheme 拒绝 |
| PDF/HTML 各自的最终资源 FIFO、最终文档链接 FIFO、中间路径 FIFO | 六种情况均在 250 ms 观察窗内拒绝，无写端/救援连接；FIFO 仍存在 |
| 结束租约后访问资源与链接 | 旧授权失效 |

另独立运行生产模块现有定向测试：`broker::resources::tests::` **3/3**，`broker::links::tests::` **1/1**，`broker::tests::` **4/4**。只运行这 8 项，未重跑保存、窗口、全库或 M1 未完成功能。原始输出和完整命令组织在上述探针及日志中。

```sh
/usr/bin/python3 docs/0.2/implementation/review-m02-0-attachments/native_boundary_probe.py
```

这些结果确认固定版本的实际磁盘边界与不等待 FIFO 写端的行为；不把该轻量程序当作 Tauri 安装、真实 PDF/HTML 渲染或 WKWebView 验收。

## 3. 默认隔离：字节、静态配置与真实调用分开记录

任务开始时，隔离 JSON 指纹为 `62508224559095d09cdebf3543aa3ccb1a2622b7ce45d2477cdfc4453f9fcda8`，记录二进制 `bc071d9d…` 的 6 个 prototype command 字符串为 true。**这只是字节存在的观察**：字符串可来自命令描述、ACL/schema 等元数据；没有实际调用证据，不能据此判定已注册 handler 或已获授权。本轮没有将该旧记录报成可执行漏洞，也没有推断其具体字符串来源。

审查期间实施方刷新了记录。最终审定的 `06fd0be2…` JSON 声明默认二进制 `01cbd620a6b309968b20e34f704d042bbbd4fc03af6ce4a73c96d6a2b4f575f2`，20 个 prototype/test command 字符串均 false、匹配函数符号为空。本 chat 独立只读检查了 `/tmp/fast-file-native02-target/debug/fast-file`：

- 文件 SHA-256 与新记录**完全相符**；逐一扫描记录的 20 个命令字节串，均未检出。
- `/usr/bin/nm -Uj` exit 0，逐一匹配这 20 个命令名，函数符号匹配为空；读取期间该二进制字节不变。[符号检查证据](./default-symbol-review.json)。这仍是静态二进制检查，不是 invoke 测试。
- 工作区另一个 `src-tauri/target/debug/fast-file` 的指纹不匹配该候选，其中能看到部分旧测试命令字符串；未把它当作同一默认候选或据此指控权限泄漏。

[静态检查脚本](./default_isolation_review.py) 也独立核对：默认 feature 闭包只有 `default/custom-protocol/tauri/custom-protocol`；默认 `main.rs` handler 分支只列原有 17 个命令；正式配置只选 `main` capability，其权限没有授予原型/测试命令，且限定主 WebView。`build.rs` 对原型/测试命令的生成与残留描述清理由 feature 门控。`withGlobalTauri=false` 仅作配置核对，不把它当成 IPC 授权边界。

**真实安装包可否 invoke 这些命令：unverified。** 新旧记录均明确说明没有手工调用正式安装产品 IPC，本轮同样没有启动正式安装包或进行真实 invoke；不把 cfg/ACL 正确、字符串或符号缺失写成“运行时隔离已实测通过”。源清单相对当前并行 registry/main 的差异已标记，二进制证明不跨指纹继承。

```sh
/usr/bin/python3 docs/0.2/implementation/review-m02-0-attachments/default_isolation_review.py
```

本轮没有确认需要新增 RV02 缺陷编号的行为；运行时隔离证据缺口保留为待验，既不虚报执行，也不提前宣布完整 M02-0 或发布隔离验收通过。
