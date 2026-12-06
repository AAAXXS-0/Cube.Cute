# 教学实现与本地联调

`teaching` 提供系统提示词、工具声明、步骤函数和校验规则。产品路径上的模型调用和工具调用由应用后端执行，本包不运行模型、不持有学习状态、不碰应用数据。`local_runner.py` 是同一套步骤函数的进程内客户端，只用于自测和复跑。应用后端负责模型与工具调用、学习图发布、焦点切换、版本保存及重试幂等。任务书、契约及开发进度在 `docs` 分支的 `docs/development/`，交接协议见 `08-teaching-executor.md`。

教材编排先检查范围，再逐节分析，全局编排后独立解题并对照验收。草案有可修补问题时，修补一次再重新验收。支线续学从应用传入的焦点和原文版本出发，返回讲解、下一步和实际使用的出处。

## 当前代码与目标形态

`serve` 目前仍是旧形态：`POST /workflows` 由教学端跑完模型再返回结果。按 `08-teaching-executor.md`，要改成声明与步骤接口，模型调用交给后端。待改清单：

- `http_service.py` 的 `/workflows`、`/workflows/events` 换成 `/config`、`/steps`、`/validate`。
- `local_runner.py` 里「步骤 → 提示词」的映射改成由步骤函数返回 `prompt`、`context_json` 和 `tools`，驱动方只按 `action` 推进。
- `model_client.py` 只保留给离线自测，不再是产品路径。
- `teaching_tools.py` 的 `TOOLS` 从四个扩到 `06-agent-tools.md` 的十二个，分资料与原文、学习状态与证据、关系与提示、焦点与待办四组。
- `teaching_tools.py` 的 `TASKS` 补 keeper 的新操作：`find_recurring_misconception`、`find_conflict`、`trace_impact`、`normalize_records`。`teacher/ask` 要开放 `search_public_sources`，否则支线里无法判断是否已长成独立课程。
- `workflow.py` 的节点输出补带稳定 ID 的 `knowledge_points`，替换原来无 ID 的 `key_points`。
- `normalize_records` 的正文按 Obsidian 原生写法产出：库内关联用 `[[wikilink]]`，关系类型放 front matter 键，稳定 `id` 放 front matter，出处不进正文。规则见 `docs` 分支的 `record-normalization-draft.md`。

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

如果只有 Codex 内置的 Python，可将命令里的 `python` 换成 `& $teachingPython`。

```powershell
$teachingPython = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
```

## 与应用后端交接

服务默认监听 `127.0.0.1:8787`，只监听回环、不做鉴权。进程无状态，可随时重启或更换模型。

| 方法及路径 | 输入 | 输出 |
| --- | --- | --- |
| GET `/health` | 无 | `{ data: { mode, teaching_version } }` |
| POST `/config` | `{ role, operation }` | `{ data: { system_prompt, tools } }`，`tools` 每项含 `name, description, parameters` |
| POST `/steps` | `{ step, payload_json, ...inputs }` | `{ data: { action, ... } }` |
| POST `/validate` | `{ kind, request, output }` | `{ data: { outcome, issues } }` |

`/steps` 是纯函数，同输入同输出，不调模型、不读应用数据。`action` 为 `generate` 时返回 `prompt`、`context_json`、`tools` 和可选的 `section_id`，由后端调模型、跑工具，把生成文本作为下一步输入；`action` 为 `done` 时带 `result_json`；`action` 为 `needs_source` 时按契约返回待补件范围。

`prepare_textbook` 返回的 `section_inputs` 由后端逐节驱动：每节一次 `generate`，再调 `append_analysis` 归一化，后端累积 `analysis_json`。分节之间没有依赖，后端可并行，也可按节落盘后单独重跑。进程内自测见 [execute_workflow](local_runner.py) 的 `analysis_json` 和 `on_section`。

