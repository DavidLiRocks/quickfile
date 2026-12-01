# M02-2C 独立阅读工作区实施

日期：2026-12-01（Asia/Shanghai）。分支 `codex/0.2-experience`，共享 checkout `/Users/newmac/Documents/code/fast-file`；未执行 commit/push/rebase，未修改现有 shell/style/Controller/domain/native/editor/renderers/package。

## 交付

- `src/ui/reading-workspace.ts` + `.css`：40px 单行工具栏与正文，独立 `previewRoot`，唯一活动 `EditorHost`；同步 setDocument 不主动 focus，缺 buffer/组合输入返回明确拒绝。PDF 不创建源文宿主。失败正文可注入，默认提供真实 reload 回调。
- `src/ui/reading-splitter.ts`：布局 1px、总命中 6px、每侧 260px，指针捕获与临时跨 iframe 捕获层，键盘 2%/Home/End/双击，Escape/pointercancel/lostcapture/销毁恢复；窄窗口只钳制生效值，单击不改写偏好。
- 能力工具栏：保存、三种视图、换行、撤销/重做、缩进、查找替换、行定位、MD 标准工具/同步、HTML 标签/链接/图片及安全源文格式化、代码格式化预览独立开关；次要工具溢出到更多，icon 均有名称与 tooltip。只读修改命令禁用；PDF 页码/缩放/检索仅转发真实回调。
- `src/ui/source-search.ts` / `source-search-task.ts`：CM 字面检索与大小写，查询 256 字符、2,048 字符分块、约 6ms 片段让出；可取消、50,000 结果上限明确标注、导航复用缓存、可见高亮有界。全部替换至多 5,000 处，构建范围分批让出，最后 revision CAS 一次事务；超限禁用，绝不部分替换。
- 源文格式化经 FormatterClient 真实 worker；捕获 revision CAS，继续输入保留用户内容并提示重试；HTML 使用已有安全 formatter，不从预览 DOM 回写。预览格式化只改变偏好。`captureView` 保留工作区 mode/wrap/splitRatio/codePreviewFormatting/syncEnabled，同时更新最新阅读位置。
- `src/app/diagnostic-store.ts`：按文档/类别/版本替换，拒绝旧 generation/revision/request，按 code/位置/资源去重；save 独立，不被解析清除。异常 icon 锚定浮层，不占正文尺寸，新问题不展开/不抢焦点，后台问题不串文档。
- `src/ui/document-dialogs.ts`：离开保护返回 save/discard/cancel，冲突返回 reload/overwrite/cancel；只做真实用户选择。未知保存仅可取消；原生 dialog、焦点圈定/恢复、Escape/未知 returnValue 均安全取消，不执行磁盘动作。

精确入口与 root 责任见 [m02-2c-contracts.md](./m02-2c-contracts.md)。

## 验证

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | 首次交付时全仓通过；本次审查修复只重跑 workspace 依赖闭包 |
| `npx tsc --noEmit --project tests/workspace/tsconfig.json` | 本模块依赖闭包通过 |
| `npx vitest run --config tests/workspace/vitest.config.ts` | 10/10 |
| `npx playwright test --config tests/workspace/playwright.config.ts` | 首次交付 Chromium 18/18 + WebKit 18/18；审查修复后的完整结果见下文 |
| 本次新增 TS 与 tests/workspace 的定向 ESLint | 通过 |

浏览器覆盖实际 EditorHost/BufferStore、一次 EditorView 身份、dirty/选区/基线保留、侧栏焦点、组合事件拒绝破坏性动作、分隔线尺寸/边界/iframe/取消、源码字面搜索与一次撤销全部替换、只读、工作区同步偏好、防旧格式化覆盖、真实 JSON/HTML formatter worker、诊断尺寸/归属/焦点、更多菜单、失败空状态、对话框真实返回/未知状态以及销毁保留 dirty buffer。浏览器 test 使用独立 Vite cache 并预优化 parse5，避免共享 checkout 多服务器写入同一 dev cache 导致 504；未修改产品配置。缓存最终位于 `node_modules/.cache/fast-file-workspace-vite`，原 `tests/workspace/test-results/vite-cache` 自产缓存已删除，生成物不再进入全仓 ESLint 扫描路径。

原始证据位于 `tests/workspace/evidence/manifest.json`、`search-performance.json` 及两引擎截图。完整本机 Playwright JSON 是 `tests/workspace/test-results/browser.json`。

缓存迁移后当时复查：`eslint` 扫描本次生产 TS 与整个 `tests/workspace` 通过，workspace 依赖闭包 typecheck 通过，真实 formatter worker 的 Chromium/WebKit 冒烟 2/2 通过。该次缓存迁移没有改变 7 个生产文件；随后审查修复的最终指纹与结果见下文。

## RV02-WORKSPACE-001–004 修复交回（待独立复验）

