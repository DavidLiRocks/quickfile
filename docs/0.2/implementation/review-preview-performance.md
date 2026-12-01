# 预览格式化生命周期与时延审查

日期：2026-12-01。范围为固定构建fixture内的实际EditorHost、TextPreviewHost和离线worker；属于浏览器诊断，不替代正式安装版WKWebView的时延/RSS验收。

## RV02-PREVIEW-001 — P2 / closed：每次预览替换销毁已完成的formatter worker，连续编辑重复支付引擎加载成本

`createTextLinePreview`每轮创建自己的`FormatterClient`，旧adapter取消/销毁时终止其worker。`TextPreviewHost`在每次有效revision创建新adapter，因此同一文件连续编辑也无法复用已完成且空闲的引擎。不是活跃任务需取消时的必要终止，也不是仅第一次加载。

调度使用12类100KiB/1000行合成输入，每类20次全量源文事务，记录实际当前revision ready事件，包含200ms防抖，不把fixture额外RAF等待算入正文提交。JS/JSX的20个连续样本稳定超出500ms诊断目标：Chromium P95约586.8/592.4ms，Playwright WebKit约550/556ms；WebKit Python约682ms。[全部原始样本与脚本](./review-preview-performance-attachments/preview-timing.json)及[被测源码指纹](./review-preview-performance-attachments/before-source.json)保留。未用此结果声明正式WK预算失败或通过。

修复要求：由明确的host/factory生命周期持有有界worker，已完成任务可跨预览revision复用；活跃取消、超时和最终dispose仍真实终止。保持stamp、源文不变、版本隔离和200ms防抖，不使用无主全局缓存。修后需原样20次复测及真实worker取消/释放验证，并重跑受影响预览/格式化/检索回归。

本轮HTML普通样本因其注释后的空白填充成为单段超限文本而触发`HTML_LAYOUT_LIMIT`，没有当前正文commit，未生成P95。该项交验收准备线程修正样本，不以放宽HTML布局保护取得通过。MD引用本地资源而此fixture只提供NO_RESOURCE客户端，资源诊断已保留，其正文计时不证明完整资源加载终点。Chromium longtask observer未报告长任务，WebKit不支持该entry时不把空数组当作长任务通过。

## 独立修复复验

产品factory现在持有一个FormatterClient，由TextPreviewHost独占认领；clear/revision释放各自adapter任务，完成后的空闲worker可复用，最终host.dispose真实销毁服务且幂等。活跃任务仍可实际终止。没有修改200ms防抖、格式化deadline或stamp。JS/JSX另用锁定Prettier内的Acorn处理标准语法，只有解析SyntaxError且具loc才回退原Babel支持的扩展；同一estree打印与固定配置，不裁剪源文或缓存近似输入。

调度独立通过两个host/factory的双浏览器隔离检查：A连续revision只用A的worker，B请求不受影响；A clear保留空闲服务，A dispose不终止B，B仍能提交新revision，最终两者dispose后live=0。见[脚本与实际结果](./review-preview-performance-attachments/isolation.mjs)。

实际生产formatText另经40项独立检查：16个有效样本各跑JS/JSX，包含module/import attributes/using/private fields/regex/template/unicode/shebang/directives/comments/prettier-ignore/真实JSX和装饰器、Flow、do proposal回退，输出与旧锁定Babel逐字节相同；4类非法样本的两路均拒绝。见[结果](./review-preview-performance-attachments/parser-recheck.json)。最终engine指纹`dba359bb73843cb074201ddc138b6b9cf568b062681709cbb69dde35cd01fe17`。

调度用自有固定构建与1499端口，独立复测修正HTML、JS、JSX、Python各20次×Chromium/WebKit，160/160实际当前revision提交且无格式化诊断。P95分别为Chromium264.4/211.7/222.4/312.4ms，WebKit268/213/214/320ms，均包含200ms防抖。无commit、旧超预算和仅复用仍超预算的历史结果保留。输入、全部构建资产与六生产文件哈希已记录，复验前后changed=[]。见[原始计时](./review-preview-performance-attachments/final-independent-timing.json)与[源码绑定](./review-preview-performance-attachments/final-independent-source-check.json)。本项代码缺陷及已复现的浏览器性能差额据此关闭；最终安装WKWebView、完整RSS/P95和物理输入仍按候选验收单独执行。