后端执行器发进度事件 `started / model_call / section / result / error`，只作进度通知，唯一权威结果是最终业务结果包。断点存在应用侧，按任务和 `section_id` 保存。教学端只复用与本轮目标、意图和来源定位匹配且有效的分节分析。

## 联调样例

```powershell
python -B -m unittest discover -s teaching/tests -v
python -B -m teaching.run cases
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

本地测试覆盖独立验题、修补后再验收、章节重试、来源版本、路线与活动结构。模型传输测试用本机模拟模型接口，验证请求、故障及重试。T4 的教学提示词在 [teacher-keeper.md](prompts/teacher-keeper.md)。[补充用例](fixtures/teaching-cases.json) 包含 merge、Keeper 复核、考中规则回应、勘误、作废和考后复盘，配合 `examples.json` 里的 `goal_flow`、`feedback_case`、`keeper_case` 联调。

## T4 教学工具

按 `docs` 分支的 `06-agent-tools.md` 启用对应工具。目标形态是十二个工具分四组：资料与原文、学习状态与证据、关系与提示、焦点与待办。`teaching_config(role, operation)` 生成系统提示词与本任务可用的函数声明，声明含 `name, description, parameters`。后端执行器把声明交给模型，用本次教学任务的学习者、焦点和资料范围执行真实工具处理器。工具调用成功后，应用按契约登记本次可引用的版本和位置。工具在所有生成步骤可用，包括教材编排的分节分析和全局编排。

按场景开放，单次任务实际暴露的工具通常在三到六个之间，不把十二个工具一次交给模型。

为教材编排准备公开资料时，从成功的 `read_public_source.data` 取 `ref.id`、`ref.revision`、`ref.locator`、`title`、`url` 和 `accessed_at`，把 `body_md` 存为 `source_catalog` 条目里的 `excerpt_md`。教材工作流据此校验来源的精确版本和位置。

| 场景 | 开放工具 |
| --- | --- |
| Teacher 问答、下一步建议 | `search_study_records`、`read_reference`、`get_learning_state`、`search_learner_statements`、`list_relations`、`get_focus_origin`、`search_public_sources` |
| Teacher 核查 | `read_reference`、`get_learning_state`、`search_learner_statements` |
| Teacher 主动挑选待核查内容 | `list_pending_expressions` |
| Teacher 复核关联 | `list_related_hints`、`read_hint` |
| Teacher 目标开局、备考、教材补充 | `search_public_sources`、`read_public_source`、`list_source_structure` |
| Keeper 找关联 | `search_study_records`、`search_learner_statements`、`list_relations`、`get_learning_state` |
| Keeper 重复误解、跨分支冲突、影响面追溯 | `search_learner_statements`、`list_relations` |
| Keeper 资料整理 | `read_reference`、`list_relations` |
| 整理与合并 | `read_reference`、`list_relations`、`get_learning_state` |
| 考中规则问答和后台验题 | 使用各自的任务快照，禁用全部教学检索工具 |

以下命令输出模型配置和 A10 的本地复跑记录。

```powershell
python -B -m teaching.run teaching-config teacher ask
python -B -m teaching.run tool-replay
python -B -m teaching.run tool-replay keeper_cross_graph
python -B -m teaching.run tool-replay teacher_public_source --alternate
python -B -m teaching.run tool-replay teacher_during_exam
```

`tool-replay` 读取 `examples.json` 的 `tool_cases` 与补充的无关关联样例，输出标为 `mock`。本地校验检查工具场景、版本及定位、候选归属和读取后可引用的范围。实际联调中还要根据原文检查推荐和关联是否有教学用途，并在应用中核对跨图权限、真实搜索与考中限制。

## 后续恢复平台接入

HTTP 鉴权、部署环境变量、`payload_json` 封装、SSE 解析和回执在 [platform_adapter.py](platform_adapter.py)。恢复接入时读 `docs` 分支的 `platform/agentarts-deployment.md`，由平台节点担任执行器角色。继续使用 `teaching.run invoke` 发起平台调用，`fixture --format api` 可打印平台请求体。
