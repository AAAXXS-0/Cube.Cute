# T5 · 本地教学服务接入

自用版由本机运行的教学服务执行教学任务，应用后端通过 HTTP 调用。本页只规定怎么送达：入口、请求响应、事件流、失败重试和验收。业务字段、两个工作流的输入输出和校验以[共用契约](01-contract.md#教学任务调用)为准，此处不重复定义。平台部署暂缓，见本页末节。

## 两种接入形态

| 形态 | 谁执行模型调用 | 适用任务 | 交接内容 |
| --- | --- | --- | --- |
| 工作流型 | 教学服务进程 | `textbook_plan`、`resume_branch` | 业务请求 JSON 进，业务结果包出。 |
| 声明型 | 应用后端自己的模型循环 | 其余 teacher 与 keeper 操作：问答核查、关联、目标与候选、整理修订、考中复核、考后讲题 | 教学端给系统提示词、工具声明和 mock 记录；后端实现工具处理器，并登记本次可引用的版本。 |

声明型的提示词与工具声明由 `teaching_config(role, operation)` 生成，规则见[工具契约](06-agent-tools.md)。两种形态返回同一套业务结构，应用不区分来源。按共同起步的默认栈，应用后端是 Node 服务，只能走 HTTP；进程内调用仅供教学端自测和复跑。

## 工作流型接口

教学服务由 `python -m teaching.run serve` 启动，默认监听 `127.0.0.1:8787`，加 `--mock` 时用固定样例应答。自用版只监听回环、不做鉴权，不对外暴露。

| 方法及路径 | 输入 | 输出 |
| --- | --- | --- |
| GET `/health` | 无 | `{ data: { mode, workflow_version } }`，`mode` 为 `mock` 或 `local_model`。应用启动和任务前自检。 |
| POST `/workflows` | 契约规定的业务请求 JSON | HTTP 200 与业务结果包，按 `outcome` 区分成功、待补材料和失败。 |
| POST `/workflows/events` | `{ request, section_analyses? }`，`request` 是原业务请求 | UTF-8 NDJSON，每行一个 `{ event, data }`。 |

请求体不是 JSON 对象返回 400 `INVALID_JSON`；业务校验不通过返回 422，错误体与应用一致，为 `{ error: { code, message, details } }`。

| 事件 | 应用读到的内容 |
| --- | --- |
| `started` | 调用模式和流程版本 |
| `model_call` | 模型、阶段、耗时，适用时带 `section_id` 和错误码 |
| `section` | 一节的分析产物或校验问题，带目标、意图和来源版本 |
| `result` | 原业务结果，供应用独立核对和发布 |
| `error` | 传输开始后发现的请求校验问题 |

## 事件流与状态的边界

- 事件只作进度通知，唯一权威结果是 `result`。应用收到完整 `result` 后按契约独立核对，再幂等写入；不凭 `section` 或 `model_call` 写库。
- 长教材用 `/workflows/events`：单次请求会超过模型调用超时。应用按任务和 `section_id` 保存 `section.data`。
- 教学服务无状态：不保存学习状态、焦点和原文，进程可随时重启或更换模型。应用重试时带上原冻结请求和已保存的分节产物。
- 事件流是应用与教学服务之间的通道，不直接给浏览器。浏览器侧仍按契约用任务和引用读取结果，流式答复另定。

## 失败与重试

| 层 | 谁负责 | 机制 |
| --- | --- | --- |
| 应用层 | 应用后端 | `POST /jobs/:id/retry`、`Idempotency-Key`、同一次操作最多发布一份结果，见契约。 |
| 教学服务层 | 教学服务 | 重试时传入已保存的 `section_analyses`，只复用与本轮目标、意图和来源定位匹配且有效的分节分析，其余重跑。 |
| 模型层 | 教学服务 | 单次调用按 `TEACHING_MODEL_TIMEOUT_SECONDS`（默认 120 秒）超时，失败进入 `issues` 或 `error` 事件。 |

模型地址、模型名、鉴权、超时和 JSON mode 见代码分支的 `teaching/local.env.example`。CLI 复跑用 `execute --receipt` 保存原请求、结果、调用模式、流程版本和各阶段模型耗时；HTTP 调用由应用记 `job_id` 和结果版本。

## 验收

1. 用真实模型各跑一次 `textbook_plan` 和 `resume_branch` 的 `/workflows`，核对 `request_id`、结构、引用版本和 `outcome`。
2. 用 `/workflows/events` 跑长教材，中途断开后带已保存的 `section_analyses` 重试，确认已完成的分节不重跑，最终 `result` 与不中断时一致。
3. 至少一次模型超时、输出不合法和缺材料，记录应用提示和重试行为。保留教学回执和应用侧 `job_id`。

## 平台接入（暂缓）

AgentArts 平台接入的设计已完成，因平台审核暂缓启用。恢复时只替换传输实现，业务请求和结果结构不变，应用侧不改动。控制台接线、节点配置和发布调用见[控制台配置](../../platform/agentarts-deployment.md)；平台鉴权、`payload_json` 封装、SSE 解析和回执在代码分支的 `teaching/platform_adapter.py`。启用条件是平台审核通过并能部署两个工作流，在此之前自用版不依赖平台。比赛需要演示时，从自用版已验收的功能按比赛要求编排，不等平台。
