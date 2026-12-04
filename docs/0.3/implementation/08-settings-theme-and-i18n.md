# 08 设置、主题与国际化

状态：待实施设计。对应 F03-04、F03-08、F03-09；完整语言/回退/RTL规则见[设置 spec](../../specs/0.3/settings.md)。

## 1. 原生存储与前端服务

`src-tauri/src/settings.rs` 持有 AppSettingsV1 的已提交版本、单写入队列及 operationId 去重；`src/settings/service.ts` 持有 desired 值、最新意图序号、已提交值和错误状态。配置位于新 bundle 数据目录，迁移就绪前不读半提交文件。

读取返回 `{value, writable, diagnostics}`，未知未来 schema 时 writable=false；缺失使用默认，损坏保留原字节后恢复经验证字段。写入采用 03 的 revision CAS、同目录暂存/flush/原子替换，失败不更新已提交 revision。

图 D03-18：即时生效与磁盘确认分离。

```mermaid
sequenceDiagram
    participant U as 用户
    participant D as SettingsDialog
    participant S as SettingsService
    participant V as 主题 语言 布局订阅者
    participant N as Rust SettingsStore
    U->>D: 选择新值
    D->>S: 修改 desiredSequence
    S->>V: 立即应用最新内存偏好
    S->>N: 写入 expectedRevision 和 operationId
    U->>D: 再选更新值
    D->>S: 合并为最新 desired
    N-->>S: 已提交旧意图的 revision
    S->>S: 更新提交基线 不回滚最新界面
    S->>N: 以新 revision 提交最新 desired
    alt 写入成功
        N-->>S: 已提交设置
        S-->>D: 已保存
    else 写入失败
        N-->>S: 结构化错误
        S-->>D: 当前仍生效 但尚未保存 可重试
    end
```

短时间多次选择只保留一个在途和一个最新 desired；CAS 失败重新读取已提交版本，将用户仍有效的字段意图重放后提交，不能无条件覆盖不认识的未来字段。重复选同值不写盘。

退出前 flush 偏好；失败给出重试或明确仅保留本次设置的关闭选择，不影响现有草稿退出保护，也不能因偏好无法保存而自动放弃文档。配置写入完成不等于文档保存完成。

## 2. 菜单、对话框与命令路由

增加原生命令 intent `settings`，以 `quickfile:command` 和唯一 operationId 走现有 CommandRouter 去重，`Cmd+,` 与菜单同一路由。菜单 id 固定，语言变更只更新 label/menu tree，不重复注册 handler。

对话框是主窗口内单例，重复打开聚焦已有实例。全屏下先通过 FullscreenCoordinator 退出并恢复布局，窗口最小化/隐藏则先显示主窗口；无文档也能使用。打开时记录 focus owner，关闭时回原有效入口/正文，Tab trap、Escape/`Cmd+W` 只关设置。

系统打开事件在设置期间仍由原生队列可靠接收，关闭后 drain，不能丢 ACK；文件监视继续处理当前干净文件，不抢焦点。菜单/编辑器命令在模态范围内执行，原生退出保留草稿保护。

## 3. 主题传播

图 D03-19：选择值、系统值与各受控区域。

```mermaid
flowchart TD
    Preference["持久偏好 auto light dark"] --> Resolve["ThemeService 解析有效配色"]
    System["系统 appearance 变化"] --> Resolve
    Resolve --> Shell["外壳 大纲 设置 搜索 浮层"]
    Resolve --> Editor["CodeMirror 主题 compartment"]
    Resolve --> Reading["Markdown 文本和代码阅读样式"]
    Resolve --> Diagram["图表参数与缓存键 必要时重渲染"]
    Resolve --> Canvas["PDF 页外画布和 HTML 外控件"]
    Diagram --> Stamp["文档 revision 和主题 epoch 校验"]
```

根节点使用 `data-theme=light|dark` 与 color-scheme；现有 prefers-color-scheme CSS 改为受解析值控制，显式 light 不再被 media dark 覆盖。存储保留 auto，本地 effectiveTheme 变化不写回配置。

CodeMirror 使用 compartment 重配置主题而非重建 EditorState；文档/选区/撤销/IME 保留。Markdown/文本/代码用 CSS 变量，图表配置和缓存键包含有效主题，重渲染前保留原可读图；结果必须匹配文档版本/主题 epoch，不能覆盖新输入。

HTML 不注入强制背景/反色/作者媒体查询替换，PDF 页内不反色，系统菜单/文件选择器外观由 OS 负责。字号/排版不因切主题默认重置；全屏/图表放大位置和焦点继续保持。

## 4. 首屏与加载

原生在新数据就绪后提供 bootstrap settings/env，前端挂载主界面前应用有效主题/语言；可用原生窗口背景跟随有效外观避免启动闪白。不能等整个会话/引擎/正文解析完才让用户看到可用外壳。

配置读取失败用 auto 与结构化诊断继续启动；配置未知未来版本则限制写回。此降级属于错误恢复，不得把读取错误静默当首次安装重写唯一配置。

## 5. 消息目录与切换

新增 `src/i18n/messages/<locale>.json`，英语为完整 key 基准，14 语言保持相同 key/参数集合；Rust 需要的菜单/文件选择标题由同一目录构建受控子集，不复制独立手写译文。locale 清单固定为 en、zh-Hans、zh-Hant、ja、ko、de、fr、es、pt-BR、it、ru、ar、hi、id。

使用 I18nService 的 message(key, params)/复数数字格式 API，不拼接中文词序；参数以 textContent/原生文本传递，文件路径/错误原文/用户标题不执行 HTML。messageKey/参数留在诊断模型，显示时翻译，因此已存在的诊断可即时更新。

Worker 返回错误码和位置；空标题返回空 label 由视图提供本地化缺省名，不能把写死的“未命名标题”当作者标题。大纲内容、文档正文、代码、路径、扩展名与 QuickFile 名称不翻译。

自动匹配按 spec 的有序 BCP 47 列表、中文脚本/地区和 pt 回退规则；激活后重新核对系统语言。显式选择优先，auto 当前解析值只是显示信息。缺 key 回退英语并输出开发诊断，发布门禁仍要求全目录与流程完整。

## 6. RTL、IME 与状态保持

应用根 dir=rtl；普通间距/布局和方向 icon 用逻辑属性。源文编辑器、路径、代码行号及物理左右双栏保持 LTR，混合字符串用 bdi/隔离。树的左右展开键按界面方向映射，显示顺序/分组数据不反转。

语言变更不能重建整个 AppShell 或文档编辑器。订阅更新局部 label/tooltip/aria 和原生菜单；IME 组合期间延迟会干扰输入的变更，结束后一次应用最新 locale。搜索词/命中、浮层、焦点、大纲展开、阅读位置和 split 偏好保留。

## 7. Quick Look 自动设置

扩展只接 Swift 当前环境，复用同一解析器/主题与语言目录；不读取主应用偏好。主应用固定深色/显式语言时，Quick Look 仍按系统。环境变更携带当前 requestId，过期环境消息不改新文档。

T03-037 为扩展与原生菜单接入公共目录后关闭相应验收；系统宿主按钮仍可能遵守 OS 语言，应用自有文字与 OS 文字的验证分开。

## 8. 测试与出口

T03-033–038 验证配置 CAS/失败/未来 schema、首次绘制、20 次切换后快捷键不重复、14 语言全 key/参数与关键流程、长翻译/200% 文字、RTL、IME 与文档状态保持。AC03-39–48 和 AC03-38 覆盖安装版；配置单元测试不能代替菜单和视觉检查。
