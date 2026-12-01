# T5 · AgentArts 平台接入

平台接入设计已完成，当前因审核单独排期。产品与教学负责人维护平台流程，应用后端负责配置和适配。平台状态单独记在[三人开发进度](07-progress.md)。

## 平台接入范围

AgentArts 只通过适配器执行两项已有教学任务 `textbook_plan` 和 `resume_branch`。接入时复用[教学任务契约](01-contract.md#教学任务调用)、来源校验、提示词和样例。学习图、焦点、原文版本和正式发布由应用管理。

| 材料 | 放置位置 |
| --- | --- |
| 教学逻辑、提示词、四个工具的声明与业务校验 | 复用仓库 `agentarts/workflow.py`、`agentarts/teaching_tools.py`、`agentarts/prompts/` 与联调样例。 |
| 平台 HTTP 鉴权、环境变量、请求封装、响应解包和回执 | `agentarts/platform_adapter.py`，通过现有 `python -m agentarts.run invoke` 入口调用。 |
| 控制台接线与部署 | `docs` 分支的 `agentarts/DEPLOYMENT.md`。 |
| 部署配置模板 | `agentarts` 代码分支的 `agentarts/deployment.env.example`。 |

## 传输与验收

1. 调用已部署的工作流时，将业务请求序列化为开始节点的 `payload_json`，从终态读取 `result_json`。把准确的部署标识、端点、认证要求及响应提取路径交给后端。保持 `request_id` 和原文引用可复查。
2. 恢复接入时用现有样例验两种续学结果、正常教材及缺节结果。随后经应用任务各跑一遍，记录模型和部署标识、结构校验、引用回查及失败重试。比赛需要演示时，从自用版已验收的功能按比赛要求编排演示。
3. 平台流程确有实时查阅需求时，可通过 HTTP 请求节点或 API 插件接应用已有的[教学工具](06-agent-tools.md)。上传内容、学习状态及引用仍走共用契约。

[工作流发布与部署](https://support.huaweicloud.com/lowcode-agentarts/agentarts_05_0053.html) · [API 调用](https://support.huaweicloud.com/lowcode-agentarts/agentarts_05_0055.html) · [工作流输入](https://support.huaweicloud.com/bestpractice-agentarts/agentarts_06_0022.html) · [HTTP 请求节点](https://support.huaweicloud.com/lowcode-agentarts/http_node.html) · [基于 API 创建插件](https://support.huaweicloud.com/lowcode-agentarts/agentarts_05_0126.html)
