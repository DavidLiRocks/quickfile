# M02-3B 独立审查：检索与阅读版式

日期：2026-12-01。调度线程检查当前实际检索模块；作者尚在交接前最终回归，结论逐样本绑定源码，不提前声明产品验收通过。

## RV02-SEARCH-001 — P2：HTML检索高亮改变作者结构选择器与正文位置

状态：closed（2026-12-01独立复验）。原位置：`src/search/range-highlight.ts`的show将应用overlay追加到`document.body`；原HTML bridge对作者body直接使用这一实现。虽然没有包裹或改写正文Text节点，新增body子节点仍会改变作者的结构选择器。

在Chromium/WebKit实际运行真实RangeHighlight，样本为：

```html
<style>body{margin:0}body > p:last-child{margin-top:60px}</style>
<p id="target">A visible search target.</p>
```

构造正文Range并show后，两种引擎都观测到段落top从60变16、computed margin-top从60px变16px；body children从1变2。dispose后恢复60。即检索本身改变作者排版，违反F02-13及HTML无布局副作用高亮设计。不是样本源文本改变、源文格式化或滚动坐标误差。

前后源指纹一致为`568f3569959cf36e4313294e578ca373be137f889d9cb0f40a748d5e9b50a03d`，[实际观测](./review-m02-3b-attachments/author-layout-probe.json)。本次通过独立1491端口导入真实模块，不使用mock高亮；没有启动Tauri应用。

修复要求：HTML使用不改变作者结构选择器/DOM排版的高亮能力；支持CSS Highlight时可直接绘制Range，回退方案须保持正文结构与样式语义，也不能仅把overlay移到另一个会影响作者结构选择器的位置。保持opaque iframe、token/generation/request/stamp校验及有限消息权限。MD/PDF应用自有区域可保留合适的应用overlay。

独立复验应覆盖本例、全局:last-child、body grid/transform、滚动/缩放及能力回退，记录检索前后正文几何与原文本不变；匹配导航仍真实高亮，清理旧结果与过期任务。原生/物理输入及最终安装产物不在此探针范围。

## 修复独立复验

HTML已改用`HtmlRangeHighlight`：CSS Highlight与构造样式表支持时直接绘制Range；回退由opaque frame发送有限矩形，在父应用绘制。原通用overlay仅用于MD/PDF应用自有正文，不再用于作者HTML。

调度使用独立1491服务和[独立脚本](./review-m02-3b-attachments/recheck-html-highlight.mjs)，通过实际opaque runner与父端search target执行16个样本（Chromium/WebKit × CSS/强制回退 × 原始:last-child/全局结构选择器/grid+transform+zoom/嵌套滚动）。检索前后作者DOM、文本、子节点数、尺寸和margin不变；原样本top保持60、body children保持1。保留作者已有adopted stylesheet，清理只移除应用自己的高亮与样式表。导航截图确有绘制变化，clear后高亮归零；opaque origin与父DOM隔离仍成立，pageerror为零。

[原始结果与修前后源码指纹](./review-m02-3b-attachments/recheck-html-highlight.json)记录16/16通过，检查前后六个实际生产模块字节一致。作者另有16浏览器、13单元及旧HTML28/typed preview8回归，独立结论不借作者数字替代自己的复验。本次未发现新增可复现缺陷；正式候选、物理输入与WKWebView终验仍另列。
