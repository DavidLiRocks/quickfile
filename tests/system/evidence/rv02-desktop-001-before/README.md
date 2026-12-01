# RV02-DESKTOP-001 修复前证据

2026-12-01，在任何修复代码/契约编辑之前保存。`fingerprints.json` 记录原始路径与 SHA-256；`snapshot/` 下为对应文件的原字节副本，文件名附加 `.snapshot`，避免被 TypeScript/Vitest/ESLint 当作当前程序执行。

包含初次交付的三个模块、43 项测试及配置、契约/实施报告、root 的审查页、原始独立探针及输出。原始 `src/app/system-open-coordinator.ts` 指纹为 `1f1bcd65034d45b241a13695d139011b6a8bddad79277ab87bb162bb65256eff`，与 root 探针一致。root 的原始审查文件未改；缺陷状态由 root 独立复验后维护。
