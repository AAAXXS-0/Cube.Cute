# 教学实现与本地联调

`textbook_plan` 和 `resume_branch` 由本地教学服务执行，按共用契约接收请求和返回结果。应用后端负责学习图发布、焦点切换、版本保存及重试幂等。任务书、契约及开发进度在 `docs` 分支的 `study-agent-teaching-agentarts/docs/development/`。

教材编排先检查范围，再逐节分析，全局编排后独立解题并对照验收。草案有可修补问题时，修补一次再重新验收。支线续学从应用传入的焦点和原文版本出发，返回讲解、下一步和实际使用的出处。

## 启动与实跑

在 `Cube.Cute` 根目录用 Python 3.9 或以上版本执行。依赖均为标准库。

配置可访问的 Chat Completions 兼容模型。基础地址含 `/v1` 或服务自身的 API 前缀。需要鉴权时设置 `TEACHING_MODEL_API_KEY`。`TEACHING_MODEL_TIMEOUT_SECONDS` 默认每次模型调用 120 秒。模型接口没有 JSON mode 时可设 `TEACHING_MODEL_JSON_MODE=0`，输出仍按业务规则解析。变量见 [local.env.example](local.env.example)。使用 Ollama 时，地址可填 `http://127.0.0.1:11434/v1`。 [Ollama 接口文档](https://docs.ollama.com/api/openai-compatibility)

```powershell
$env:TEACHING_MODEL_BASE_URL = 'http://127.0.0.1:11434/v1'
$env:TEACHING_MODEL = '<已可调用的模型名>'
python -B -m agentarts.run execute resume --receipt resume-local.json
python -B -m agentarts.run execute resume-alt --receipt resume-alt-local.json
python -B -m agentarts.run execute textbook --receipt textbook-local.json
python -B -m agentarts.run execute textbook-missing --receipt textbook-missing-local.json
python -B -m agentarts.run serve
```

`execute --request-file <文件>` 可接实际业务 JSON，传 `-` 则读 UTF-8 标准输入。`--receipt` 保存原请求、结果、调用模式、流程版本和各阶段的模型及耗时。`execute <样例> --mock` 与 `serve --mock` 用固定样例联调。产品验收使用真实模型的回执与应用结果。

如果只有 Codex 内置的 Python，可将命令里的 `python` 换成 `& $teachingPython`。

```powershell
$teachingPython = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
```

## 应用后端接入

服务默认监听 `127.0.0.1:8787`。`GET /health` 返回当前调用模式和流程版本。应用 worker 将原业务 JSON 发给 `POST /workflows`，直接读回含原 `request_id` 的结果。HTTP 200 时根据 `outcome` 处理成功、待补材料和运行失败。

```powershell
$requestJson = python -B -m agentarts.run fixture resume
Invoke-RestMethod -Uri 'http://127.0.0.1:8787/workflows' -Method Post -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($requestJson))
```

长教材可调用 `POST /workflows/events`。请求体为 `{request, section_analyses}`，`request` 是原业务请求，首次可省略 `section_analyses`。响应为 UTF-8 NDJSON，每行一个 `{event, data}` 对象。

| 事件 | 应用 worker 读到的内容 |
| --- | --- |
| `started` | 调用模式和流程版本 |
| `model_call` | 模型、阶段、耗时及适用时的 `section_id` 和错误码 |
| `section` | 一节的分析产物或校验问题，带目标、意图及来源版本 |
| `result` | 原业务结果，供应用独立核对和发布 |
| `error` | 已开始传输后发现的请求校验问题 |

按任务与 `section_id` 保存收到的 `section.data`。超时、断开或结果标记可重试时，用原冻结请求和已保存的分节产物重试。教学服务只复用与本轮目标、意图和来源定位匹配且有效的分析。应用收到完整 `result` 后，核对请求、归属和引用版本，再按任务幂等写入。通过进程内调用接入时，见 [execute_workflow](local_runner.py) 的 `analysis_json` 和 `on_section`。

## 联调样例

```powershell
python -B -m unittest discover -s agentarts/tests -v
python -B -m agentarts.run cases
python -B -m agentarts.run execute textbook-missing --mock
python -B -m agentarts.run execute resume-alt --mock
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

按 `docs` 分支的 `06-agent-tools.md` 启用对应工具。`teaching_config(role, operation)` 生成系统提示词与四个工具中本任务可用的函数声明，声明含 `name, description, parameters`。后端将声明交给模型 provider，并用本次教学任务的学习者、焦点和资料范围执行真实工具处理器。工具调用成功后，应用按契约登记本次可引用的版本和位置。

为教材编排准备公开资料时，从成功的 `read_public_source.data` 取 `ref.id`、`ref.revision`、`ref.locator`、`title`、`url` 和 `accessed_at`，把 `body_md` 存为 `source_catalog` 条目里的 `excerpt_md`。教材工作流据此校验来源的精确版本和位置。

| 场景 | 开放工具 |
| --- | --- |
| Teacher 问答、核查、练习、下一步建议、复核关联、考后复盘 | `search_study_records`、`read_reference` |
| Keeper 找关联 | `search_study_records`、`read_reference` |
| Teacher 目标开局、备考、教材补充 | `search_public_sources`、`read_public_source` |
| 考中规则问答和后台验题 | 使用各自的任务快照 |

以下命令输出模型配置和 A10 的本地复跑记录。

```powershell
python -B -m agentarts.run teaching-config teacher ask
python -B -m agentarts.run tool-replay
python -B -m agentarts.run tool-replay keeper_cross_graph
python -B -m agentarts.run tool-replay teacher_public_source --alternate
python -B -m agentarts.run tool-replay teacher_during_exam
```

`tool-replay` 读取 `examples.json` 的 `tool_cases` 与补充的无关关联样例，输出标为 `mock`。本地校验检查工具场景、版本及定位、候选归属和读取后可引用的范围。实际联调中还要根据原文检查推荐和关联是否有教学用途，并在应用中核对跨图权限、真实搜索与考中限制。

## 后续恢复平台接入

HTTP 鉴权、部署环境变量、`payload_json` 封装、SSE 解析和回执在 [platform_adapter.py](platform_adapter.py)。恢复接入时读 `docs` 分支的 `agentarts/DEPLOYMENT.md`。继续使用 `agentarts.run invoke` 发起平台调用，`fixture --format api` 可打印平台请求体。
