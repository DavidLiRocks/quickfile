# QuickFile Windows x64 技术设计

沿用 Tauri、`AppController`、`Broker` 和现有阅读器。系统打开进入同一登记和批量打开
流程，Windows 的差异落在原生文件访问、桌面入口和构建配置。通用信任边界参见
[项目架构](../../architecture.md)和 [0.3 技术设计](../0.3/architecture.md)。

## 1. 平台构建

| 位置 | 设计 |
| --- | --- |
| Tauri 配置 | 主配置承载窗口、IPC capabilities 和公共前端构建。`tauri.macos.conf.json` 承载 Quick Look 构建、`.appex` 资源、DMG 与 macOS 配置。`tauri.windows.conf.json` 承载 NSIS、Windows 文件关联和 WebView2 安装方式。 |
| Rust 工具链 | 沿用仓库固定版本。目标按平台安装及选择，Windows 使用 `x86_64-pc-windows-msvc`，macOS 发布使用 `aarch64-apple-darwin`。Objective-C、Swift 和 macOS 专用功能按目标选择。 |
| 资源与许可证 | 复用生产前端资源、离线资源校验和 JavaScript 许可证生成流程。Rust 许可证按实际编译目标收集，Tauri 构建钩子可使用 `TAURI_ENV_TARGET_TRIPLE`，直接调用可显式传入目标或使用 Rust host。使用当前工具链的 Cargo，子进程调用适配 Windows。 |
| 安装包 | Windows 复用现有 `.ico`，将安装方式设为当前用户并采用 WebView2 `downloadBootstrapper`。生产候选只启用正式应用功能。macOS 发布入口继续生成和验证原有 DMG。 |

