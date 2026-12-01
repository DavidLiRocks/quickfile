# Fast File

基于 Tauri 2 的本地只读文件阅读器，支持 PDF、Markdown、静态 HTML。Markdown 提供源文/预览对照及离线图表；左栏管理多个文档、pin 和阅读会话。

0.1 正在实施与验证，实际阶段状态和已知问题见 [实施追踪](docs/0.1/implementation/execution.md)。功能范围以 [0.1 规格](docs/specs/0.1/README.md) 为准，未验证项不能视为已交付能力。

2026-12-01 的安装候选为 `69009fe1385c`。三格式阅读、离线图表和多文档交互已有实际应用验收证据；当前内存超出规格预算，最终版计时及滚动长任务录制尚未完成，因此仍为验收候选。完整结果见 [验收记录](tests/acceptance/validation-draft.md)。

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
cargo test --manifest-path src-tauri/Cargo.toml --locked
npm run build
npm run assets:verify
npm run budget:report
npm run tauri -- build --target aarch64-apple-darwin
```

`npm run release` 执行带输入指纹检查的正式 arm64 打包，将 `.app`、DMG、源码与产物哈希、构建日志、离线资源和许可证清单保存到 `artifacts/0.1.0/<指纹>/`。该命令不执行公证；签名状态以实际 `build-receipt.json` 的 codesign 输出为准，产物生成也不等于功能和性能验收通过。

默认 `build` 只包含产品入口，不带预检页面和样本；`build:preflight` 生成离线技术预检入口。`test:integration` 自动构建预检后执行 Chromium/WebKit 测试；`test:native` 构建带专用测试 feature 的应用并驱动真实 WKWebView。测试驱动、注册辅助命令及其权限不属于正式产物。

各格式的独立测试与验收证据见 [技术实施文档](docs/0.1/implementation/README.md)。Playwright WebKit 的结果与真实 WKWebView 的结果分别记录。

## 文档

- [产品规格与验收标准](docs/specs/0.1/README.md)
- [技术架构与实施计划](docs/0.1/implementation/README.md)
- [Markdown 图表格式、样例及兼容边界](docs/specs/0.1/diagram-support.md)
- [阶段、实施 chat 与问题修复进度](docs/0.1/implementation/execution.md)
