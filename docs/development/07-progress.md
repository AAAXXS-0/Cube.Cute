# 三人开发进度

更新于 2026-12-09。自用版已定稿的功能整批进入开发。有教材和从目标开始的两种学习入口一起推进，教学流程接当前可调用的真实模型服务。[教学执行器与工具接入](08-teaching-executor.md)和暂缓的平台接入单独登记。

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
| Markdown 编辑器组件包 | E1–E3 | **设计完成** | `markdown-editor` 分支的 `study-markdown-editor` 嵌入式改造：外观模式解耦（`standalone/card/exam`）、拆分公式快捷键与 AI 续写开关、黑板缩放弹窗 Portal、轻量静态渲染 `renderStudyMarkdownStatic` 与主系统联动钩子。契约与任务见[09 · Markdown 编辑器组件契约](09-markdown-editor.md)。 |

三包按已有代码接续完成剩余部分。接口尚在实现时，可先用共用样例开发调用方，真实接通后按[完整首版验收](05-acceptance.md)复跑。哪一项已开发，以用户按包确认的范围为准。

## 单独登记的事项

| 范围 | 状态 | 本次记录 |
| --- | --- | --- |
| 教学执行器与工具接入（T5） | **开发中** | 应用后端执行模型调用和工具调用，教学端提供提示词、工具声明、步骤函数和校验。接口、步骤协议和重试在[教学执行器与工具接入](08-teaching-executor.md)单列。T1、T2 与 B3、B6 都依赖它。 |
| AgentArts 平台接入与部署（T6） | **暂缓** | 平台审核阻塞。部署、凭据、传输适配和平台验收留在[教学执行器与工具接入](08-teaching-executor.md)的平台小节与[控制台配置](../../platform/agentarts-deployment.md)。解除条件：平台审核通过并能部署两个工作流。恢复时由平台节点承担执行器角色，教学端资产与业务结构不变。 |
| 资料整理与知识点入库 | **设计完成** | 异构资料规范化成统一 Markdown 记录、去重合并、知识点对齐和关系候选的设计已定，见[资料整理与知识点入库](../design/record-normalization-draft.md)。后端做抽取与存储，keeper 做整理判断。T4 与 B2 都要实现。 |
| 12-07 契约变更的样例同步 | **已同步** | 12-07 轮的 `knowledge_points`、`shared_concept`、`insufficient_basis_case`、`records_flow` 及六项 `tool_cases` 已同步进 `docs/development/examples.json`。代码仓实现请结合下方 12-08 对齐批次一并核对并重跑 `python -B -m unittest discover -s teaching/tests` 与 `check-examples`。 |
| 12-08 设计与开发文档全面对齐 | **待代码同步** | 文档侧与 `docs/development/examples.json` 联调样例已同步定稿：新增事件触发表与三级省 Token 门控（`teacher/workspace_scan` + `quiet/balanced/active`）、模糊口语表达澄清（`clarification_options`）、嵌套支线与内部 `branch_summary`、反馈逐条修正（`resolves_feedback_refs`）、确定性掌握度计算公式（`GET /graphs/:id/mastery`）、里程碑多轮闭环（`teacher/milestone_next`）、按需图示/动画（`teacher/visualize`）、目标入口出题（`teacher/generate_exam`）与取消考前协商（删 `PATCH /exams/:node_id/preview`）、`POST /graphs/:id/intake` 一次性问卷、`/graphs/:id/memory/*` 与 `/normalization/issues` 前后端补齐、`teacher/limited` 对称 7 天门槛、另开树恢复按目标边界判定、Obsidian 导出改为按 ID 动态渲染 `.zip` 且未采纳候选不落 `.md` 文件。请三端代码分支与 `teaching/examples.json` 按最新 01–06 及 `examples.json` 同步实现。 |
| 12-09 黑板工作台与 Keeper 透明玻璃房 | **待代码同步** | 新增[黑板工作台与 Keeper 透明玻璃房设计稿](../design/workbench-blackboard-draft.md)并全面同步至 00–06 与 `examples.json`：确立「外层学习图 + 内层一节点一黑板」、卡片/自由画笔/套索圈选/浮动演算纸、`board_hint_mode`（默认 `sticky` 便利贴 / 可切 `sidebar` 纯净黑板）、Harness Set-of-Mark（`#1/#2` 编号水印）按 `strokes_revision` 差量喂图、Keeper 自动/手动收黑板（`keeper/distill_board`，默认开启自动收，停笔 5 分钟或离开/完成有改动时运行）、以及 Keeper 透明玻璃房（右侧栏只看通俗工作动态无输入框，用户经 Teacher `keeper_delegations[]` 代为转达）。`study-markdown-editor` 已纳入 `markdown-editor` 分支并单列[09 · 编辑器契约](09-markdown-editor.md)（E1–E3）独立改造。验收新增 A18–A20。 |
| 教学操作的最小返回补齐 | **已对齐** | 契约补了 `teacher/pick_expression`、`teacher/plan_intake`、`teacher/exam_rules` 三个操作的最小返回和请求上下文，并把「整理、修订和回学」拆成手动整理、路线修订、强制回学三行。`operations.py` 的 `OPERATIONS` 与校验已覆盖这些操作，字段逐条对过；契约的 `pick_expression` 已按校验器改成 `record_ref` 必填，挑不出时走失败包。03 已补导入问项、主动挑选、强制回学两次证据门槛和考中规则问答的拒收规则，02 已补导入问项界面、主动核查的反馈出现时机和考中规则问答的显示约束。验收新增 A15、A16。 |
| 共用样例的工具用例补齐 | **已同步** | `teacher_learning_state` 和 `teacher_hint_retraction` 两条工具用例已搬进共用样例，`teaching/examples.json` 与 `docs/development/examples.json` 逐字节一致，`teaching/fixtures/teaching-cases.json` 里的两条重复用例已删。共用样例现在覆盖[工具契约](06-agent-tools.md)要求的六项。 |
| 教学执行器协议补齐 | **已对齐** | 08 补了第四个动作 `continue`（`prepare_textbook` 回 `section_inputs`，`append_analysis` 回 `section_id + analysis_json + row`）、`generate` 必带 `next_step` / `next_input`、教学服务自己的 400 / 422 / 业务包三分，以及 mock 模式跳过 `continue` 与分节链路。`protocol.py` 与 `run.py` 已按此实现，文档现在与代码一致。后端按 `next_step` 驱动，不自己写步骤序列。08 验收第 2 条必须用 `declarations` 模式跑，mock 不能交差。 |
| 跨仓样例一致性检查 | **已采纳** | 比对从单元测试挪到显式命令 `python -m teaching.run check-examples`，单元测试只读本仓文件；命令同时检查补充用例没有遮蔽共用样例。`.github/workflows/teaching.yml` 在 CI 里把 docs 分支 checkout 到代码仓旁边，再跑单元测试和比对。 |
| 扫描版 PDF 导入 | **设计中** | 按页由视觉模型识读，保留页码和原图，OCR 作可选兜底。[补充设计](../design/node-concept-draft.md#教材文件预处理的补充设计) |
