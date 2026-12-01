# 文本会话与独立资源集成层

日期：2026-12-01。当前为主流程集成的独立模块，未声明M02-2产品出口通过。

`src/app/text-session.ts`拥有BufferStore、SaveCoordinator及每个原生baseline对应的registration。ensure按文档串行，重复激活不重读磁盘；重复登记只转移原baseline，不替换dirty正文或历史。保存确认后同步追踪新baseline，下一次登记转移保存返回的版本。重载先生成独立DiskBufferInput，只有LeaveCoordinator原子采用后才替换所有权，未采用候选明确释放。clean回收保留活动/dirty/组合/保存预约中的缓冲区，并释放对应原生baseline。

`src/app/text-resource-source.ts`只申请真实open_document_resources授权，与文本读取和保存分离。晚到或身份不匹配的scope立即清理。正常生命周期由调用方先清除预览候选/已提交资源，再dispose父scope与原生token；dispose幂等，源文未保存也不影响相对资源读取。

新增`tests/save/text-session.test.ts`8项与`text-resources.test.ts`4项，实际通过；当时保存/离开目录共49项通过。定向lint与typecheck通过。覆盖旧dirty基线转移、失败transfer、无效编码/迟到读取回收、重载候选保留/采用、保存精确混合EOL、clean回收与资源关闭顺序。独立review已派发，发现回本模块修复。

原生registration在picker/drop返回前就会变化；在途保存终态查询及旧owner基线释放必须按M2B正式契约收敛。这些跨层行为需要原生和产品集成验证，纯mock不作为真实磁盘/权限或产品验收证据。

独立审查确认RV02-TEXT-001/002：clean回收会穿过在途owner转移，候选计数还会重写LRU。已排除所有在途lane，使用无访问副作用的dirty枚举，并确保ensure返回前清理已完成lane。最终14项定向测试、正确预期探针与lint独立通过，两项复查关闭；[原始问题、一次修复中失败及最终证据](./review-text-session.md)均保留。
