# 03 GitHub Release 应用更新

F040-01 / AC040-01–06。应用内更新从 0.4.0 开始，0.3.1 用 DMG 迁移。 [产品要求](../../specs/0.4.0/requirements.md#1-应用更新)

## 1. 检查、下载和验证

- 原生协调器使用 Tauri 2 Updater 的 Rust 接口和固定的 GitHub 稳定端点 `https://github.com/DavidLiRocks/quickfile/releases/latest/download/latest.json`。客户端以编译版本和 `darwin-aarch64` 选择候选，核对稳定 SemVer、项目扩展字段 `minimum_system_version` 和版本专属资产地址。更新端点、下载地址与跳转只允许预期的 HTTPS GitHub Release 主机。 [Tauri Updater](https://v2.tauri.app/plugin/updater/)
- 同时只允许一次检查或下载。会话就绪后启动后台检查。应用再次激活时按 24 小时间隔调度。手动检查复用进行中的工作并更新菜单状态。后台无新版或临时断网保持安静，手动触发时显示具体状态和重试入口。点“稍后”仅关闭此次提示，保留当前候选与官方发布页入口。
- 候选绑定版本、目标、URL 和签名。固定 Updater 版本后确认 Rust 验签 API 与发布签名产物可以配对。下载通过限长、可取消的 Rust 流式读取保留到进程私有暂存。实际收到的字节与超时均受约束，`Content-Length` 仅辅助展示。初始工程上限为压缩包 64 MiB、解包 256 MiB，发布验证同一上限。网络进度合并派发，清单和发布说明以受限纯文本显示。
- 验证归档签名后才预解包。解包目标限在本次私有暂存目录，校验相对路径、文件种类、链接落点、展开大小和唯一的应用根。检查 app 与内嵌 appex 的版本、Bundle ID、Mach-O 架构、最低系统版本、执行文件及严格嵌套签名。更新包签名授权产物来源，macOS 代码签名另行验证。检查失败时清理暂存并保留当前 app。

## 2. 状态与操作

### D040-03 更新状态

```mermaid
stateDiagram-v2
    state "空闲" as Idle
    state "检查中" as Checking
    state "发现新版" as Available
    state "下载中" as Downloading
    state "校验与预解包" as Verifying
    state "待安装" as Ready
    state "退出检查" as Closing
    state "应用替换" as Installing
    state "已应用" as Applied
    state "可重试错误" as Error
    [*] --> Idle
    Idle --> Checking
    Checking --> Idle: 无新版
    Checking --> Available: 发现兼容版本
    Checking --> Error: 请求失败
    Available --> Downloading: 用户操作或自动更新
    Downloading --> Verifying: 接收完成
    Downloading --> Available: 取消自动下载
    Downloading --> Error: 下载失败
    Verifying --> Ready: 校验通过
    Verifying --> Available: 自动任务失效
    Verifying --> Error: 校验失败
    Ready --> Available: 关闭自动更新
    Ready --> Closing: 普通退出或请求重启
    Closing --> Ready: 取消退出或保存失败
    Closing --> Installing: 取得原生许可
    Installing --> Applied: 验证目标成功
    Installing --> Error: 失败并恢复
    Error --> Checking: 重查
    Error --> Downloading: 重试下载
```

| 就绪来源 | 普通退出 | 重启并更新 | 关闭自动更新开关 |
| --- | --- | --- | --- |
| 自动下载 | 可申请安装并正常退出 | 复用同一包并申请安装后重启 | 立即废止自动任务、下载与待安装许可 |
| 用户明确点“下载并更新” | 可安装已校验包并正常退出 | 复用同一包并申请安装后重启 | 保留用户发起的任务 |
| 尚在下载、校验或等待安装前校验 | 正常退出不等待下载。清理暂存 | 就绪后才可选择 | 已失效的解包任务仅完成清理 |

先读已提交设置再启动自动下载。首次安装或从没有更新偏好的版本升级时默认开启。关闭开关时 Rust 立即取消当前自动任务，即使写偏好返回失败也不得在本次运行继续自动安装。重新开启须拿到新的写入确认和任务代次。手动发起可以接管同一已存在的自动下载。接管同样在 Rust 中串行处理。更新浮层显示快照中的已安装版本，检测到兼容更新后另显示目标版本。

## 3. 安装事务与恢复

| 阶段 | 原生操作与失败结果 |
| --- | --- |
| 预检 | 解析当前运行的正式 app、真实安装路径和旧 bundle 身份。拒绝路径不可写、DMG 上运行、调试包或异常副本，提供 DMG 入口。 |
| 同卷预备 | 将已验 app 复制到目标父目录内的私有事务目录，核对同卷及目标身份，重新验证 staged app 签名。同步落盘并写 `prepared` 记录，记录两侧实际身份。预备工作可在后台进行。 |
| 原子替换 | 收到 CloseGate 许可后再次核验候选、路径、两侧身份和设置状态。持目标安装锁，用 macOS 同卷目录原子交换保留旧 app（首选 `renameatx_np` / `RENAME_SWAP`，由原生探针确认）。交换不支持时保留原 app 并引导 DMG。 |
| 目标验证 | 校验正式路径的新 app 与签名。验证失败时仅在两侧仍匹配事务身份的情况下交换回旧 app。若发现外部安装已更换任一位置，保留双方数据和记录供恢复，禁止覆盖第三方变更。 |
| 启动恢复 | 启动读 `prepared` / `swapped` / `verified` 记录并核对两侧身份，区分替换前中断、交换后中断、回滚后中断。只有新目标已验证时才完成提交。旧版备份保留至预期版本成功启动并确认，再按事务清理。 |

Tauri Updater 用于稳定版发现和签名验证。macOS 最终落位用上述应用自有事务满足替换后验证和恢复要求，避免把标准安装 API 的返回视作项目级回滚凭据。锁、目录同步、进程中止和新旧 bundle 归属判定列为首阶段探针。应用数据目录从不参与 bundle 交换。

更新后按安装路径和版本查询 QuickFile 自有扩展。缺失时只对该安装路径调用 `pluginkit -a`；首次添加成功但两次查询仍未确认时，最多再添加一次。每次命令和整轮刷新都有时限。刷新保留系统预览选择及用户显式禁用，失败时可在本次会话从「检查更新」重试。实际预览由安装验收中的 Markdown Quick Look 请求核对。 [现有安装与 Quick Look 集成](../../platform/macos-file-integration.md)

## 4. 退出与安装的交接

### D040-04 更新退出时序

```mermaid
sequenceDiagram
    participant U as 用户或 macOS
    participant G as 原生 CloseGate
    participant C as AppController
    participant S as 草稿与持久化
    participant I as 更新安装事务
    U->>G: 退出或重启并更新
    G->>C: closeRequestId 与本次意图
    C->>S: 处理草稿并提交会话与设置
    alt 取消或持久化失败
        C->>G: 撤销请求或保留待处理
        G-->>C: 恢复界面或提供重试
    else 关闭准备完成
        C->>G: 完成关闭请求并释放工作区
        G->>G: 核验请求代次与安装意图
        G->>I: 提交安装许可
        alt 本地替换通过验证
            I-->>G: 已验证目标
            G-->>U: 正常退出或启动新版本
        else 安装失败
            I-->>G: 恢复结果与错误
            G-->>C: 取消关闭并恢复工作区
        end
    end
```

1. 在原生 `CloseGate` 记录关闭请求的模式及候选 ID。既有 `finish_close` 会直接允许退出。实现时增加“准备完成”和“提交退出”的边界。关闭 IPC 结果丢失时可查询同一请求状态，防止第二次安装、重复重启或放行新请求。
2. 继续使用 `LeaveCoordinator` 处理全部草稿。外部保存结果不确定、会话写入失败、设置 flush 未确认或取消退出时均不能授予安装许可。“仅本次会话”的设置退出选项仍可完成普通关闭，选择该项时推迟此次更新。
3. 从现有 `closeCommitFence` 接入资源收尾。原生收到准备信号后，重新核对同一个 close request、待安装候选、自动更新代次及新到的系统打开事件。取消和安装提交争用同一个门控状态。提交前撤销走原工作区恢复路径，提交后由安装事务负责收尾。安装准备信号还须绑定会话和设置已持久化的版本，分别覆盖两类设置存储。
4. 安装失败时撤销关闭意图，使用现有取消关闭路径恢复编辑/预览所有权、焦点与系统打开队列。已完成的正常文档保存继续有效。成功后由原生开启退出门控。普通退出等待用户下次启动，“重启并更新”仅启动已验证的同一安装路径。
5. 已进入替换阶段后，从旧进程收到的 Finder 打开意图按现有入口的大小和条数限制追加到私有临时记录，保留原事件 ID。新进程在常规队列接手，可靠提交后清理。回滚时由旧进程接手。对暂存失败保留可见反馈和原队列，安装流程留在可恢复路径。

退出已获准时，主 relay 写入失败的批次可写入同级私有目录 `update-finder-fallback-v1`。单批最多 10,000 项及 16 MiB 路径数据，保留原 ID，并在 8 个活跃批次有空位后整批重放。两个目录都不可写时，退出后改由 LaunchServices 交接。它保留原批次边界，过滤失效路径，按参数字节数分块，仅拆分失败块。该路径仍受原生队列容量限制，磁盘不可用且接收队列满时会记录交接降级，接收端报告 `BATCH_CAPACITY`。显式重启独立于文件交接结果。

新 relay 记录在收到事件时分配顺序号，内存、主目录和备用目录沿用该顺序号。进程启动代次保存在私有回执目录中，旧格式保留可读。每个目录首次发布前先持久化其发布状态。会话提交后先写入完成标记，待所有可能的副本都确认清理后再删除标记。只曾使用主目录的常态流程可以直接完成清理，已发布过的目录暂不可访问时，标记会跨重启保留。

## 5. 构建和隔离验证

Tauri Rust 使用 `2.12.7`，Updater 使用 `2.14.1`。原生层对 GitHub 请求施加来源、跳转、超时和字节限制，然后把清单交给 `restore_update`，用 `Update::verify` 验证带版本的签名。发行脚本通过锁定的 Tauri CLI 用 `signer sign --app-version` 生成该签名。最终落位由 QuickFile 执行同卷交换。

`npm run release` 从发布环境读取以下输入。

- `QUICKFILE_UPDATE_PUBLIC_KEY` 为 Tauri signer 的 `.pub` 文件全文。它会编入应用并用于核对产物。
- `QUICKFILE_UPDATE_PRIVATE_KEY` 或 `QUICKFILE_UPDATE_PRIVATE_KEY_PATH` 提供与公钥配对的私钥。若密钥受密码保护，同时提供 `QUICKFILE_UPDATE_PRIVATE_KEY_PASSWORD`。发布脚本将这些配置映射到 Tauri signer 的 `TAURI_SIGNING_*` 变量。
- `QUICKFILE_UPDATE_NOTES_FILE` 指向用于 `latest.json` 的 UTF-8 纯文本发布说明。

同批产出 DMG、`QuickFile_aarch64.app.tar.gz`、`.sig`、`latest.json` 和 `SHA256SUMS`。用 `node scripts/verify-release-install.mjs <build-receipt.json>` 挂载 DMG 并比较 DMG、归档和独立 app 的文件、签名及内嵌 Quick Look 扩展。GitHub 资产 URL 使用对应版本的 `v<version>` 标签。

`npm run test:rust -- updater::` 在 Apple Silicon 上运行本地 HTTP、临时 Tauri 签名密钥、合成 Mach-O 和真实 `codesign` 测试。事务夹具在其私有安装目录中验证交换前后进程中止、原 inode 回滚及外部替换冲突。安装版的系统默认应用、实际 Finder 打开和 Markdown Quick Look 请求仍需在隔离 macOS 用户中验证。

### AC040-06 隔离构建

在隔离的 macOS 测试用户中，从干净的候选源码运行以下命令。

```sh
node scripts/updater-fixture.mjs build 49265
node scripts/updater-fixture.mjs serve <fixture-directory>
```

构建回执 `fixture.json` 给出可启动的基础版本路径、候选版本和端口。基础版本取当前源码版本，默认将修订号加一作为候选版本，可用第三个命令参数指定更高的稳定版本。两份 app 保持正式 Bundle ID 和真实 Quick Look 扩展，使用临时签名密钥和仅监听 `127.0.0.1` 的清单服务器。开发构建的应用数据限制在该夹具目录；保留回执可核对实际启动版本和会话。使用同 Bundle ID 测试 Finder 和 Quick Look 时，应在隔离用户中执行。

测试入口由独立的 `updater-fixture` Cargo feature 编译。正式发布脚本拒绝此 feature，正式二进制只使用固定 GitHub 端点与编译时发布公钥。
