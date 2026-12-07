# T5 · 教学执行器与工具接入

自用版由应用后端执行模型调用和工具调用。教学端不运行模型、不持有学习状态，只提供系统提示词、工具声明、步骤函数和校验规则。本页规定双方怎么交接：声明怎么取、步骤怎么驱动、工具怎么执行、失败怎么重试、怎么验收。业务字段和两个工作流的输入输出以[共用契约](01-contract.md#教学任务调用)为准，此处不重复定义。平台部署暂缓，见本页末节。

## 分工

| 教学端 `teaching` | 应用后端 `server` |
| --- | --- |
| 系统提示词与工具声明 | 模型客户端与调用循环 |
| 步骤函数：给定输入，算出下一步要做什么 | 按步骤驱动、并行与断点 |
| 输出校验规则与联调样例 | 工具处理器、版本读取与引用登记 |
| 进程内离线 runner，仅自测与复跑 | 任务、幂等、事务与发布 |

边界一句话：教学端交「要问什么、按什么顺序问、怎样算合格」，应用后端交「怎么调模型、怎么查数据、怎么存状态」。教学端不碰数据库，后端不写教学判断。

## 教学端接口

教学端由 `python -m teaching.run serve` 启动，默认监听 `127.0.0.1:8787`。自用版只监听回环、不做鉴权，不对外暴露。进程无状态，可随时重启或更换模型。

| 方法及路径 | 输入 | 输出 |
| --- | --- | --- |
| GET `/health` | 无 | `{ data: { mode, teaching_version } }`。`mode` 为 `mock` 或 `declarations`。应用启动和任务前自检。 |
| POST `/config` | `{ role, operation }` | `{ data: { system_prompt, tools } }`。`tools` 是本次可用的函数声明，每项含 `name, description, parameters`。 |
| POST `/steps` | `{ step, payload_json, ...inputs }` | `{ data: { action, ... } }`，见下表。 |
| POST `/validate` | `{ kind, request, output }` | `{ data: { outcome, issues } }`。按教学端规则校验结构、来源与引用。 |

教学服务自己的状态码与应用 `/api/v1` 的约定分开：

| 情况 | 状态码与响应 |
| --- | --- |
| 请求体不是 JSON 对象 | 400 `INVALID_JSON` |
| 契约字段错：未知步骤、未知工作流、`schema_version` 不对、`payload_json` 解析失败、缺必填字段 | 422，错误体 `{ error: { code, message, details: { path } } }` |
| 内容或结果层面的问题：缺材料、输出不合法、引用越界 | 200，写进业务结果包的 `outcome` 与 `issues` |

`/steps` 不因为「模型输出不合格」返回 422。输出是否合格由 `/validate` 判断，走业务失败包。

`/steps` 是纯函数：同样的输入返回同样的输出，不调模型、不读应用数据。`action` 取值：

| `action` | 含义 | 后端接着做什么 |
| --- | --- | --- |
| `generate` | 需要一次模型生成 | 用返回的 `prompt`、`context_json` 和 `tools` 调模型，按需执行工具，把生成文本放进 `next_input` 指定的字段，再调 `next_step`。 |
| `continue` | 给出中间产物，任务还没结束 | 不调模型，按返回的中间产物接着驱动下一步。 |
| `done` | 已得到业务结果 | 读 `result_json`，走 `/validate` 和应用侧核对后发布。 |
| `needs_source` | 缺关键材料 | 结束任务，按契约返回待补件范围。 |

`generate` 必带 `next_step` 和 `next_input`：`next_step` 是这次生成之后要调的步骤名，`next_input` 是把生成文本放进下一步请求的哪个字段。**后端不写教学内部的步骤序列**，只按这两个字段走；顺序由教学端决定，这是分工表里「按什么顺序问」的落地方式。`generate` 可带 `section_id` 标记分节产物，可带 `repair_round` 标记修补轮次。

`continue` 有两种返回形状：

- `prepare_textbook` 返回 `{ action: "continue", section_inputs }`。后端按 `section_inputs` 逐节驱动：每节调一次 `analyze_section`（回 `generate`），再调 `append_analysis`。
- `append_analysis` 返回 `{ action: "continue", section_id, analysis_json, row }`。`analysis_json` 是累计到当前的全部归一化结果，`row` 是本节那一条。后端自己累积 `analysis_json`，按 `section_id` 落盘。

分节之间没有依赖，后端可以并行，也可以按节落盘后单独重跑。`resume_branch` 一次生成即收尾，不出现 `continue`。

`serve --mock` 让 `/steps` 对工作流第一步（`prepare_textbook`、`prepare_resume`，`resume_branch` 是后者的别名）直接回放共用样例的结果，动作是 `done`；请求与样例不匹配时退回真实步骤函数。**mock 模式跳过 `continue` 和整条分节链路**，后端在 mock 下测不到分节驱动、按节落盘和断点重试，这三项只能在 `declarations` 模式验证。

后端与教学端不在同一语言栈，按共同起步的默认栈走 HTTP。教学端的 `local_runner.py` 是同一套步骤函数的进程内客户端，只用于教学端自测和复跑，不是产品路径，也不由应用调用。

## 工具怎么执行

- 工具由应用后端实现，数据就在后端。教学端只声明名称、参数和可用场景，规则见[工具契约](06-agent-tools.md)。
- 后端把学习者、触发时的焦点、操作类型和本次可用的资料范围带进工具处理器。成功读取的 `ref` 登记为本次可引用的版本。
- 工具在所有 `generate` 步骤都可用，包括教材编排的分节分析和全局编排。教学端不再需要「调用前把资料塞进输入快照」。
- 计时自测期间按契约禁用教学检索，需要时返回 `EXAM_LOCKED`。
- 工具失败返回 `{ error: { code, message, details } }`，由模型决定换来源、说明依据不足或请求补件。

## 事件与状态

- 后端执行器为每次任务发进度事件，沿用 `started / model_call / section / result / error`。事件只作进度通知，唯一权威结果是最终业务结果包。
- 断点存在应用侧：按任务和 `section_id` 保存分节产物。教学端重启或换模型不影响已保存的产物。
- 事件是后端内部通道，不直接给浏览器。浏览器侧仍按契约用任务和引用读取结果，流式答复由前后端另定。

## 失败与重试

| 层 | 谁负责 | 机制 |
| --- | --- | --- |
| 应用层 | 应用后端 | `POST /jobs/:id/retry`、`Idempotency-Key`、同一次操作最多发布一份结果，见契约。 |
| 执行器层 | 应用后端 | 重试时带上已保存的分节产物；教学端步骤按目标、意图和来源定位判断能否复用，其余重跑。 |
| 模型层 | 应用后端 | 单次调用按 `TEACHING_MODEL_TIMEOUT_SECONDS`（默认 120 秒）超时，工具调用与生成分别计时。失败进入 `issues` 或 `error` 事件。 |

模型地址、模型名、鉴权、超时和 JSON mode 由后端运行配置读入，变量名沿用代码分支 `teaching/local.env.example` 的 `TEACHING_MODEL_*`。教学端离线自测另读自己的配置。回执含原请求、结果、模型与各阶段耗时，由应用按任务保存。

## 验收

1. 用真实模型各跑一次 `textbook_plan` 和 `resume_branch`，核对 `request_id`、结构、引用版本和 `outcome`，并确认模型调用与工具调用都发生在后端进程。
2. 用 `declarations` 模式跑长教材，中途断开后带已保存的分节产物重试，确认已完成的分节不重跑，最终结果与不中断时一致。mock 模式跳过 `continue` 和分节链路，不能用它交差。
3. 在教材编排的分节分析里让 teacher 主动用工具查一次公开资料，确认来源按版本登记进 `source_catalog`，不再依赖调用前预置快照。
4. 至少一次模型超时、工具失败、输出不合法和缺材料，记录应用提示和重试行为。保留执行回执和应用侧 `job_id`。
5. 教学端离线自测与后端执行跑同一份样例，两边结果结构一致。

## 平台接入（暂缓）

AgentArts 平台接入的设计已完成，因平台审核暂缓启用。恢复时由平台节点承担执行器角色：教学端的提示词贴成大模型节点，步骤函数贴成代码节点，工具按平台支持的方式接入。教学端资产、业务请求和结果结构都不变。控制台接线、节点配置和发布调用见[控制台配置](../../platform/agentarts-deployment.md)；平台鉴权、`payload_json` 封装、SSE 解析和回执在代码分支的 `teaching/platform_adapter.py`。启用条件是平台审核通过并能部署两个工作流，在此之前自用版不依赖平台。比赛需要演示时，从自用版已验收的功能按比赛要求编排，不等平台。
