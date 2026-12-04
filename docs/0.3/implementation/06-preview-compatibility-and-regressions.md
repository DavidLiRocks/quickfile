# 06 预览兼容修复与长期回归

状态：已有初步诊断，修复和产品验收待执行。对应 F03-10 / AC03-51–55。原件、现状与源码摘要见[预览缺陷 spec](../../specs/0.3/preview-regressions.md)。

## 1. 证据与目标

| 问题 | 当前确认 | 实施目标 |
| --- | --- | --- |
| TalkLite/Arm-Lite 样式 | 解析成功但自定义属性被 Raw 分支删掉，6/13 条声明触发 CSS_UNSUPPORTED | 合法变量和 var/fallback/响应式保留，实际报告版式正确 |
| ChatKit 首图 | `<br/>` 在前置 Mermaid 检查触发 DIAGRAM_ACTIVE_CONTENT | 安全文本换行得到支持，三图走完整产品链路成功 |
| 其他报告现象 | 上游离线 Mermaid 三图均能生成 SVG；安装版其他错误未全部复现 | 全部错误逐条归因，不以探针成功关闭整篇问题 |

已有 22/31/7 ms 单次解析不是性能基准；直接上游渲染未经过产品前置/输出清理。原件 SHA 固定，不能删变量/删图后再说已修复。

## 2. CSS 自定义属性流水线

图 D03-14：保留合法语义的同时检查所有值中的资源。

```mermaid
flowchart LR
    Input["作者样式和内联 style"] --> Parse["css-tree AST 和有界自定义值解析"]
    Parse --> Walk["逐声明检查函数 URL 转义和资源"]
    Walk --> Safe{"声明可可靠核验"}
    Safe -->|是| Rewrite["URL 受限重写 保留变量与 fallback"]
    Safe -->|否| Diagnose["只拒绝受影响声明并给出诊断"]
    Rewrite --> Serialize["受控 CSS 序列化"]
    Serialize --> Frame["隔离正文和受限 CSP"]
    Diagnose --> Frame
```

改造 `src/renderers/html/css.ts`：

1. 明确启用/使用库支持的 custom property 结构化解析；若某值仍为 Raw，进入有界 value parser，不直接返回原字符串。普通声明沿用原检查。
2. 声明检查器对标准属性/自定义属性复用函数/URL 策略，处理大小写/转义的函数名与 url；深度/字符/资源预算继续有效。
3. 自定义值即使暂未被引用，也验证其内部危险资源，避免经过 `var()` 才绕过扫描。安全常量、calc/clamp 和纯 CSS token 保留原含义。
4. 变量中的 URL 按声明来源 resourceId 解析，外部样式的相对路径不错误改为主文档路径；fallback、@media/@supports 和响应式覆盖同样遍历。
5. 变量循环交由浏览器按 CSS 无效值语义处理；分析仅做有界资源核验，不递归无限展开变量。未知且无法可靠检查的结构局部拒绝，有具体诊断。
6. 保留作者变量名/级联/继承/selector 作用域，不能把所有 var 提前替换成一个全局常量。输出仍做安全序列化并位于隔离 frame。

最小集覆盖 color/length、fallback/嵌套 var、重复 @media、局部重定义、跨 CSS import 相对资源、转义 URL、循环、超深值、远程/越界资源。不能以所有 `--*` 可信为捷径，也不能通过一律删除变量获得“无网络”。

## 3. Mermaid 被动换行

图 D03-15：严格识别文本位置，再做输入和输出校验。

```mermaid
flowchart LR
    Fence["Markdown 图表源码"] --> Scan["有界文本语法扫描"]
    Scan --> Break["仅文本上下文的无属性 br 规范化"]
    Break --> Policy["拒绝主动标签 回调 配置 加载器"]
    Policy --> Grammar["Mermaid 语法和模型预算"]
    Grammar --> Layout["隔离引擎布局"]
    Layout --> Sanitize["输出 SVG 清理和预算"]
    Sanitize --> Image["Blob 图片与放大视图"]
```

新增小型有界归一化步骤置于 `prepareMermaidSource` 与主动内容检查之间，返回 normalizedSource + source mapping。第一期明确支持时序图消息/Note 文本中 `<br>`、`<br/>`、`<br />` 的无属性写法；扩展其他图语法前补对应语法上下文测试。

扫描维护图类型、语句、引号和标签位置；不做整篇字符串替换，不误改反向箭头/比较符或源码字面文本。若上游文本需要保留 br token 才正确换行，则使用该精确被动 token 的上下文许可，再让严格的输出 SVG 清理收口；若可转引擎文本换行则优先转义/规范化。T03-013 的预检须记录锁定引擎对两种方式的实际语义，不能假设插入换行字符一定等价。

带属性、on*、任意其他标签、外部图像/click、init/config 指令仍拒绝。主动内容检查不只删一个 `<` 正则就结束，必须对被认可 token 的位置/形式负责；错误定位由 source mapping 回原件行号。

测试完整 ChatKit 三张时序图并检查标签/消息/Note 的实际 SVG 文本与视觉断行；逆向/双向连接符、实体、引号、嵌套配置与恶意反例同时跑。源码查看显示原文，转换只用于渲染，不改源文/dirty。

## 4. SVG/data 与报告版式

HTML 中 inline SVG 继续转换为清理后的被动图片；检查 viewBox、marker、text/tspan、clipPath 和缩放，危险外部 href、foreignObject、事件/动画仍剔除。PNG/JPEG data URL 使用 MIME/签名/解码预算；长资源属性不进入可见文字排版预算。

TalkLite 大量 h4/pre/code/details 需验证整篇首尾、大纲449项与首次轻触；Arm-Lite 要验证图片实际解码和表格/窄窗响应。自带内联脚本继续不执行，依赖脚本的按钮禁用/静态处理，原生 details/summary 保留。

如果性能需要延迟挂载正文块，outline/anchor 索引来自完整安全解析，点击未挂载标题先按需挂载再定位，不将虚拟化当作标题不存在。

## 5. 回归接线与结果

读取 [fixture manifest](../../../tests/fixtures/preview-regressions/manifest.json) 验 SHA；完整原件与最小反例分层：

| 层级 | 输入/断言 | 不可替代的证据 |
| --- | --- | --- |
| 解析/策略单元 | 值保留、URL/上下文拒绝、源码映射 | 不能代替实际样式/图形 |
| 浏览器产品链 | 原件经真实 parser/adapter/service，图片/图表像素与交互 | native bridge 替身范围明确 |
| 原生安装 | Finder/应用打开、默认预览/双栏、自动更新、释放 | WKWebView 和真实资源授权 |
| Quick Look | ChatKit 三图、大纲/切文件/取消 | 实际新 appex、独立宿主 |

相关模块变更运行针对性集，正式发布运行三份完整原件。门禁失败必须保留错误/截图/trace；result 绑定 fixture ID/SHA、build/execution。源文件路径中的命令/API/脚本仅为数据，不被运行器执行或联网解析。

T03-011–015 出口是原件可复现错误的逐项闭环和长期门禁，不是“一次上游引擎调用成功”。
