# 0.2 实施验证记录

日期：2026-12-01。版本已统一为0.2.0。此页记录实际执行范围，发布状态以当前源码指纹、候选产物和每条AC证据为准。

## 当前状态

产品编辑、实时预览、阅读工作区、检索/PDF工具、系统打开及原生全屏已接入默认产品入口。按独立实施→审查→修复→复查推进；正在收敛关闭清理恢复（RV02-PRODUCT-004）与预览worker重复冷加载（RV02-PREVIEW-001）。尚无冻结的最终安装候选；不以模块测试数替代54条AC验收。

## 已完成的统一检查点

| 检查 | 实际结果 | 范围与限制 |
| --- | --- | --- |
| 全库TS单元 | 54文件、529项通过 | PRODUCT-004及性能修复前检查点，修后重跑受影响项 |
| typecheck / lint | 通过 | lint首轮与验收工具并发读取临时生成文件出现ENOENT，重跑通过；已忽略明确的生成目录 |
| 0.2聚合浏览器 | 234项通过 | shell74、editor14、workspace68、preview8、search16、product54；原生transport替身 |
| 旧格式回归 | MD52、HTML28、PDF16、图表52通过 | Chromium/Playwright WebKit；非macOS WKWebView |
| 设计图 | 21张解析并生成SVG通过 | 当前01–09设计文档与索引 |
| 验收工具自测 | 13项通过 | 工具拒绝/绑定能力，不计为产品AC |

[统一检查点与原始日志](./validation-attachments/checkpoint-before-product-004.json)。首次预览开发fixture因Vite优化/HMR导航导致Execution context destroyed，失败日志与trace保留；聚合脚本改用固定预览构建后完整通过，不把开发环境导航错误当成正文映射断言失败。

## 独立审查

- [编辑器与离开保护](./review-m02-2a.md)、[原生文件服务](./review-m02-2b.md)、[工作区](./review-m02-2c.md)、[产品主链](./review-m02-2d.md)、[检索](./review-m02-3b.md)、[系统与全屏协调](./review-m02-4a.md)。旧M0/M1/Save/TextSession审查在[实施追踪](./execution.md)按提交索引。
- WORKSPACE四项P2在独立冻结快照52浏览器/10单元中关闭；HTML作者布局问题以实际opaque bridge的16项独立检查关闭。
- PRODUCT原001–003触发路径已独立复验通过；CloseGate实际方法另有4项独立Rust对抗检查，含1000次true/false竞争。004清理等待的原始失败与后续复查分别保留。
- 授权磁盘确认以精确pending快照为ACK依据；独立核对再次登记、并发重复确认、取消、同大小不同字节以及旧baseline清理失败，不匹配继续保留预约。
- [预览时延审查](./review-preview-performance.md)保留每类20个原始浏览器样本；超预算和无commit样本未丢弃。HTML原普通样本填充触发布局上限，由准备工具修正，未放宽产品限制。

## 实际默认原生图谱

隔离调度前端导入真实Controller/clients/工作区/EditorHost，使用默认Rust handler与capability，无测试命令或WDIO。最新15项图谱通过BOM/混合EOL逐字节保存、重复登记保留dirty、真实外改冲突、单次覆盖、取消移除、原子重载、系统Quit取消与最终退出；还验证已执行false后丢ACK的幂等重试，以及未执行true挂起后的可见恢复、确定false及迟到旧true拒绝。

最后可见/有焦点回合确认系统全屏actual、纯预览及合成Escape恢复同一EditorView；早期隐藏窗口的失败/未验尝试继续保留。[作者图谱报告](./m02-2d-implementation.md)与[原始结果](../../../tests/product-editing/native/evidence/result.json)注明独立标识、二进制和源码指纹。004改变关闭路径后需重新运行，不继承旧图谱作为修后实证。

上述不等于最终正常安装入口、物理IME/键盘、Finder手选/默认双击或Dock手拖验收。

## 候选与发布门槛

第一次`npm run release`在构建过程中test runner改变，源码指纹守卫拒绝交付；[原始日志](./validation-attachments/release.txt)保留。中间生成的DMG不是冻结候选，不据它给最终包体通过结论。

待生产修复冻结后，重新构建默认arm64 `.app`/DMG，执行只读产物审计、DMG与app内容核对及安装副本签名检查，并绑定候选sourceFingerprint。签名、公证按实际receipt记录，不把ad-hoc签名称为公证。

当前候选的正常入口操作、全进程RSS、冷启动/打开及每类预览20样本P95尚未完成。0.1历史RSS失败与bare-WK平台诊断继续保留，不套用为0.2实测，也不自动修订120/300MiB目标。最终54AC/254检查点见[覆盖索引](./acceptance-coverage-0.2.md)，未执行项保持unverified。