按目标覆盖 Tauri 配置时核对数组字段，尤其是安装包类型、资源和文件关联。
参见 [Tauri 平台配置](https://v2.tauri.app/develop/configuration-files/#platform-specific-configuration)、
[构建钩子环境变量](https://v2.tauri.app/reference/environment-variables/#tauri-cli-hook-commands)
和 [Windows 安装器](https://v2.tauri.app/distribute/windows-installer/)。

## 2. 启动、进程锁和持久化

1. `fd_budget` 的 Unix 进程限制按平台编译。Windows 以自身句柄语义运行，继续使用现有
   批量打开、读取和监视的数量上限。原生性能探针在完成 Windows 适配前通过现有状态接口
   返回禁用，读写和启动流程独立于探针。
2. `migration_fs` 为 Windows 实现随句柄生命周期持有的启动锁。打开锁文件时校验类型与
   目录边界，并区分争用、拒绝访问和其他 IO 错误。当前工具链的 `File::try_lock` 可以作为
   非阻塞互斥的基础。锁文件可以跨进程重启保留，占用状态以实际持锁结果为准。
   参见 [Rust 文件锁](https://doc.rust-lang.org/std/fs/struct.File.html#method.try_lock)。
3. 启动继续按应用数据初始化、设置载入、会话恢复、系统打开队列和活动文件监视的顺序推进。
   Windows 从本机应用目录初始化或恢复，macOS 旧 bundle 目录识别与迁移在 macOS 路径执行。
4. 设置、会话和初始化记录使用 Windows 可用的临时写入、刷新和替换语义。区分文件提交与
   提交后同步结果，处理锁和共享冲突，保留已有字段、身份 salt、版本核对及错误恢复规则。
   Unix 的目录打开和同步操作需要针对 Windows 实际语义实现并验证。
5. Quick Look 收件箱和生产目录按 macOS 编译。共享前端的历史查询在 Windows 返回空队列，
   申领和确认遵循现有无收件箱语义。命令声明、处理器和 capability 列表保持一致。

## 3. Windows 文件身份、授权和 WebView2

- `immutable_snapshot`、`text_read`、`active_watch` 和启动存储复用原生句柄与文件身份操作。
  通过已打开的句柄核对 Windows 卷标识和文件 ID，并取得版本比较所需的元数据。文档登记 ID
  继续基于规范路径与会话 salt，磁盘文件身份用于判断实体是否被替换。
  参见 [Windows 文件标识](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_id_info)。
- 保留 `Broker` 的目录能力和作用域。Windows 打开父目录与叶文件时核对文件类型、重解析点
  和句柄身份。系统提供的原生路径用于授权和 IO，显示路径单独处理。规范化与去重遵循卷和
  目录的实际规则，并处理盘符、扩展长度前缀、空格和 Unicode。
- Windows 的偏移读取须填满请求区间或按现有约定返回错误。快照封存后请求始终来自同一份
  内容，多个 PDF range 跨线程和乱序到达时也应读到精确字节。Windows `FileExt::seek_read`
  会影响游标，选用的实现须覆盖短读和并发读。参见 [Rust Windows FileExt](https://doc.rust-lang.org/std/os/windows/fs/trait.FileExt.html)。
- 复用 HTML runner 和已存在的 `http://qf-html.localhost` 分支，分别在开发和生产 WebView2
  中检查 IPC、导航规则、资源 MIME、worker/WASM 以及离线字体。可见内容继续经原有净化、
  能力范围和 CSP，文档 iframe 仅能通过已有桥接协议访问获准资源。

## 4. 保存事务与活动文件监视

1. 沿用保存操作、注册所有者、基线和缓冲区版本。Windows 开始保存时核对目标和父目录的
   有效访问权限，区分只读属性、ACL 拒绝及共享冲突。先在同一目录写入临时文件，完成内容
   校验和刷新后再次核对来源文件身份与磁盘版本。
2. Windows 正常保存使用同卷替换，一次发布完整版本。`ReplaceFileW` 是候选，需验证共享
   状态、元数据保留和部分失败路径。替换前后的状态须可核实，失败路径保留或恢复可用原件，
   发现外部新版本时进入冲突流程。提交确认后更新登记与基线，并处理刷新失败等后续回执。
   参见 [Microsoft ReplaceFileW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-replacefilew)。
3. 使用 `notify` 对应的 Windows 后端接入现有活动文档监视。挂载前后核对父目录身份，
   按当前授权文档识别事件，合并同一轮写入与重命名。切换或关闭时释放监视，过期观察结果
   由现有身份和版本检查拦截。以实际读取的文件版本判断自身保存、外部变化及草稿冲突。

## 5. 系统打开、窗口和设置

1. Windows 在取得启动锁和读取会话前按用户与会话确定主实例。转发使用仅本机可访问的
   命名管道，双方核验 Windows 用户 SID、会话和完整性级别，常规入口在同一桌面以
   中等完整性级别运行。冷启动和早到请求暂存在有界队列，会话恢复后消费。
   参见 [Microsoft 命名管道权限](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)。
2. 由原生层按系统参数边界解析路径，并复用文件选择和拖放使用的登记入口。
   多选、相对路径和重复请求按源实例工作目录、当前文档身份与队列顺序核对。
   已有窗口提升到可操作状态并激活对应文档。
   批次在首次领取时开始计时，确认发布并持久化后再回执。退出确认期间批次按原顺序等待。
   取消退出后由原进程消费。原生层确认用于停止批次的同一退出请求已取消，且批次尚未
   交付时，原发送方才限时重新递交。关闭单个文档和主动取消批次会终止该次打开。
   确认退出时原进程先完成管道回执，再退出，等待的发送方按原顺序交接。同用户同会话的
   交接保留状态延后新的启动，直到已接收的批次完成交接。部分提交后无法确认时提示先核对阅读列表。
3. NSIS 注册“打开方式”候选项，核对安装、升级与卸载时的默认应用设置。资源管理器定位和
   默认浏览器打开走受限的原生操作，分别复用 `Broker` 的文件授权以及现有的链接分类和
   手势检查。
   安装器和运行中的应用使用按用户隔离的互斥量，安装器也查询目标文件的占用。
   覆盖升级在原安装目录暂存并确认主程序与卸载器，完成文件替换后提交安装和打开方式登记，
   再移除旧程序。中途返回失败时回滚登记和已替换的关键文件。旧 `quickfile.exe` 的路径与
   打开命令匹配时迁移为同目录新程序的兼容入口。另有所有者的同名登记保留，卸载只清理
   与当前安装路径匹配的自有登记，比较区分大小写。完成页按所选选项写入桌面快捷方式，释放互斥后再启动应用。
4. 菜单快捷键使用 `CmdOrCtrl` 和相应的窗口命令。实测 Windows 工作区和 DPI 换算，补齐
   阅读全屏状态回执与 Windows 系统语言读取，沿用现有语言匹配与主题规则。

## 6. 交付顺序与验证入口

| 阶段 | 实施内容 | 完成条件 |
| --- | --- | --- |
| 1. 原生启动和阅读 | Tauri 配置、工具链、启动锁和设置、Windows 目录能力与不可变快照 | 开发窗口与不带安装包的生产 `.exe` 均可启动，文件选择、拖放、离线阅读和重启恢复可实测。 |
| 2. 编辑和文件变化 | 文档写回、替换和错误回执、Windows 文件监视、设置和会话恢复 | Windows NTFS 实测通过保存、冲突、失败恢复和陈旧事件保护。 |
| 3. 安装与系统集成 | Explorer 打开和定位、单实例、默认浏览器、NSIS、Windows CI 与发版证据 | 同一 Windows 候选安装包通过安装、升级、系统入口、核心功能和校验。macOS DMG 完成共享改动回归。 |

测试优先从实际入口验证结果。复用原生 `Broker` 的登记、读取、保存与会话测试来覆盖文件
字节和操作回执，复用产品和系统打开测试来覆盖可见状态。Windows 特有共享模式、真实
WebView2 与 Explorer 入口由 Windows 原生验证覆盖。参见 [原件预览门禁](../../../tests/m03-r/README.md)
和[平台检查](../../../tests/platform/README.md)。
