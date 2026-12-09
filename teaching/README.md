# 教学实现与本地联调

`teaching` 提供系统提示词、工具声明、步骤函数和校验规则。产品路径上的模型调用和工具调用由应用后端执行，本包不运行模型、不持有学习状态、不碰应用数据。`local_runner.py` 是同一套步骤函数的进程内客户端，只用于自测和复跑。应用后端负责模型与工具调用、学习图发布、焦点切换、版本保存及重试幂等。任务书、契约及开发进度在 `docs` 分支的 `docs/development/`，交接协议见 `08-teaching-executor.md`。

教材编排先检查范围，再逐节分析，全局编排后独立解题并对照验收。草案有可修补问题时，修补一次再重新验收。综合自测节点、隐藏题组和可选图示随编排一并备好，独立核查对自测题同样先解题再看参考解。支线续学从应用传入的焦点和原文版本出发，返回讲解、下一步、实际使用的出处，以及供后续接续的内部 `branch_summary`。

## 接口

`python -m teaching.run serve` 启动，默认监听 `127.0.0.1:8787`，只监听回环、不做鉴权。进程无状态，可随时重启或更换模型。

| 方法及路径 | 输入 | 输出 |
| --- | --- | --- |
| GET `/health` | 无 | `{ data: { mode, teaching_version } }`。`mode` 为 `declarations` 或 `mock` |
| POST `/config` | `{ role, operation }` | `{ data: { system_prompt, tools } }`，`tools` 每项含 `name, description, parameters` |
| POST `/steps` | `{ step, payload_json, ...inputs }` | `{ data: { action, ... } }` |
| POST `/validate` | `{ kind, request, output }` | `{ data: { outcome, issues } }` |

请求体不是 JSON 对象时返回 400 `INVALID_JSON`，契约错误返回 422 `{ error: { code, message, details } }`，未知路径返回 404。`/steps` 是纯函数，同输入同输出，不调模型、不读应用数据。

`/steps` 的 `action`：

| `action` | 返回字段 | 后端接着做什么 |
| --- | --- | --- |
| `generate` | `stage, prompt, context_json, tools, next_step, next_input`，分节产物带 `section_id`，修补带 `repair_round` | 用 `prompt`、`context_json` 和 `tools` 调模型并按需执行工具，把生成文本作为 `next_input` 传给 `next_step` |
| `continue` | `prepare_textbook` 返回 `section_inputs`；`append_analysis` 返回 `analysis_json`、`row`、`section_id` | 继续按步骤驱动，后端自己累积 `analysis_json` |
| `done` | `result_json` | 读业务结果包，走 `/validate` 和应用侧核对后发布 |
| `needs_source` | `result_json`、`issues` | 结束任务，按契约返回待补件范围 |

两个工作流的第一步是 `prepare_textbook` 和 `prepare_resume`（`resume_branch` 可作为别名传入）。其余步骤名由上一步的 `next_step` 给出，后端不需要预先知道教学内部的步骤序列。`repair_round` 由后端原样回传，教学端据此决定是否还允许修补。

`/validate` 的 `kind` 为 `textbook_plan`、`resume_branch` 或 `role/operation`。

### 与文档的对应

`08-teaching-executor.md` 现在写明第四个动作 `continue`（`prepare_textbook` 回 `section_inputs`，`append_analysis` 回 `section_id + analysis_json + row`），并要求 `generate` 必带 `next_step` 和 `next_input`，后端不写教学内部的步骤序列。`01-contract.md` 补了 `teacher/plan_intake`、`teacher/review_back`、`teacher/pick_expression` 和 `teacher/exam_rules` 的最小返回与请求上下文。

12-08 那一轮全面对齐也已落地：新增 `teacher/workspace_scan`、`teacher/milestone_next`、`teacher/visualize`、`teacher/generate_exam` 四个操作，`teacher/limited` 与教材限时对称遵守 7 天门槛，答复类操作补 `resolves_feedback_refs` 和 `clarification_options`，`resume_branch` 补 `branch_summary`，`textbook_plan` 补 `intake_answers`、`visual_preference`、`visual_style`、`exam_nodes` 和 `reading.visual_aids`，证据的 `demonstrated` 收敛为 `recall/execute/explain/transfer`，记录补 `visibility` 和 `visual_aid` 类型。引用规则改为库内一律用带版本 `Ref`，正文不写 `[[wikilink]]`，由应用在导出 Obsidian 时按稳定 `id` 渲染。`pick_expression` 的 `record_ref` 按契约恢复为必填，挑不出内容时走失败包，应用按「本轮不核查」处理。

