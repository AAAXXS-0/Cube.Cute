# 三人开发进度

更新于 2026-12-07。自用版已定稿的功能整批进入开发。有教材和从目标开始的两种学习入口一起推进，教学流程接当前可调用的真实模型服务。[教学执行器与工具接入](08-teaching-executor.md)和暂缓的平台接入单独登记。

## 状态怎么更新

| 状态 | 什么时候标记 | 文档怎么更新 |
| --- | --- | --- |
| 设计中 | 功能或方案还在讨论。 | 把要解决的问题和备选方案记在设计稿，进度表链接到对应位置。 |
| 设计完成 | 用户确认了行为、范围和验收条件。 | 把确定的内容按分工写入三份任务书。跨包的规则写进共用契约，由任务书注明本包负责的部分。已确定但等待外部条件的工作在备注写明阻塞。 |
| 开发中 | 已定稿的任务纳入本轮开发，负责人按当前缺口实现或联调。 | 记录包名、任务范围和当前阻塞。分项完成按用户回报登记。 |
| 已开发 | 用户按包确认了已完成的范围。 | 把对应条目标为已开发，并记下已知的本地或联调结果。 |
| 暂缓 | 已定稿但因外部条件或优先级暂不进入开发。 | 写明阻塞原因和解除条件。条件解除后按实际情况回到设计完成或开发中，不长期停在这一格。 |

整包状态和分项状态各自记录。报进度时用「包名 · 任务编号或功能 · 状态 · 可选备注」。完成后再扩展功能时，为新的范围单独登记条目，便于回看已交付的版本。

## 自用版开发范围

| 开发包 | 任务 | 状态 | 范围 |
| --- | --- | --- | --- |
| 前端包 | F1–F4 | **开发中** | 两种入口、学习图与焦点、导入与候选、分支和合并、记录与反馈、关联、导出、自测及复盘。 |
| 应用后端包 | B1–B6 | **开发中** | 真实 API、持久化、来源版本、知识点与跨图关系、教材和目标式规划、分支与合并、十二个工具处理器、资料整理任务、教学执行器、评估、自测和联调。 |
| 教学包 | T1–T4 | **开发中** | 教材编排与验收、支线续学、目标式候选、核查、keeper 关联与重复误解判断、资料整理、出题和复盘的提示词、工具声明、步骤函数与校验。 |

三包按已有代码接续完成剩余部分。接口尚在实现时，可先用共用样例开发调用方，真实接通后按[完整首版验收](05-acceptance.md)复跑。哪一项已开发，以用户按包确认的范围为准。

## 单独登记的事项

| 范围 | 状态 | 本次记录 |
| --- | --- | --- |
| 教学执行器与工具接入（T5） | **开发中** | 应用后端执行模型调用和工具调用，教学端提供提示词、工具声明、步骤函数和校验。接口、步骤协议和重试在[教学执行器与工具接入](08-teaching-executor.md)单列。T1、T2 与 B3、B6 都依赖它。 |
| AgentArts 平台接入与部署（T6） | **暂缓** | 平台审核阻塞。部署、凭据、传输适配和平台验收留在[教学执行器与工具接入](08-teaching-executor.md)的平台小节与[控制台配置](../../platform/agentarts-deployment.md)。解除条件：平台审核通过并能部署两个工作流。恢复时由平台节点承担执行器角色，教学端资产与业务结构不变。 |
| 资料整理与知识点入库 | **设计完成** | 异构资料规范化成统一 Markdown 记录、去重合并、知识点对齐和关系候选的设计已定，见[资料整理与知识点入库](../design/record-normalization-draft.md)。后端做抽取与存储，keeper 做整理判断。T4 与 B2 都要实现。 |
| 契约变更的样例与实现同步 | **待同步** | 契约这一轮改了：知识点提升为节点的 `knowledge_points`（带稳定 ID）、关系类型补 `shared_concept`、工具扩到十二个、正文改 Obsidian 原生写法、`imported` 记录的 `node_id` 可空、`/graphs/:id/sources` 的 `purpose` 补 `records`、`/nodes/:id/related` 补 `hint_id/relation_kind/knowledge_point_id/source_refs`、限时清单来源允许公开视频、`core` 路线相对稳定、反馈类别补 `insufficient_basis`。`docs/development/examples.json` 和代码分支 `teaching/examples.json` 要一起改，`feedback_case` 另补一个条件不足的例子，`teaching/workflow.py` 的节点校验和 `teaching_tools.py` 的 `TOOLS`/`TASKS` 同步改，改完重跑 `python -B -m unittest discover -s teaching/tests`。由代码负责人执行，文档侧已定稿。 |
| 教学操作的最小返回补齐 | **待同步** | 契约补了 `teacher/pick_expression`、`teacher/plan_intake`、`teacher/exam_rules` 三个操作的最小返回和请求上下文，并把「整理、修订和回学」拆成手动整理、路线修订、强制回学三行，强制回学写明两次证据是硬校验。`operations.py` 的 `OPERATIONS` 已覆盖这些操作，字段以契约为准。验收新增 A15（导入问项）和 A16（主动挑选待核查内容）。 |
| 共用样例的工具用例补齐 | **待同步** | `teacher_learning_state` 和 `teacher_hint_retraction` 两条工具用例已搬进 `docs/development/examples.json` 的 `tool_cases`，共用样例现在覆盖[工具契约](06-agent-tools.md)要求的六项。代码侧要做两件事：`teaching/examples.json` 与 `docs/development/examples.json` 逐字一致；`teaching/fixtures/teaching-cases.json` 里这两条重复用例删掉，否则合并后会被同名遮蔽。 |
| 教学执行器协议补齐 | **已对齐** | 08 补了第四个动作 `continue`（`prepare_textbook` 回 `section_inputs`，`append_analysis` 回 `section_id + analysis_json + row`）、`generate` 必带 `next_step` / `next_input`、教学服务自己的 400 / 422 / 业务包三分，以及 mock 模式跳过 `continue` 与分节链路。`protocol.py` 与 `run.py` 已按此实现，文档现在与代码一致。后端按 `next_step` 驱动，不自己写步骤序列。08 验收第 2 条必须用 `declarations` 模式跑，mock 不能交差。 |
| 跨仓样例一致性检查 | **待同步** | `teaching/tests/test_operations.py` 里比对 `teaching/examples.json` 与 `Cube.Cute-docs/docs/development/examples.json` 的用例读的是仓库外的兄弟目录：队友单独 clone `Cube.Cute` 时跳过，docs 仓有未提交改动时会因为与本次改动无关而失败。建议改成显式命令（如 `python -m teaching.run check-examples`），需要同步时手动跑，CI 再跑一次，单元测试保持自洽。由代码负责人决定是否采纳。 |
| 扫描版 PDF 导入 | **设计中** | 按页由视觉模型识读，保留页码和原图，OCR 作可选兜底。[补充设计](../design/node-concept-draft.md#教材文件预处理的补充设计) |
