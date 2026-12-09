# Teacher 与 Keeper 的工具契约

这是首版应用侧工具约定。两位 agent 共享资料检索、原文读取、学习状态查询和关系查询。Teacher 还负责查找、核对公开资料。工具只读取资料并返回依据；反馈、推荐、关联及撤回走已有结构化教学输出，由应用校验、保存和发布。

工具由应用后端的执行器调用，教学端只声明名称、参数和可用场景，见[教学执行器与工具接入](08-teaching-executor.md)。按场景开放，单次任务实际暴露的工具通常在三到六个之间，不把全部工具一次交给模型。

## 工具清单

### 资料与原文

| 工具 | 谁在何时用 | 参数 | 成功返回的 `data` |
| --- | --- | --- | --- |
| `search_study_records` | 两者查当前问题需要的资料、笔记和已保存记录。 | `query`，`scope?` 为 `focus_node/focus_related/focus_graph/learner_history`，`limit?` 1 到 10。 | `matches`。每条含 `ref, record_kind?, title, excerpt_md, relation_note?, corrected_by_ref?`。`record_kind` 取自学习记录类型，模型据此区分教材、用户笔记、反馈和作答。 |
| `read_reference` | 两者拿到引用后读该版原文和所在位置。用户点名引用、应用已知来路或搜索命中均可提供引用。 | `ref`，沿用应用的 `{kind,id,revision,locator?}`。 | 按 `kind` 返回，见下表。 |
| `list_source_structure` | Teacher 判断主线范围边界、核对教材覆盖、回查原节位置。 | `source_ref`，可选 `depth`。 | `sections`。每条含 `title, locator, child_count?`。用于知道教材覆盖了什么，不是读正文。 |
| `search_public_sources` | Teacher 在从目标开局、限时规划、里程碑推进、核对教材疑点与补找公开资料时找公开来源（不用于支线普通 `ask` 判定是否另开学习树）。 | `query`，`limit?` 1 到 10。 | `matches`。每条含 `candidate_id, title, url, excerpt_md`。作为待核对来源。 |
| `read_public_source` | Teacher 核对从网上找到的来源，或应用已登记的用户提供的公开链接。 | `candidate_id`，可选 `section`。 | `ref, title, url, accessed_at, body_md`。应用留存这次用到的小节和定位，生成来源版本。 |

`read_reference` 按引用类型返回不同结构，调用方按 `kind` 取字段：

| `kind` | 返回的 `data` |
| --- | --- |
| `source` | `ref, title, body_md, locator`，可附 `corrected_by_ref`。 |
| `record` | `ref, record_kind, title, body_md`，可附 `corrected_by_ref` 和 `feedback_refs`。 |
| `node` | `ref, title, kind, objectives, knowledge_points, reading, activities, source_refs, prerequisite_edges`。 |
| `route` | `ref, title, kind, node_ids, counted_node_ids, edges`。 |
| `exam_item` | `ref, prompt_md, objective_ids, source_refs`。计时期间按本场锁定规则决定是否可读。 |
| `board` | `ref, node_id, cards_revision, strokes_revision, cards[], connectors[], snapshot_summary_md`（按 `locator.card_id` 或 `region` 可只返回指定卡片/区域快照）。 |

节点没有 `body_md`。要读节点内容用 `objectives`、`knowledge_points` 和 `activities`，不要期待正文。`objectives` 每项含 `id, text`；`knowledge_points` 每项含 `id, title, source_refs`；`activities` 每项含 `id, kind, objective_ids, prompt_md, source_refs`；`reading` 含 `intro_md, steps`。

### 学习状态与证据

| 工具 | 谁在何时用 | 参数 | 成功返回的 `data` |
| --- | --- | --- | --- |
| `get_learning_state` | Teacher 判断该不该邀请试做、能不能说「你已经会了」、是否满足强制回学条件；Keeper 判断旧证据能解释什么。 | `node_ref?`，`objective_id?`，`scope?` 为 `node/graph/learner`。至少给一个。 | `completion`、`evidence[]`、`difficulties[]`、`prerequisites[]`。 |
| `search_learner_statements` | Teacher 找用户以前对同一概念的说法和被纠正过的表达；Keeper 识别重复误解和跨分支冲突。 | `query`，`scope?` 为 `focus_node/focus_related/focus_graph/learner_history`，`include_feedback?`，`limit?`。 | `matches`。按概念或误解查用户的历次表达，不按资料查。 |