12-09 的黑板工作台与 Keeper 透明玻璃房也已落地。新增 `keeper/distill_board`：只提炼黑板上的有效内容入库，每篇记录带指向本次黑板快照的 `board` 引用，绝不擦除或改写黑板，并给一段面向普通用户的 `summary_note_md`。答复类操作补 `keeper_delegations`（用户经 Teacher 向 Keeper 交代指令的唯一通道）和反馈的 `target_card_id`，`workspace_scan` 补 `target_card_id` 且只看文字卡与 Markdown 卡正文。引用类型新增 `board`，`read_reference` 按 `kind=board` 返回 `node_id`、`cards_revision`、`strokes_revision`、`cards`、`connectors` 和 `snapshot_summary_md`。应用按 `strokes_revision` 差量决定是否随提问附上 Set-of-Mark 黑板三件套，教学端只消费，不自己截黑板图。

### mock 模式

`serve --mock` 的 `/health` 报 `mock`。此时 `/steps` 对工作流的第一步直接回放 `examples.json` 的样例结果（`action: done`），请求与样例不匹配时返回 `MOCK_CASE_NOT_FOUND`，其余步骤仍走真实步骤函数。`/config` 和 `/validate` 在两种模式下相同。用途是让后端在没有模型时也能跑通任务、幂等和发布链路。

mock 模式跳过 `continue` 和整条分节链路，后端在 mock 下测不到分节驱动、按节落盘和断点重试。`08-teaching-executor.md` 的验收第 2 条必须用 `declarations` 模式跑，mock 不能交差。

## 离线自测与实跑

在 `Cube.Cute` 根目录用 Python 3.9 或以上版本执行。依赖均为标准库。以下命令是教学端自测和复跑，不是产品路径。

