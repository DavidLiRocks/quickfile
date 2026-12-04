# M03-0 可复核入口

从项目根执行，使用已安装并锁定的依赖；无需安装app或改变系统注册。

```sh
node tests/m03-0/verify.mjs
node tests/m03-0/capture-baseline.mjs
node tests/m03-0/record-command.mjs native-preflight node tests/m03-0/native-preflight.mjs
node tests/m03-0/record-command.mjs scale-preparation node tests/m03-0/scale-preflight.mjs
node tests/m03-0/scale-fixtures.mjs manifest 10000
node tests/m03-0/scale-fixtures.mjs generate 1000
node tests/m03-0/scale-fixtures.mjs generate 10000 missing
node tests/m03-0/scale-fixtures.mjs generate 20 ten-diagrams
```

verify顺序运行计划审计、Rust/TS契约/参考模型、原件生产解析器基线和采集器自测、真实Broker限制复现。日志/结果写入独立时间目录，不覆盖旧证据。cargo路径由record-command扩展到当前机器~/.cargo/bin。native-preflight只在OS临时目录编译/执行Swift边界测试和C observer的--self，不启动应用、不证明产品进程归属。

生成器只在OS临时目录创建自己的mkdtemp目录，每种文件模板一次生成，逐文件reflink/复制，不接受用户指定输出路径；manifest给出root供实际产品测试使用。generate保留该临时树，调用方负责测试后只清理该root。scale-preflight自动完整验证20/1000/10000并清理自己的树，保留完整manifest与报告。manifest不创建源目录万文件。seed=0x03002026（50339878），13格式，固定10%固定/90%阅读，中文/emoji/长名/跨目录同名；每个标准文本/九代码100KiB，Markdown1000行。SCALE的HTML100KiB/PDF2页是列表负载；正式RENDER-STANDARD的HTML500KiB+2MiB资源/PDF约10MiB200页继续调用旧performance/fixtures入口，不能把前者冒充后者。

原件SHA/字节/物理行数取已有manifest（末尾换行不新增一行），原文件不改。preview-baseline.test.ts断言当前已知CSS_UNSUPPORTED和Mermaid首图前置拒绝，后续修复阶段应将其归档为历史基线并接正式正向/安全反例/完整产品门禁；不能为了让基线测试常绿保留产品缺陷。native-baseline.rs同理：通过只证明复现PDF range/transfer限制，修复由025/027/028/029接管。

performance-report.test.mjs的20个1…20ms值全部为synthetic-tool-test，只验证nearest-rank第19项、median=10.5、失败/timeout/cancel保留、不同分组不混池；没有产品速度结论。旧model测试和C helper也不代表0.3 P95/RSS/30min长稳通过。

运行构建与Rust检查须串行：npm run build可能重写dist，Tauri generate_context同时遍历会受影响。建议先build完成再cargo test；保留任何失败原始日志并记录修正，不覆盖。