`get_learning_state` 的返回明细：`completion` 是该节点的完成标记；`evidence[]` 每项含 `objective_id, independence, demonstrated, record_ref, assessment_md`；`difficulties[]` 每项含 `feedback_ref, target_record_ref, category, severity, anchor_quote, hint_md, resolved`；`prerequisites[]` 每项含 `node_ref, completed, used_by_objective_id, reason_md`。

`category` 取 `supplement / misunderstanding / error / insufficient_basis`，定义见[共用契约](01-contract.md#焦点记录与学习状态)。条件不足或证据不足以判断时用 `insufficient_basis`，不硬判成前三类。

`search_learner_statements` 的 `matches` 每项含 `record_ref, record_kind, node_ref, branch_origin_ref?, excerpt_md, feedback?, corrected_by_ref?`；`feedback` 含 `ref, category, severity, anchor_quote, hint_md, resolved`。这个工具是「识别重复误解」和「处理跨分支冲突」两个 keeper 职责的基础。查不到只说明这次没找到相关表达，不能据此断定用户没学过或没犯过。

### 关系与提示

| 工具 | 谁在何时用 | 参数 | 成功返回的 `data` |
| --- | --- | --- | --- |
| `list_relations` | 两者查已存在的关系，避免重复提出；Teacher 判断当前内容与已有前置、类比的关系。 | `node_ref?`，`knowledge_point_id?`，`kind?`，`scope?` 为 `graph/learner`。至少给一个。 | `edges[]` 和 `relations[]`。 |
| `list_related_hints` | Teacher 事后复核已出现的关联提示；Keeper 判断是否已经提示过同一条。 | `node_ref?`，`status?` 为 `suggested/retracted/dismissed`，`since?`。 | `hints[]`。 |
| `read_hint` | Teacher 按提示 ID 取回当时的快照和依据，用于决定是否撤回。 | `hint_id`。 | `hint_id, relation_kind, reason_md, source_refs, focus_at_creation, task_snapshot, created_at`。 |

`list_relations` 的 `edges[]` 是图内边，每项含 `kind, from, to, reason_md`；`relations[]` 是跨图关系，每项含 `relation_kind, target_node_ref, knowledge_point_id?, reason_md, source_refs, status`。`list_related_hints` 的 `hints[]` 每项含 `hint_id, relation_kind, target_node_ref, knowledge_point_id?, reason_md, source_refs, focus_revision_at_creation, status`。

复核按当时的学习位置和依据判断，不用后来切换到的节点。关系类型为 `prerequisite / shared_concept / analogy / related`，定义见[共用契约](01-contract.md#对象和引用)。语义相近只用于提出候选，不能单靠相似分数确定前置方向或概念等价。

### 焦点与待办

| 工具 | 谁在何时用 | 参数 | 成功返回的 `data` |
| --- | --- | --- | --- |
| `get_focus_origin` | Teacher 了解这棵树因何而来、目标为何；Keeper 判断新树与原节点的来路。 | 无，或 `node_ref` 查指定节点的来路。 | `focus, origin?, graph_goal, node_objectives`。 |
| `list_pending_expressions` | Teacher 自主挑选适合核查的已保存表达。 | `node_ref?` 默认当前焦点节点，`limit?`。 | `expressions[]`。 |

`get_focus_origin` 的 `origin` 含 `node_ref, parent_branch_id?, depth, question_md, checkpoint, reason_md, created_at`，无来路时为空。`list_pending_expressions` 的 `expressions[]` 每项含 `record_ref, record_kind, trigger_action, excerpt_md, saved_at, feedback_count`，列出已保存且未被核查的版本（含 `finish_expression` 与通过三级门控的普通 `save`，排除草稿与已核查版本）。

## 怎么接

- 工具参数由模型提供，工具由应用后端的执行器调用，教学端只提供声明。应用从原教学任务带入学习者、触发时的焦点、操作类型和当时可用的资料范围。同一套工具供 teacher、keeper 和教材编排的每个生成步骤复用。工具调用复用已有的 `{data}`、`{error:{code,message,details}}` 响应约定。
- `search_study_records` 和 `search_learner_statements` 默认从当前节点查，其次是与当前节点有已知关系的节点（`focus_related`），再是本图，最后才扩到该学习者的其他图。`learner_history` 只在该学习者可见的范围内返回。
- **召回用语义，判定用模型。** 用户换一种说法时关键词会漏掉，所以首版就要有语义召回；关系类型、前置方向、概念是否等价、两条反馈是不是同一个误解，都由模型读原文判断，不由相似分数决定。
- 用到某段资料时，工作输入已经有原文就直接用。否则读取搜索命中的原文，确认实际内容、当时版本和是否已有纠正。成功读取的 `ref` 由应用登记到本任务的可引用范围。精确版本不存在时返回 `REF_UNAVAILABLE`。搜索无结果返回 `matches: []`，服务失败用 `TOOL_UNAVAILABLE`，由 teacher 告知依据是否充足。
- 应用数据库内部与模型交互一律使用带版本的 `Ref`，不在库内正文用无版本 `[[wikilink]]` 替代出处。`read_reference` 直接返回正文与结构化 `refs`；若导入的原始 Markdown 本身带有外部链接，保持原样不强行改写。Obsidian `[[wikilink]]` 由后端在导出 vault（`.zip`）时按稳定 `id` 动态渲染。
- 公开检索的摘要是找资料的线索。候选 ID 取自本任务搜索结果或应用已登记的用户链接。能读到实际内容才作为教学出处。打不开来源时，可换来源或请用户补材料。正文和外部网页用于取证，教学操作仍由当前任务决定。用到的公开原文片段、地址和查阅时间随结果保存。
- 应用侧仍持有正式状态。Teacher 可以输出核查结果、复习建议，或用提示 ID 提议撤回。Keeper 输出关联类型、理由和出处。焦点切换、完成标记、发布路线、采纳候选、改动考试及撤回提示由应用执行。

## 按场景开放

| 场景 | 首版接法 |
| --- | --- |
| 普通问答 | 应用先传当前问题、课内目标、焦点节点版本和用户点名材料。Teacher 按需用 `search_study_records`、`read_reference`、`get_learning_state`、`search_learner_statements`、`list_relations`、`get_focus_origin`。支线是否另开学习树按**学习目标是否长成独立大纲**判断，不在普通问答中为判定是否存在教材而联网搜索。 |
| 工作台主动扫描 | `teacher/workspace_scan` 在普通 `save` / 卡片文本更新通过三级省 Token 门控后触发。**只扫文字卡与 Markdown 卡正文（绝不截黑板图）**，优先用请求附带的增量 diff 与状态摘要做轻量路由，仅在必要时调 `get_learning_state`、`list_pending_expressions` 或 `get_focus_origin`，不重复全量读库。 |
| 表达核查 | Teacher 用 `read_reference` 读被核查版本，用 `get_learning_state` 了解已有证据、未解决反馈（用于逐条标 `resolves_feedback_refs`）和水平，用 `search_learner_statements` 判断是否重复误解。保留被纠正原稿及对应反馈的版本。面对模糊口语直觉时先出澄清选项，不直接硬判。 |
| 主动挑选待核查内容 | Teacher 用 `list_pending_expressions` 在已保存未核查表达（含 `finish_expression` 与过门控的普通 `save`）中挑选，再走核查流程。草稿不进入核查。 |
| Keeper 关联 | Keeper 用 `search_study_records`、`search_learner_statements`、`list_relations` 独立查找并给出处，用 `read_reference` 读回命中条目的原文，确认实际内容、当时版本和是否已有纠正，用 `get_learning_state` 判断旧证据能解释什么。若 teacher 已引用同一资料，将关联去重。需要撤回时 teacher 用 `list_related_hints` 和 `read_hint` 按原任务快照复核并给理由（用户已打开且可能误导时附 `correction_md`）。正文答复可先返回。 |
| 重复误解与跨分支冲突 | Keeper 用 `search_learner_statements` 找出同一概念或同一误解的历次表达，用 `list_relations` 判断相关知识点，用 `read_reference` 读回原文确认是不是同一个问题，再输出重复误解的证据链，或指出两条说法冲突及其适用条件。是否影响当前教学由 teacher 判断。 |
| 误解影响面追溯 | Teacher 核查出中/高级关键误解后，Keeper 用 `list_relations` 和 `search_learner_statements` 反查它可能影响过哪些旧内容，用 `read_reference` 读回原文确认受影响范围，输出可回看的旧节点和记录。由用户选择是否回看，不自动改掌握度或强制重学。 |
| 强制回学 | Teacher 用 `read_reference` 读两次卡点的原始记录版本，用 `get_learning_state` 核对前置的完成状态，用 `list_relations` 确认前置边。证据不足两条时只给解释和建议，不提强制回学；够两条才交应用复核。 |
| 导入问项 | Teacher 用 `list_source_structure` 看已上传材料的目录范围，用 `read_reference` 读用户点名的原文，据此生成一次性问卷问题与推荐选项。输出不带检索结果。 |
| 从目标开局、限时与教材补充 | Teacher 用 `search_public_sources`、`read_public_source` 查找并核对来源，用 `list_source_structure` 判断已有教材覆盖了什么。应用将采用的来源登记进 `source_catalog`，候选、里程碑和限时清单用这些来源。`teacher/limited` 与教材限时对称遵守 7 天门槛。 |
| 里程碑达成与推进 | `teacher/milestone_next` 用 `get_learning_state`、`search_study_records`、`read_reference` 核验当前里程碑的实际产出，并按需用 `search_public_sources`、`read_public_source` 准备下一项里程碑及连续候选。 |
| 按需图示与动画 | `teacher/visualize` 用 `read_reference`、`get_learning_state` 定位卡点与教材原图/公式，输出 Mermaid、内联 SVG 或受限沙箱交互 HTML 片段并存为 `visual_aid` 记录复用。 |
| 目标入口出题 | `teacher/generate_exam` 用 `read_reference`、`list_relations`、`get_learning_state` 核对所选范围的节点目标与来源，按客观考查目标出题并定死开闭卷与时长。 |
| 教材编排与支线续学 | `resume_branch` 直接消费原问题、支线原文和允许引用列表，并输出内部 `branch_summary`。`textbook_plan` 直接消费章节正文、资料目录与范围（并一并产出综合自测节点与题组）。两者的每个生成步骤都可按需调用工具补充依据，读到的来源按同一引用约定登记，不再依赖调用前预置快照。 |
| 整理与合并 | 手动 merge 用 `read_reference` 读被选中的记录原文，用 `list_relations` 和 `get_learning_state` 判断汇总后的目标与已有关系。资料整理见[资料整理与知识点入库](../design/record-normalization-draft.md)。 |
| 资料整理 | Keeper 用 `read_reference` 读各类来源的原文，用 `list_relations` 查已有关系，避免重复提出。抽取、规范化、去重合并、知识点对齐和存疑标注都由 keeper 判断；格式转换、定位、原件保存和落库由应用做。 |
| 收黑板整理 | `keeper/distill_board` 读取本次黑板快照（`read_reference(kind="board")`）、已有记录摘要与 `list_relations`，把黑板上有用的卡片、公式与手写推导提炼成干净 Markdown 记录入库并对齐知识点，不擦除或改写黑板本身。 |
| 计时自测 | 作答中的用户对话只走规则问答，应用对该任务禁用全部教学检索工具，需要时返回 `EXAM_LOCKED`。开考后后台自动按题面批量验题（用户报告题插队优先），交卷后的复盘恢复按需读取。 |
| 考后复盘 | Teacher 用 `read_reference` 读正式答卷和试题版本，用 `get_learning_state` 看已有证据，用 `search_learner_statements` 找以前对同一概念的说法，用 `list_relations` 判断相关知识点。补练与答卷分开存。 |

## 谁交付

- **应用后端**实现全部工具处理器和调用模型与工具的执行器，复用学习记录、版本读取、掌握证据、关系存储及来源存储。接入可替换的公开搜索和正文读取。语义召回首版即提供，检索服务可替换。在 [`examples.json`](examples.json) 的 `tool_cases` 中为四组工具各补至少一个用例，覆盖无命中、失效版本、跨图可见性、学习状态、提示撤回和考试限制。这六项现在都在共用样例里：`teacher_no_match`、`teacher_missing_revision`、`keeper_cross_graph`、`teacher_learning_state`、`teacher_hint_retraction`、`teacher_during_exam`。教学包的扩展用例不要再重复这六条。两段教学流程先用冻结快照跑，工具接入可并行。
- **产品与教学**把工具用法写进对应提示词和任务编排，声明每个操作和每个生成步骤可用的工具，规定何时主动查、何时继续解释、何时返回缺资料。用查到有用旧笔记、无关结果、版本缺失、重复误解、跨分支冲突和公开来源打不开的例子验收。
- **前端**按现有引用、候选和关联接口显示结果。查找和读原文由应用执行器与工具处理器完成，用户从条目点回来源。

[共用开发契约](01-contract.md) · [联调与验收](05-acceptance.md) · [Teacher、Keeper 与检索](../design/teacher-keeper-retrieval-draft.md)
