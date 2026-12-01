# Fast File

基于 Tauri 2 的本地文件阅读与编辑应用，支持 PDF、Markdown、静态 HTML、泛文本和代码。提供阅读列表、固定阅读、源文/预览对照、实时预览和离线格式化；文本修改通过显式保存写回本地文件，PDF保留只读阅读。

当前为0.2开发分支，按独立实施、review、修复和复查推进。范围见[0.2规格](docs/specs/0.2/README.md)，状态及已知问题见[实施追踪](docs/0.2/implementation/execution.md)；最终安装产物、物理输入和性能验收单独记录。

0.1历史候选`69009fe1385c`的内存超预算与未验项保留在[原验收记录](tests/acceptance/validation-draft.md)。0.2覆盖索引见[54项验收追踪](docs/0.2/implementation/acceptance-coverage-0.2.md)，各项以对应候选的实际证据为准。

## 本地开发

首发目标为 macOS 13+ / Apple Silicon。需要 Xcode Command Line Tools、项目 `.node-version` 指定的 Node、`package.json` 指定的 npm，以及 `rust-toolchain.toml` 指定的 Rust。Rust 工具链须在当前进程 PATH 中可用。

```sh
npm ci
npm run tauri -- dev
```

开发服务器仅供开发构建；打包应用使用随包静态资源，不需要 Node 服务、Java 或远程图表服务。

## 检查与构建

```sh
npm run typecheck
npm run lint
npm run test:unit
npm run test:experience
cargo test --manifest-path src-tauri/Cargo.toml --locked
npm run build
npm run assets:verify
npm run budget:report
npm run tauri -- build --target aarch64-apple-darwin
```

`npm run release` 执行版本一致性和输入指纹检查后正式arm64打包，将`.app`、DMG、源码与产物哈希、构建日志、离线资源和许可证清单保存到`artifacts/<版本>/<指纹>/`。该命令不执行公证；签名状态以实际`build-receipt.json`的codesign输出为准，产物生成也不等于功能和性能验收通过。

默认 `build` 只包含产品入口，不带预检页面和样本；`build:preflight` 生成离线技术预检入口。`test:integration` 自动构建预检后执行 Chromium/WebKit 测试；`test:native` 构建带专用测试 feature 的应用并驱动真实 WKWebView。测试驱动、注册辅助命令及其权限不属于正式产物。

`test:experience`顺序执行0.2列表/布局、编辑生命周期、工作区/对话框、实时预览、检索/PDF及产品编辑链路的双浏览器测试，结果写入`test-results/experience-02/`。其原生transport替身和浏览器WebKit结果不替代实际安装产物验证。

各格式的独立测试与验收证据见[0.2技术实施文档](docs/0.2/implementation/README.md)。Playwright WebKit与真实WKWebView结果分别记录。

## 文档

- [产品规格与验收标准](docs/specs/0.2/README.md)
- [技术架构与实施计划](docs/0.2/implementation/README.md)
- [Markdown 图表格式、样例及兼容边界](docs/specs/0.1/diagram-support.md)
- [阶段、实施 chat 与问题修复进度](docs/0.2/implementation/execution.md)
