# M02-4B 验证准备与发布静态审计契约

日期：2026-12-01（Asia/Shanghai）。负责 T04-04/05/07 的验证准备与覆盖审计。共享分支 `codex/0.2-experience`；只写 `tests/acceptance-02/**`、本契约、`m02-4b-implementation.md`、`acceptance-coverage-0.2.md` 及专属附件。不改生产源码、旧 0.1 acceptance、package/lock、构建和发布脚本，不 commit/push/rebase，不撤销他人修改。

执行状态补记：最终当前候选为`6680fc92107ab4abd7ccfe7c6199dc3e2e28296da559a75764a5e447e6deef69`。冻结工具对其实际receipt/app/dist/DMG重新审计，无静态failed；root本份DMG实际内容/隔离copy证据独立绑定。整体仍unverified，54完整AC/254行为检查点均未提升。42871f及fe906均保留superseded/static failed，详情见实施报告与覆盖索引。

## 覆盖索引与状态

以 `docs/specs/0.2/acceptance.md` 的 54 行为来源，逐条保存原场景、通过条件、来源行号/哈希、细分检查点、具体测试路径及行为、缺口和目标证据入口。`tests/acceptance-02/coverage-plan.json` 为机器可读索引，`acceptance-coverage-0.2.md` 为展开后的审查入口。

最终 AC 状态只允许 `passed` / `failed` / `unverified`。目前所有最终 AC 均为 `unverified`。已有 TS/Rust、浏览器、WK fixture、default 原生探针的实际结果单列，并保留执行者、报告、范围与候选限制。测试文件存在、区间声明、作者报告、mock/组件通过均不能将最终 AC 标为 passed。旧候选不继承到当前候选；来源变更使索引失效并要求审查。

`node tests/acceptance-02/audit-coverage.mjs` 只检查 54 项完整性、来源漂移、检查点状态和路径，不启动产品、不推断功能通过。完整 AC 的 passed 必须有每个检查点同一 candidate 的运行证据；聚合不得吞掉 failed 或未验证点。

## 合成样本

`node tests/acceptance-02/fixtures.mjs --out <new-directory>` 生成独立样本集；目标已存在则拒绝覆盖。覆盖 31 个扩展、4 个准确特殊名及负向名称，代码语法/大整数/XML、HTML 作者样式/危险源文、本地资源、BOM/EOL/readonly/外改种子、普通 100 KiB/1000 行、50k/5 MiB 及超限、20 混合文档/10 图。所有正文为合成数据。

manifest 逐文件记录真实 SHA-256、size、逻辑行数或二进制 null、encoding/BOM/EOL、mode、语言/grammar/锁定引擎、预期与所属集合；集合单列符号链接和工作副本变更步骤。生成器不访问用户文件、不修改系统关联或真实会话。外改、移动、权限变化和磁盘故障在未来测试的副本里执行，不在准备阶段制造产品结果。`--verify <directory>` 复核文件字节、模式和集合约束。

## 发布静态审计

`node tests/acceptance-02/audit-release.mjs --receipt <build-receipt.json> --app <candidate.app> --dist <candidate-dist> --dmg <candidate.dmg> --out <report.json>`；没有正式产物时也可无参数执行，结果为 unverified。输入只读，唯一写入为显式 `--out`。不启动/安装 app、不挂载 DMG、不注册关联、不写系统用户会话，不触发构建或覆盖 dist。

复用正式 receipt 的 source-inputs、executable/installer/lock/manifest hash 及 feature/buildMode/target 字段；验证 0.2.0、同一候选、Info.plist、arm64、默认 feature、无 native-test/WDIO/探针、精确 main 权限和关联边界、offline-assets + Vite 图的实际文件/hash/依赖闭包/worker/WASM/notice。正式 `scripts/offline-assets.mjs` 和 `scripts/budget-report.mjs` 仍由 root 在最终构建中执行；本工具只为传入的候选提供只读核对，不重算性能/预算或自动运行 cwd 固定为 dist 的脚本。

`codesign` / `spctl` / `stapler` 只做只读 inspect/verify；按实际退出码和输出记录未签名、ad-hoc、签名无效、Gatekeeper 拒绝及无公证票据，不能把无法验证记成公证通过。静态扫描无命中只证明扫描范围，default 模块的 IPC 拒绝仍须真实产物负向实测。缺少编译 feature/权限证据则对应检查为 unverified，不能靠字符串扫描补成 passed。

## 冻结后交接

等待 root 明确产品主流程冻结和候选指纹后，运行适用的定向/产品/安装检查；源码/依赖/配置/资源变更后重新绑定候选。root 负责正式版本、`npm run release`、完整包体和全进程性能预算。准备阶段不反复跑全库、不启动默认 app、不覆盖主 dist。

最终证据入口约定 `tests/acceptance-02/evidence/<sourceFingerprint>/<AC02-NN>/`，包含 `result.json`、环境、样本 hash、操作/原始日志、磁盘前后 byte hash 和必要截图/录屏。实际用户会话不在此目录复制；物理 IME、Finder/Dock 和系统操作未执行即 unverified。没有当前候选的 P95/RSS 原始记录即 unverified，禁止填估计值。
