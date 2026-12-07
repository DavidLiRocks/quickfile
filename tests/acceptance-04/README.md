# QuickFile 0.4.0 集成验收入口

与每条结果一起保留 AC 编号、候选版本和源码指纹、DMG 和主程序 SHA-256、安装路径、macOS 版本和设备、样本清单 SHA-256、执行层、观察记录和结论。原始文件、截图和日志放在忽略目录 `test-results/0.4-validation/`。 [验收表](../../docs/specs/0.4.0/acceptance.md) · [验证方案](../../docs/0.4/implementation/07-validation-and-release.md)

## 公开基线和候选验包

以下命令可从普通工作树运行。脚本只读挂载 DMG，以 `ditto` 复制到系统临时目录，核对脱离 DMG 的副本并卸载卷。运行时证据单独采集。静态验证完成后，报告中的临时副本可供进一步取证或清理。

```sh
out=test-results/0.4-validation/baseline
mkdir -p "$out"
gh release download v0.3.1 --dir "$out" --pattern 'QuickFile_0.3.1_aarch64.dmg*'
node scripts/verify-release-install.mjs \
  --published-dmg "$out/QuickFile_0.3.1_aarch64.dmg" \
  --checksum "$out/QuickFile_0.3.1_aarch64.dmg.sha256" --version 0.3.1
```

候选构建保留原接口 `node scripts/verify-release-install.mjs /path/build-receipt.json`。同批更新资产就绪后，附上五个参数。公钥是 updater 配置中的 Tauri Base64 单行，或 Tauri CLI 生成的 `.pub` 文件。URL 按对应版本的 Release 标签和归档文件名独立确定。测试包可使用本地 URL。

```sh
node scripts/verify-release-install.mjs /path/build-receipt.json \
  --updater-archive /path/QuickFile.app.tar.gz \
  --updater-signature /path/QuickFile.app.tar.gz.sig \
  --updater-manifest /path/latest.json \
  --updater-public-key /path/tauri-public-key.txt \
  --updater-asset-url https://github.com/DavidLiRocks/quickfile/releases/download/v0.4.0/QuickFile.app.tar.gz
```

报告绑定 receipt 摘要、DMG、独立 app、包内 app、arm64 主程序和已签名的内嵌扩展。`comparedFiles` 沿用旧审计的逐项格式，`comparedExecutablePaths` 记录已核对的可执行文件路径。带 updater 参数时同时验签归档、验证可信注释的候选版本、核对 `darwin-aarch64`、URL、清单和 app 的最低系统版本，并比较解包的 app。正式产物还需核对构建时实际注入的端点／公钥及锁定插件配置，再使用公开的版本专属资产和稳定端点重新取样。把下载后的实际清单和归档送回同一验证入口，并记录资产 URL 和公开时间。