读取原 `review-m02-2c.md`、独立正确预期用例、真实选区键盘脚本和 WebKit 指针事件证据后，先对尚未修改的 7 个生产文件记录 `tests/workspace/evidence/review-before-manifest.json`，再用本线程新增正确预期复现：8 项中 7 项失败、1 项通过；001/003/004 两引擎失败，002 仅 WebKit 失败，与原独立报告一致。原审查报告及附件保持不变。

- **001**：导航和单项替换都重新解析当前主选区；正/反向完整匹配使用当前命中，非匹配非空选区明确拒绝，折叠光标从当前位置选择下一匹配，提交前再次校验选区及原 revision。旧命中不再作为同版本下的选择授权。
- **002**：取消立即回退比例并移除 shield/停止调宽，保留惰性捕获到真实 pointerup/lostcapture，再清理监听与 capture；开始下一手势和 dispose 清理待释放捕获。没有复制外侧栏宽度/步长参数，1px/6px、260px 和 2% 保持。
- **003**：更多菜单命令在执行前恢复可见入口，直接偏好/编辑/撤销命令保留可见焦点；打开二级浮层则由新浮层接管焦点。
- **004**：诊断行按文档/类别/issue ID 复用，动作按 label/同名序号复用并更新回调；重排保留原动作，失效才在面板内兜底。编辑器/侧栏持有焦点时，新问题和清空问题均不改写外部焦点。

新增 `tests/workspace/review-regressions.spec.ts`，每引擎 16 项，含真实方向键选第二匹配、第三匹配正反向选择、非匹配拒绝/光标移动、一次替换一次 undo；中线取消后的首次 click、pointercancel/lostcapture、切文档、再次拖动和 dispose；更多菜单 Enter/Space 的偏好/直接编辑/撤销/二级浮层；诊断新问题/重排的节点与焦点保留、最新回调、动作移除和外部焦点。

修复后的专属回归 **32/32 通过**，完整工作区 Chromium **34/34** + WebKit **34/34**、合计 **68/68** 通过（0 skipped/flaky），workspace 依赖闭包 typecheck、定向 ESLint、单元 **10/10** 通过。完整工作区浏览器结果和最终 SHA-256 冻结在 `tests/workspace/evidence/manifest.json` / `review-after-manifest.json`，原 50,000/5,000 有界检索与缓存迁移仍保留，本轮性能原始值另存 `review-after-performance.json`，没有覆盖原检索证据。原 reviewer 的报告与附件未改。本线程仅报告作者验证结果，**001–004 仍待原 reviewer 独立复验，不自行标记 closed 或 review passed**。

### 检索实测

本机一次运行的实际数值，非产品 P95：

| 输入/动作 | Chromium | WebKit |
| --- | --- | --- |
| 100KiB 常规文本，3,792 处匹配 | 5.3ms | 4ms |
| 5MiB 重复字符，统计达到 50,000 上限 | 3.6ms | 2ms |
| 5MiB 无匹配扫描，总耗时 | 238.5ms | 100ms |
| 上项最长连续检索片段 | 6.1ms | 6ms |
| 上项扫描期间事件循环 tick | 24 | 13 |
| 100KiB 重复字符 + 64 字符相似前缀无匹配 | 13.8ms | 13ms |
| 100KiB 全部替换最终一次事务 | 13.8ms | 14ms |

上限匹配明确展示 `50,000+` 和“仅统计与定位前 50,000 处”，5,000 以上全部替换禁用并说明；这些是有界能力，不声称完整计数/替换。切换查询、切文档、关闭浮层及 dispose 均取消旧任务；异步范围构建后仍检验原 revision。

## 主线程接入与未验边界

1. root 将 PDF RendererHost 与 TextPreviewHost 的 surface 接 `workspace.previewRoot`，将 `workspace.editor.sourceViewport` 接文本预览。只在 ensure buffer 后调用常规 setDocument，并处理同步拒绝；不要先破坏旧 buffer/激活状态再忽略 COMPOSING。
2. root 接 `actions.findPreview` 到 M3B PreviewFindPanel、接 PDF 回调与页码状态；本线程只验证转发，未冒充实际 PDF 文本层/HTML 隔离检索完成。保存/重载仍经已有协调器，unknown 不在 UI 伪造成功。
3. root 收到 onView 后持久化并使当前/重建 adapter 实际应用新偏好。尤其 TextPreviewHost 重建时必须保留旧阅读位置但以新 entry 偏好覆盖旧 capture 的 syncEnabled 等字段；只保留工作区偏好不能替代 adapter.restore 的同步行为。
4. M1/root 删除旧 notice/resource-diagnostics 横块并转发到 DiagnosticStore；保存失败/冲突的即时反馈应带所属文件，后台结果按 outcome.documentId 归属。带版本的 parse/resource 诊断不能退回无版本 add，否则会按契约被拒绝。
5. 未验证：物理中文输入法、真实 WKWebView 的输入/原生菜单/原生关闭、正式产物系统全屏和跨 iframe 物理拖动，以及最终集成链路 P95/内存/包体。这里的 composition 是浏览器合成事件；fixture 中 iframe 为独立 opaque 测试页，不能替代产品 renderer/原生验收。
