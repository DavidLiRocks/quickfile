# 0.2 实施验证记录

日期：2026-12-01。版本0.2.0，分支`codex/0.2-experience`。产品功能和独立代码审查已完成；正常安装入口的完整人工与性能验收仍有未执行项，不能据此宣布54条AC全部通过。

## 实施与审查结果

阅读列表/固定顺序及拖动、跨组方向键、紧凑单行与长名、侧栏/大纲调宽、轻量中线、工具栏/诊断、源文编辑/保存/冲突/退出保护、实时预览、9类代码离线格式化与检索、PDF工具、系统打开与原生全屏均已接入默认产品入口。

已确认的21项代码问题完成独立review→修复→复验。工作区、产品主链、检索和预览生命周期分别见[工作区审查](./review-m02-2c.md)、[产品审查](./review-m02-2d.md)、[HTML检索审查](./review-m02-3b.md)、[预览性能审查](./review-preview-performance.md)；早期保存/基线/M0/M1及系统队列审查按[实施追踪](./execution.md)索引。作者通过数与独立复验分别保留，失败样本没有删除。

PRODUCT-004最终以Controller `eb3c2820…`/Dialog `b0351dec…`独立22/22关闭：等待真实排队操作和最新reader/clear后才恢复；6s超时提供恢复入口，确定false后旧清理不能擦除新EditorView/焦点；人的两次60s决策不计IPC挂起，最终同步提交也核对requestId/epoch。

预览工厂明确拥有一个formatter worker，完成任务跨revision复用，活跃取消/超时和最终dispose仍真实终止。标准JS/JSX用锁定Prettier Acorn，解析不支持才回退原Babel；独立40项输出/非法语法检查及双host worker隔离通过，未改200ms防抖或源文。

## 统一检查

| 检查 | 实际结果 | 口径 |
| --- | --- | --- |
| TS单元 | 56文件、550项通过 | 当前功能实现，含parser/worker回归 |
| typecheck / lint | 通过 | [类型日志](./validation-attachments/typecheck-final.txt)、[lint](./validation-attachments/lint-candidate.txt) |
| 0.2双浏览器聚合 | 264项通过 | shell74、editor14、workspace68、preview8、worker8、search16、product76 |
| 旧格式回归 | MD52、HTML28、PDF16、图表52通过 | 未改变的格式/隔离/位置/虚拟化回归 |
| Rust | default70、native-test70通过 | 当前CloseGate/原生服务逻辑；不是最终正常入口验收 |
| 设计图 | 21张解析并生成SVG通过 | 当前01–09设计与索引 |
| 验收工具 | 14项自测通过 | 工具校验能力，不计产品AC |

[最终聚合原始结果](./validation-attachments/experience-final.json)、[550单元](./validation-attachments/unit-candidate.txt)及相邻日志保留。首轮开发fixture的Execution context destroyed由Vite优化/HMR导航触发，失败日志与trace保留；改固定预览构建后完整通过，没有放宽布局断言。lint首轮与工具临时文件生成/删除并发导致ENOENT，已明确忽略生成目录并复跑通过。

## 时延诊断

12类100KiB/1000行输入，各20次×Chromium/WebKit，共480/480当前revision提交，全部P95≤500ms；包括200ms防抖。调度另独立验证HTML/JS/JSX/Python共160次，P95在211.7–320ms，无格式化诊断，六生产文件与构建资产前后字节一致。原Babel超预算、仅复用仍超预算与旧HTML不适用样本的无commit结果均保留，见[修复报告](./rv02-preview-001.md)。

这是固定浏览器fixture诊断，未替代正式安装WKWebView的P95或完整RSS。MD样本的资源client未实现本地图片读取，NO_RESOURCE诊断保留，不声称完整资源加载终点。WebKit缺少longtask entry时不把空数组当作长任务通过。

## 原生实际结果及限制

隔离调度前端导入真实Controller/clients/工作区/EditorHost，使用默认Rust handler与capability，无测试命令或WDIO。历史可见回合15项曾通过，包括真实系统全屏actual/纯预览/合成Escape恢复同一EditorView，以及丢false ACK幂等重试、未执行true的恢复和迟到旧true拒绝；该二进制不是当前最终安装候选。

当前Controller修复后的default0.2.0回合完成10项前段检查：BOM/混合EOL逐字节保存、重复登记保留dirty、外改冲突与覆盖、取消移除、原子重载、真实false丢ACK后恢复。`product004-final1`仍按实际`failed / Poll timed out`保留：cleanup、baseline/resources/session均已有真实ACK，测试hold的true尚未调用Rust，页面hidden/focus=false，后续前端deadline与观察器未推进；后段恢复、最终退出和本轮全屏为unverified。没有把前段或旧15项算作当前全图谱通过。

M2B在13:26:35（Asia/Shanghai）独立只读观测到锁屏、前台loginwindow、active displays为空；这证明当时可见前提不足，不能倒推每轮失败同刻状态或确证WK暂停机制。详见[M2D最终报告](./m02-2d-implementation.md)和原生诊断附件。未新增权限、伪造visible或降低deadline；自有测试app均已结束。

## 候选与安装

最终候选及源码/二进制/DMG哈希由[候选索引](./validation-attachments/final-candidate.json)绑定；`.app`、DMG、dist、build-receipt、source-inputs、SHA256SUMS和完整日志保存在对应`artifacts/0.2.0/<指纹>/`。默认features不含WDIO/测试命令，离线资产精确SHA清单包含实际worker、parser和WASM。

历史候选`42871f08835a`实际安装内容/签名核对通过，但独立静态审计发现部分发布依赖缺少许可证原文，明确failed并已标superseded。构建已补22个精确版本的npm/Rust许可原文，绑定lock integrity/VCS commit和SHA；另加入Viz内Graphviz/Expat的原文及上游archive hash验证。独立副本内的原文篡改、错误npm integrity、错误Cargo commit均实际被拒绝。旧候选检查不继承给重建候选。

最终候选为`6680fc92107a`（完整指纹在候选索引）。DMG10059888字节、shell174193 gzip字节；新DMG实际安装内容/复制/strict签名再核对通过，独立主静态审计14项、details11项passed、0failed，未执行条件使整体仍为unverified。中间`fe9062737f57`又发现旧预检façade残留字面量，已移到专用preflight入口（`0e65622`），预检build、产品76、550单元、类型/lint重跑通过；旧candidate保持superseded及failed证据。

签名为ad-hoc，未公证。正常安装入口、物理IME/Finder默认双击/Dock/菜单/按键、安装版离线网络观测、最终冷启动/预览P95及全进程RSS仍未完成。0.1历史RSS失败与bare-WK诊断保留，不算作0.2测量，也不改变120/300MiB目标。54AC/254子项状态以[覆盖索引](./acceptance-coverage-0.2.md)为准，未执行条件保持unverified。