2026-12-07 在 Apple M6 / macOS 27.2.1 (26B7131) 验证了 GitHub 公开 v0.3.1 DMG。SHA-256 为 `f7ebb5d01c2298a1118c54da2e1e93c9187e76ed5aa02beba608287b7e4b5cf3`，主程序为 `b50e6e85a50e4b86406f22b57192c46f0af8a77b5f3e029dc6403df2360a490f`，Quick Look 为 `f8c15b784b5429671b1f1b4bac25b06a29fcbb539bd49bc13eab849194bf80ef`。30 个包内文件及 19 个扩展资产已核对，版本 0.3.1，最低系统 13.0，arm64，ad-hoc。公开资产为 DMG 及其校验和。另以临时 Tauri 密钥为相同 app 打测试 tarball，验证签名、版本绑定和包对比入口。 [v0.3.1 Release](https://github.com/DavidLiRocks/quickfile/releases/tag/v0.3.1)

## 隔离安装和系统调度

在 Apple Silicon 上用 Virtualization.framework 的一次性 macOS VM（例如 UTM 的 Apple Virtualization 后端）。用解锁的 guest 桌面和独立测试用户，给 guest 足够的本地磁盘。使用 VM 的复制或快照功能保留清洁状态。通过 guest 内下载或单向复制传入候选、验包记录和仓库，禁用宿主主目录或 `/Applications` 的可写共享。全套测试使用正式 ID `dev.quickfile.reader`、原扩展 ID 和 guest 内 `/Applications/QuickFile.app`。

`node tests/acceptance-04/guest.mjs check` 核对 Apple Virtualization 机型、桌面 UID 及解锁状态。`open`、`quicklook`、`pin` 和 `snapshot` 各自在执行前进行同样的检查。`HOME` 覆盖只改变部分路径。同机测试账户仍能看到共享的 `/Applications`，其注册结果可能解析到宿主正式 app。临时目录或更换 bundle ID 可用于 IPC 和性能诊断，正式身份及宿主调度验收使用 VM。 [native-02](../native-02/product-runtime.mjs) · [Quick Look 验证](../quicklook/README.md)

1. 从清洁状态记录 PDF、Markdown、JSON 和其他扩展的默认应用。将公开 0.3.1 DMG 内 app 拖到 **guest** 的 Applications，启动并用 `node tests/acceptance-04/install-fixtures.mjs` 生成的文件建立会话，设置固定项、位置和偏好。用 Finder“全部更改”把一个类型切给 QuickFile，保留其余类型作为控制组。用尽量相同的合成会话设置一个替代应用版本作为还原对照。
2. 退出基线，以 Finder 用 0.4.0 基础 DMG 替换同一路径。首次启动前后用 `node tests/acceptance-04/guest.mjs snapshot` 记录目录身份、签名、扩展、系统读回和会话摘要。逐项核对文件路径、固定顺序、活动文档、阅读位置和偏好。原样保留已有和非 QuickFile 的 handler。基线脚本硬编码 `/Applications/QuickFile.app`，且主动设置 handler 和启用 Quick Look；它适用于 guest 内主动设置旧版绑定的对照。 [旧安装脚本](../../scripts/install-macos.sh#L137)
3. 选 PDF 和实测可独立绑定的 JSON 或其他类型，记录设置回调、系统回读路径及实际 Finder 双击启动的 app/文档。实测系统取消、外部替代、迟到回调和旧应用消失。用 guest 的快照隔离「同 ID 多副本」和“移除上一应用”场景，完成后恢复快照。记录普通新装、从基线迁移及应用内更新三个路径的逐项 readback。
4. 从 Finder 分别对两种 Markdown 扩展名按空格，检查标题、正文和表格。保留前台截图和 `guest.mjs snapshot` 的同 ID 扩展路径、UUID 和启用状态。补采实际系统面板可复用下面的现成宿主。查看图片确认正文，Finder 交互单独计数。
5. 在同一候选源码上构建 0.4.0 测试基础包及较高稳定版的测试包。只在测试配置注入该 guest 的临时更新公钥和端点。当前夹具使用 HTTP loopback，需对应测试 updater 配置允许它。基础包和高版本分别记录签名、build receipt、配置差异和启动路径。更新测试路线使用 `node tests/acceptance-04/update-server.mjs /path/latest.json /path/QuickFile.app.tar.gz 4417 ok`，默认端点为 `http://127.0.0.1:4417/latest.json`。相同入口可选择 `missing-manifest`、`rate-limited`、`interrupted` 或 `altered-archive`。
6. 从同一 0.4.0 guest 快照分别进行手动立即重启、正常退出后启动、取消退出、保存失败及关闭自动更新。错签名、签名绑定版本与清单不符和安装目录不可写各跑一遍。需要准备后中断、交换后中断、最终签名验证失败、外部替换竞态及重启失败的场景使用候选提供的原生故障注入接缝，并保留事务和错误记录。每次观察重启后的版本、bundle inode/签名、当前替换对象、会话、偏好和默认应用。成功后复做步骤 4。故障回滚以原应用可启动且用户状态正确为证。

```sh
(
  set -eu
  node tests/acceptance-04/guest.mjs check
  node tests/acceptance-04/guest.mjs quicklook \
    /path/generated/quicklook-inputs.json test-results/0.4-validation/quicklook
)
```

## 检索数据和时延采集

`node tests/acceptance-04/search-fixtures.mjs generate text` 生成 1,000 个 16 KiB UTF-8 文件。`mixed` 生成 950 文本和 50 份四页文本层 PDF，`mixed-control` 将末项替换为无文本层 PDF，`stress` 生成 10,000 份文本。复用 0.3 规模清单的固定种子、分组和路径框架，以及既有 PDF 构造器。每个清单含预期文件 ID 和顺序、未入列的邻居、文件哈希和分组。使用 `verify /path/manifest.json` 可逐文件验哈希，并用系统 grep 对照源文和 OR 结果；PDF 正文搜索由已安装产品验收。

### GitHub macos-15 已安装候选

在两个独立的临时 runner job 中分别跑 `text` 和 `mixed`。每个 job 从最终待验 SHA 检出，先安装同一批已经静态验包的候选，然后以英文桌面、空白 QuickFile 会话运行。批次入口要求 QuickFile 起初已退出，拒绝非 VM 或已有文档的会话。迁移和 Finder 验收可以使用各自的 job。

```sh
node tests/acceptance-04/run-installed-search.mjs \
  "$QF_INSTALLATION_EVIDENCE" text test-results/0.4-validation/installed-text 20
# 在另一台全新 runner 安装同一候选后
node tests/acceptance-04/run-installed-search.mjs \
  "$QF_INSTALLATION_EVIDENCE" mixed test-results/0.4-validation/installed-mixed 20
```

脚本通过 Launch Services 入列，等待应用落盘后正常退出，复用 `guest.mjs pin` 排序，再启动并用 ⌘⇧F 聚焦搜索。每场景先跑一轮探针，探针通过后独立采集 20 轮。传入 `1` 可只跑探针。上传整个输出目录，包括失败路径。每个报告的 `axFrames` 保存运行中读到的真实侧栏层级，包括输入前、查询中和终态的原始行。

输入反馈优先轮询侧栏搜索区。清空反馈还核对搜索状态和清空按钮已消失，以及固定列表首行恢复到合成对照文件。识别不到预期层级时使用完整侧栏轮询。每场景首个样本在记录端点后补读完整侧栏作交叉检查，出现不一致则记为 `unverified`。报告中的 `axReadNs` 是最终一次 AX 读取耗时，`axFeedbackReadTotalNs` 是该阶段所有局部读取累计耗时。两者都包含 AX IPC 等待，端到端上界仍从键盘事件发出前计时。

| 证据 | 采集范围 |
| --- | --- |
| AX 首项与计数上界 | 两个库各跑路径首项、常规正文首项、全量、输入和清空。纯文本另外跑末尾、零结果和高密度。混合库另外跑正文与 PDF 混合命中和纯 PDF 命中。首项取本次查询下侧栏 AX 暴露的完整绝对路径，未命中的对照行须消失。终态使用精确的 `Results (N)`／`No matches`。含未完整项的终态记录为 `partial`，保留实际和预期计数，批次判定未完成。去抖包含在上界内，屏幕绘制另行验证。 |
| 完整 live 列表 | 报告核对应用保存的完整顺序和 fixture 字节。AX 只读虚拟列表中已暴露的控件，当前窗口的完整 live 列表和全量结果顺序记为 `unverified`。 |
| 独立 native／WK | 混合库的文本队列结束、精确 grep／PDF 生命周期和取消，以及 WK 完整投影顺序及交互干扰需要单独采集。可用 `npm run test:rust -- list_search` 对照 Rust 行为。单列结果与执行层，浏览器模型与已安装 WKWebView 使用各自的证据。 |

### 手工 AX plan

1. 在 guest 的清洁快照安装验过的候选。使用真实 Launch Services 批量输入合成路径。首次恢复只测这套合成列表，退出后用 `guest.mjs pin` 依据候选实际登记的 ID 划分 100 固定和 900 阅读项，随后重新打开。
2. 将焦点置于阅读列表搜索框，确认完整列表已显示。`measure-search.mjs compile` 编译到稳定的本地路径。若需要，在 guest 为运行终端或采集器授权辅助功能，然后使用 `inspect` 查看实际 AX 树。选择可区分查询状态、真实命中条目和终态的 AX 行，生成每场景一个 JSON plan。目视核对 plan 的 AX 行确实来自候选窗口的可见搜索界面。
3. 用 `measure-search.mjs INSTALLATION_EVIDENCE MANIFEST PLAN OUTPUT 20` 采集。采样前逐文件验哈希并核对持久化会话的完整路径、分组和顺序。采集器将进程 PID、启动时间及映射的可执行文件设备号和 inode 绑定到验过签名和哈希的候选，采样后重复核对。计时从外发键盘事件前开始，到读到符合条件的 AX 行为止。报告保存原试次、超时、观察行及 median/P95/max。校验会读取全部文件，可能预热系统页缓存。持久化会话和局部 AX 行只提供对应范围的证据，完整运行时列表归属仍为 `unverified`，计时作为诊断值留存。
4. 纯文本对 `path`、`early`、`late`、`zero` 和 `dense` 分别采样。混合库使用 `mixed` 和 `pdf-only`，分记 `text-complete`、`first-pdf`、`complete`。用清单预期 ID 逐项核对实际结果和原分组/顺序；AX 首个可见项和数量记录只能覆盖相应观察。切换/IME、连续取消及同时滚动、编辑和保存，使用真实操作单列证据。
5. 资源观测复用 [coalition](../acceptance/performance/coalition.c) 和 [进程采集](../m03-5/resources.mjs) 的归属口径，在动作前、动作期和静置后记录计时和 RSS。按实际 app/子进程记录 FD、grep PID 数、PDF 同时任务数和暂存占用。取消后的 grep 回收、worker lease 撤销及阻塞 I/O 退场用原生时间戳或专用诊断观察单列；轮询看不到子进程的瞬态峰值或精确 lease 边界时保持未验证。

```sh
(
  set -eu
  node tests/acceptance-04/guest.mjs check
  node tests/acceptance-04/guest.mjs open /path/generated/manifest.json
)
# 等待登记完成并退出 QuickFile 后
(
  set -eu
  node tests/acceptance-04/guest.mjs pin /path/generated/manifest.json
  node tests/acceptance-04/measure-search.mjs compile
)
# 重新打开 QuickFile，将焦点置于搜索框并准备好 AX plan 后
(
  set -eu
  node tests/acceptance-04/measure-search.mjs inspect
  node tests/acceptance-04/measure-search.mjs /path/installation-evidence.json \
    /path/generated/manifest.json /path/case-plan.json test-results/0.4-validation/search-case.json 20
)
```

下面的 plan 使用示例 AX 文本。用 `inspect` 检查候选的树层级，以及每行以 tab 分隔的角色、标题、描述和值，再替换选择器并保留对应截图或 AX 行。`searchField` 匹配焦点控件的角色、标题和描述。结果端点要求焦点搜索框的值和过滤容器内的查询标记都等于本次查询。容器选择器须唯一匹配完整 AX 行，端点正则只匹配其后代的完整行。若按键前同一容器内已有相同端点，采集器须观察到端点在当前过滤容器内先消失后出现。

`complete` 使用容器内唯一的明确终态，以及容器内与夹具预期值精确一致的十进制结果计数。从所选 AX 字段移除字面前缀和后缀后比较完整值。界面缺少明确查询、终态或精确计数时，相应结果保持 `unverified`。首个常规文本位于固定组第 5 条，末尾纯文本位于整个列表最后。每个模式的样本和缓存状态分别记录。同一进程循环属于热批次。

```json
{
  "scenario": "path",
  "cacheState": "warm process, local SSD, OS page-cache warm or unknown",
  "timeoutMs": 10000,
  "searchField": "^AX(?:SearchField|TextField)\\t[^\\n]*Reading list search",
  "ready": ["AXStaticText.*Full list"],
  "feedback": ["AX(?:SearchField|TextField).*Reading list search"],
  "results": {
    "container": "AXGroup\\tFiltered reading list\\t\\t",
    "query": { "role": "AXStaticText", "field": "title", "prefix": "Results for ", "suffixes": [""] },
    "completion": {
      "status": { "role": "AXStaticText", "field": "title", "prefix": "Search state: ", "suffixes": [""] },
      "terminal": "Complete",
      "count": { "role": "AXStaticText", "field": "title", "prefix": "", "suffixes": [" result", " results"] }
    }
  },
  "endpoints": [
    { "metric": "first-path", "matches": ["AXRow\\tPath match display\\t\\t"] },
    { "metric": "complete" }
  ]
}
```

观察逻辑的确定性自测可在没有图形权限的环境运行。

```sh
node --test tests/acceptance-04/search-observer.test.mjs
```

## 搜索分词边界复查

设计回看时应为分词加上 U+0085 与 U+FEFF 的跨层对照。Node 的 `/\s/u` 对两者分别为 false/true，Rust 的 `char::is_whitespace()` 分别为 true/false。`/\p{White_Space}/u` 对照与 Rust 一致。若 UI 使用前一种表达式分割 `a\u0085b`，Rust 会拒绝仍包含空白的 token。 [搜索设计](../../docs/0.4/implementation/05-reading-list-search.md#L51)
