# M02-2A 独立审查：编辑生命周期与离开保护

日期：2026-12-01（Asia/Shanghai）。调度线程独立检查M2A作者提交的BufferStore、EditorHost、SourceViewport、编辑命令与LeaveCoordinator。本轮未修改这些生产文件，没有新增确认缺陷；仅代表当前模块边界，不能代替Controller、真实磁盘、原生菜单、物理IME或全部产品AC验收。

检查重点为不透明版本凭据、同ID重开、异步保存预约、原子批量预检、放弃授权的版本范围、重载先准备后采用、退出期间重新枚举、同步提交重入及异步关闭冻结。源码与10个独立对抗样本的前后SHA-256见[探针结果](./review-m02-2a-attachments/editor-leave-probe.json)，运行期指纹一致；[独立探针源码](./review-m02-2a-attachments/editor_leave_probe.ts)不依赖作者的断言。

| 实际检查 | 结果与范围 |
| --- | --- |
| 独立对抗场景 | 10/10：嵌套幂等freeze、旧grant同ID重开无效、提交抛错不采用任何候选、undo至clean仍有unknown预约时阻止离开、对话框后新输入再次确认、退出等待中新dirty文档重新枚举、坏UTF-8重载保留草稿并释放候选、ACK使旧放弃凭据失效、全局关闭观察回调不能重建buffer、beforeCommit失败解冻并保留正文 |
| editor/formatter定向回归 | 5文件100/100；[原始输出](./review-m02-2a-attachments/editor-tests.txt) |
| Leave/Save回归 | 2文件40/40；[原始输出](./review-m02-2a-attachments/leave-save-tests.txt) |
| 独立范围TypeScript | `tsc --noEmit -p tests/editor/lifecycle.tsconfig.json` exit 0 |
| 独立端口双浏览器复验 | Chromium 7/7、WebKit 7/7，共14/14；[输出](./review-m02-2a-attachments/browser-tests.txt)、[1476端口配置](./review-m02-2a-attachments/playwright.config.ts)。实际复验配置/语言/滚动/只读/逻辑组合/同步销毁重入、软换行真实行坐标、可信滚动意图订阅及关闭冻结期间键盘输入拒绝 |

`freezeMutations`是独立引用计数门控，允许既有保存ACK、查询和最终生命周期，阻止新的文本编辑、undo/redo、组合开始、新open和保存捕获。产品关闭必须从beforeCommit持有到原生finish_close确定，取消/确定失败后释放；本模块同步lifecycle锁不承担整个异步原生关闭。调用方还必须阻止新的登记/系统打开消费，不能只设置DOM inert。

SourceViewport对已挂载CodeMirror的实际block与高度图换算逻辑行，不用整篇比例；离屏行几何仍随CodeMirror后续测量更新。浏览器逻辑composition不等于物理中文输入法。新产品工作区/保存冲突/会话写盘/退出整链及正式WK安装构建继续由M2D和最终验证覆盖。

复跑命令：

```sh
node_modules/.bin/tsx docs/0.2/implementation/review-m02-2a-attachments/editor_leave_probe.ts
node_modules/.bin/vitest run --config tests/editor/vitest.config.ts
node_modules/.bin/vitest run tests/save/leave.test.ts tests/save/coordinator.test.ts
node_modules/.bin/tsc --noEmit -p tests/editor/lifecycle.tsconfig.json
node_modules/.bin/playwright test --config docs/0.2/implementation/review-m02-2a-attachments/playwright.config.ts
```