配置可访问的 Chat Completions 兼容模型。基础地址含 `/v1` 或服务自身的 API 前缀。需要鉴权时设置 `TEACHING_MODEL_API_KEY`。`TEACHING_MODEL_TIMEOUT_SECONDS` 默认每次模型调用 120 秒。模型接口没有 JSON mode 时可设 `TEACHING_MODEL_JSON_MODE=0`，输出仍按业务规则解析。变量见 [local.env.example](local.env.example)。使用 Ollama 时，地址可填 `http://127.0.0.1:11434/v1`。 [Ollama 接口文档](https://docs.ollama.com/api/openai-compatibility)

```powershell
$env:TEACHING_MODEL_BASE_URL = 'http://127.0.0.1:11434/v1'
$env:TEACHING_MODEL = '<已可调用的模型名>'
python -B -m teaching.run execute resume --receipt resume-local.json
python -B -m teaching.run execute resume-alt --receipt resume-alt-local.json
python -B -m teaching.run execute textbook --receipt textbook-local.json
python -B -m teaching.run execute textbook-missing --receipt textbook-missing-local.json
python -B -m teaching.run serve
```

`execute --request-file <文件>` 可接实际业务 JSON，传 `-` 则读 UTF-8 标准输入。`--receipt` 保存原请求、结果、调用模式、流程版本和各阶段的模型及耗时。`execute <样例> --mock` 与 `serve --mock` 用固定样例联调。产品验收使用真实模型的回执与应用结果。

离线 runner 按 `action` 推进，与后端走同一套步骤函数。它不执行教学工具，工具相关的验收要在后端执行器里跑。

如果只有 Codex 内置的 Python，可将命令里的 `python` 换成 `& $teachingPython`。

```powershell
$teachingPython = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
```

## 与应用后端交接

`prepare_textbook` 返回的 `section_inputs` 由后端逐节驱动：每节一次 `analyze_section`（`generate`），再调 `append_analysis` 归一化，后端累积 `analysis_json`。分节之间没有依赖，后端可并行，也可按节落盘后单独重跑。进程内自测见 [execute_workflow](local_runner.py) 的 `analysis_json` 和 `on_section`，HTTP 侧的同一套驱动见 [test_local_runner.py](tests/test_local_runner.py) 的 `drive`。

后端执行器发进度事件 `started / model_call / section / result / error`，只作进度通知，唯一权威结果是最终业务结果包。断点存在应用侧，按任务和 `section_id` 保存。教学端只复用与本轮目标、意图和来源定位匹配且有效的分节分析。

`prepare_review` 交给模型的草案里，自测题只带题面、目标和出处，不带参考解。独立核查因此要对自测题同样先解一遍，返回的 `independent_json` 除 `answers` 外还要带 `exam_answers`（每项含 `exam_node_id`、`item_id`、`solution_md`）；草案没有 `exam_nodes` 时该数组留空。缺题按 `INCOMPLETE_INDEPENDENT_CHECK` 处理，与过关题一致。`compare_review` 才把草案参考解和独立作答一起交给对照验收。

单步和校验也可以在命令行复跑：

```powershell
python -B -m teaching.run step <步骤请求 JSON 或 ->
python -B -m teaching.run validate <校验请求 JSON 或 ->
```

## 联调样例

```powershell
python -B -m unittest discover -s teaching/tests -v
python -B -m teaching.run cases
python -B -m teaching.run check-examples
python -B -m teaching.run execute textbook-missing --mock
python -B -m teaching.run execute resume-alt --mock
```

`fixture` 默认打印业务请求，`--format expected` 打印用于 mock 的合成预期。用 `verify <样例> <响应文件>` 校验保存的结果。

| 样例 | 验收项 |
| --- | --- |
| `textbook`, `textbook-missing` | 覆盖三节、全书／核心路线、A 到 B 的必要前置及 C 的独立起步。剔除 `sec_2` 后指出待补节。 |
| `textbook-add` | 旧 DNS 节点可复用，旧 TTL 节点的学习目标不足以覆盖新增要求。 |
| `textbook-7`, `textbook-3` 及各自 `-assessment` | 至少七天可生成限时路线。三天返回带出处的优先清单。对照实际考核范围与采用教材基础时的理由。 |
| `resume`, `resume-alt` | 同一原问题用两篇支线成果。检查解释和下一步随条件改变，引用 `rec_s_note` 和 `rec_s_alt` 各自的第 1 版。 |
| `resume-empty`, `resume-unrelated`, `resume-stale` | 继续处理原问题并给一步具体动作。空支线、无关正文和失效版本均不作为续学成果引用。 |
| `textbook-rate` | 两章四节的变化率教材跨节编排。预期草案将第一章平均速度用于第二章差商，在不同题中验算并保留原节出处。 |

7 天路线和 3 天清单用例沿用任务书规则。清单的工作流 `result` 以 `{kind, items, note_md}` 交付，应用补自己的 `graph_id`。接入时由后端按共用契约核对这一映射。命令和测试读取本分支的[样例快照](examples.json)，短教材在 [fixtures](fixtures/network-mini-textbook.md)。

`study_checklist` 有两个来源，形状相同：教材入口由 `textbook_plan` 在 `intent=limited` 且 `days_available` 少于 7 天时产出；目标入口由 `teacher/limited` 在可用天数少于 7 天时产出。`teacher/limited` 不少于 7 天时返回限时 `milestone`、精简 `candidates` 和 `source_catalog`。两者容易混，接入时按入口区分。

`teaching/examples.json` 与 `docs` 分支的 `docs/development/examples.json` 逐字节保持同一份内容，用 `python -m teaching.run check-examples` 比对，命令同时检查补充用例没有遮蔽共用样例。单元测试只读本仓文件。12-07 那一轮同步的内容：节点级 `knowledge_points`（带稳定 ID）、`shared_concept` 关系、`insufficient_basis` 反馈样例、记录响应的 `record_kind`、关联提示的 `hint_id/knowledge_point_id/source_refs`、`purpose: records` 上传与 `/nodes/:id/related` 样例、公开视频来源、`imported` 记录的 `node_id` 为空、`teacher_learning_state` 与 `teacher_hint_retraction` 两条工具用例。12-08 这一轮同步的内容：`proactive_scan_case`、`visualize_case`、`memory_cases`，以及 `goal_flow` 里的 `milestone_next`、`limited_goal_7d`、`limited_goal_3d`、`generate_exam` 和 `feedback_case` 里的 `fuzzy_clarification_case`、`partial_recheck_output`。`test_operations.py` 会把这些共用样例直接过一遍操作校验，改契约时先看它们。

本地测试覆盖独立验题、修补后再验收、章节重试、来源版本、路线与活动结构、步骤协议和操作校验。模型传输测试用本机模拟模型接口，验证请求、故障及重试。T4 的教学提示词在 [teacher-keeper.md](prompts/teacher-keeper.md)。[补充用例](fixtures/teaching-cases.json) 包含 merge、关联复核、考中规则回应、勘误、作废、考后复盘、十二个工具的调用记录和 `operations` 下的操作输出样例，配合 `examples.json` 里的 `goal_flow`、`feedback_case`、`insufficient_basis_case`、`keeper_case`、`records_flow`、`proactive_scan_case`、`visualize_case`、`memory_cases`、`blackboard_case` 联调。

## T4 教学工具

按 `docs` 分支的 `06-agent-tools.md` 启用对应工具。十二个工具分四组：资料与原文、学习状态与证据、关系与提示、焦点与待办。`teaching_config(role, operation)` 生成系统提示词与本任务可用的函数声明，声明含 `name, description, parameters`。后端执行器把声明交给模型，用本次教学任务的学习者、焦点和资料范围执行真实工具处理器。工具调用成功后，应用按契约登记本次可引用的版本和位置。工具在所有生成步骤可用，包括教材编排的分节分析和全局编排。

按场景开放，单次任务实际暴露的工具通常在三到六个之间，不把十二个工具一次交给模型。

为教材编排准备公开资料时，从成功的 `read_public_source.data` 取 `ref.id`、`ref.revision`、`ref.locator`、`title`、`url` 和 `accessed_at`，把 `body_md` 存为 `source_catalog` 条目里的 `excerpt_md`。教材工作流据此校验来源的精确版本和位置。

| 场景 | 开放工具 |
| --- | --- |
| Teacher 问答、下一步建议 | `search_study_records`、`read_reference`、`get_learning_state`、`search_learner_statements`、`list_relations`、`get_focus_origin` |
| Teacher 核查 | `read_reference`、`get_learning_state`、`search_learner_statements` |
| Teacher 工作台主动扫描 | `get_learning_state`、`list_pending_expressions`、`get_focus_origin` |
| Teacher 主动挑选待核查内容 | `list_pending_expressions` |
| Teacher 复核关联 | `list_related_hints`、`read_hint` |
| Teacher 强制回学建议 | `read_reference`、`get_learning_state`、`list_relations` |
| Teacher 目标开局、限时规划、教材补充 | `search_public_sources`、`read_public_source`、`list_source_structure` |
| Teacher 里程碑达成与推进 | `get_learning_state`、`search_study_records`、`read_reference`、`search_public_sources`、`read_public_source` |
| Teacher 按需图示与动画 | `read_reference`、`get_learning_state` |
| Teacher 目标入口出题 | `read_reference`、`list_relations`、`get_learning_state` |
| Teacher 编排前的目标确认 | `list_source_structure`、`read_reference` |
| Keeper 找关联 | `search_study_records`、`read_reference`、`search_learner_statements`、`list_relations`、`get_learning_state` |
| Keeper 重复误解、跨分支冲突、影响面追溯 | `search_learner_statements`、`list_relations`、`read_reference` |
| Keeper 资料整理 | `read_reference`、`list_relations` |
| Keeper 收黑板整理 | `read_reference`、`list_relations` |
| 整理与合并 | `read_reference`、`list_relations`、`get_learning_state` |
| 考中规则问答和后台验题 | 使用各自的任务快照，禁用全部教学检索工具 |

`06-agent-tools.md` 的场景表现在给 keeper 的关联、重复误解、跨分支冲突和影响面追溯都列了 `read_reference`，本实现的开放范围与之一致。支线是否另开学习树按学习目标是否长成独立大纲判断，普通问答不再为判定有没有教材而联网搜索，`search_public_sources` 只留给目标开局、限时规划、里程碑推进和教材补充。

以下命令输出模型配置和 A10 的本地复跑记录。

```powershell
python -B -m teaching.run teaching-config teacher ask
python -B -m teaching.run tool-replay
python -B -m teaching.run tool-replay keeper_cross_graph
python -B -m teaching.run tool-replay teacher_public_source --alternate
python -B -m teaching.run tool-replay teacher_during_exam
```

`tool-replay` 读取 `examples.json` 的 `tool_cases` 与补充的无关关联样例，输出标为 `mock`。本地校验检查工具场景、版本及定位、候选归属和读取后可引用的范围。实际联调中还要根据原文检查推荐和关联是否有教学用途，并在应用中核对跨图权限、真实搜索与考中限制。

`06-agent-tools.md` 要求共用样例覆盖无命中、失效版本、跨图可见性、学习状态、提示撤回和考试限制六项，这六条现在都在 `examples.json` 的 `tool_cases` 里。本分支在 [teaching-cases.json](fixtures/teaching-cases.json) 里只补教学端自测用的无关关联、历次表达、待核查表达、焦点来路和教材目录调用记录，不再重复那六条。

## 后续恢复平台接入

HTTP 鉴权、部署环境变量、`payload_json` 封装、SSE 解析和回执在 [platform_adapter.py](platform_adapter.py)。恢复接入时读 `docs` 分支的 `platform/agentarts-deployment.md`，由平台节点担任执行器角色。继续使用 `teaching.run invoke` 发起平台调用，`fixture --format api` 可打印平台请求体。
