# M2D 默认原生回合：只读系统可见性诊断

归档日期：2026-12-01（Asia/Shanghai）。本附件保存本线程先前已实际返回的系统观测，没有为归档重新运行观测或启动应用。

## 原始观测与来源

`system-observation-20261201T052635Z.json` 是此前 `functions.exec` → `exec_command` → `/usr/bin/swift -` 的 JSON 标准输出按字段和值转存；仅重新排版空白，未根据后续状态回填数值。该执行会话 ID 为 `13744`，最终输出 chunk ID 为 `67df64`，进程退出码 0。

原始 `observedAt` 为 **2026-12-01T05:26:35Z**，即 **2026-12-01 13:26:35 +08:00**。观测调用：

- `CGSessionCopyCurrentDictionary()`：只取白名单会话状态值，并记录可用字段名称，没有归档用户名、会话 UUID 或其他字段的值。
- `NSWorkspace.shared.frontmostApplication`：取得前台进程属性。
- `NSWorkspace.shared.runningApplications`：仅筛选 bundle ID 前缀 `dev.fast-file.m2d-product-probe`；结果为空。
- `CGWindowListCopyWindowInfo([.optionAll,.excludeDesktopElements],kCGNullWindowID)`：仅保留上述目标 PID 的窗口元数据；结果为空，不导出其他应用窗口内容。
- `CGGetActiveDisplayList` / `CGDisplayIsAsleep`：调用状态为 0（成功），本次活动显示器列表为空。
- `AXIsProcessTrusted()` / `CGPreflightScreenCaptureAccess()`：只读取现有授权状态，未请求权限、截图、注入输入或激活应用。

实际结果：`CGSSessionScreenIsLocked=true`；前台为 `com.apple.loginwindow`、PID 174、active=true；目标 M2D 应用/窗口均为空。该快照能证明**这个观测时刻**的会话已锁屏，没有正在运行的 M2D 测试应用。它不能证明先前每次失败时已经锁屏，也不能证明外部 activation helper 在正常 GUI 会话中必然成功。

## 与失败回合的关系

关联既有证据为 `tests/product-editing/native/evidence/product004-final1/result.json`，其 temporary 为：

```text
/var/folders/kk/kz_ttz6j7wg98y63l4lff9240000gn/T/fast-file-m2d-product-QQMaAl
```

该目录的 `probe-result.json` 最后 stage 为 `held-close-before-native`，时间 **2026-12-01T05:22:45.853Z（13:22:45.853 +08:00）**。记录显示 WK document hidden/focus=false，cleanup/资源释放/session 已有 ACK 或 fulfilled；测试前端把 `finishClose(true)` 挂起在发送给 Rust 之前，最后一条 `deadline:finish-close` 为 pending。宿主之后以 60s poll timeout 结束。系统快照发生在此回合之后，**不能把 13:26:35 的锁屏状态当成 13:22:45 或其他失败时刻的同刻证据**。

脚本中的 `open -a <exact installed app>` 与 AppleScript `tell application <exact path> to activate` 均返回 0，只能证明请求成功发送，不能证明目标应用 active 或窗口 onscreen。生产 `native02::foreground` 已有 show/unminimize/set_focus；Tao 0.35.3 的 set_focus 底层也执行 makeKeyAndOrderFront 与 NSApplication 激活。没有发现需要为此增加默认 IPC 权限的依据。

## 后续验证建议与范围

root 已通知 M2D 停止重复 native 回合并保留 unverified。后续应先确认已解锁、有活动显示器的交互 GUI 会话，再启动唯一测试实例；必要时以独立 NSRunningApplication helper 按 PID/bundle ID/可执行路径校验目标、unhide/activate，并在运行主 RunLoop 后实际观测 active/hidden/frontmost PID 与目标 CGWindow 的 onscreen/alpha/bounds。最后才以 WK 的真实 visibility/focus 判定是否具备前台测试条件。activation 请求的布尔返回不等于完成；不能伪造 visible、改 JS 时钟、添加测试命令或借此扩大产品权限。

本诊断未改生产代码，未启动测试应用，未激活其他应用，未新增权限。没有因此重新打开或关闭 PRODUCT-004；最终产品全屏/物理交互及本回合未完成部分仍为 unverified。
