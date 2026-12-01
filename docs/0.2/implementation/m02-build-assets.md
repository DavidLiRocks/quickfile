# 0.2 构建资产检查点

日期：2026-12-01。主流程施工快照的构建诊断，不是最终候选或安装包预算结论。

以当前产品index.html构建到独立`/tmp/fast-file-shell-02-diagnostic`，按Vite manifest递归累计入口及全部eager JS imports，gzip level 9实测168,280 bytes，低于204,800 bytes外壳预算。该次代码尚未冻结，检索接入及后续改动后必须以正式构建重新计算；不继承此数值到最终候选。

离线清单新增languageAssets，以锁定npm包内原始WASM的SHA-256匹配实际分发字节，覆盖worker动态import可能不出现在顶层entry图的资产。此次诊断构建255个文件生成/全量hash验证通过；故意暂移Go WASM后验证明确拒绝，恢复后再次通过。

| 必需资产 | 锁定版本 | 实际字节 | SHA-256 |
| --- | --- | --- | --- |
| Ruff Python WASM | 0.17.6 | 10,125,268 | `aee635cd86fd718af224d460e786422a76eeae4c59719eb89f6925f9514d39e1` |
| gofmt WASM | 0.7.3 | 272,188 | `24da2e1b76c0ed5e4e3652aab25525ddce2fad95853a519b1e7750df45911c86` |

正式notice生成已补Go/TinyGo/LLVM三份嵌入运行库许可，逐份文本与SHA-256检查通过；npm wrapper许可仍保留。release脚本在构建前检查package、npm lock根、Cargo package与Tauri版本一致。正式候选还须重新生成notice与offline manifest，并验证实际.app/DMG、默认feature隔离及完整包体；本页不提供未测的DMG/RSS/启动或输入P95。
