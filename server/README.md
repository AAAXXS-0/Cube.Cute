# Cube.Cute 应用后端

B1 提供 PostgreSQL 持久化与 Fastify API。可用自编短教材联调「在 A 学习 → 浏览并引用 B → 开支线 S → 返回 A → 回查 S 原文」。

## 本地启动

准备 Node.js 24 和 PostgreSQL。创建开发数据库 `cube_cute`，将下面命令从仓库根目录运行。在 `server/.env` 设置数据库连接后再运行迁移。

```powershell
Set-Location server
npm.cmd ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm.cmd run db:migrate
npm.cmd run db:seed
npm.cmd run dev
```

API 默认监听 `http://127.0.0.1:3000/api/v1`。本轮使用服务端配置的 `DEV_LEARNER_ID` 作为联调身份，默认是 `demo`。前端开发时可将同源 `/api/v1` 请求代理到 `http://127.0.0.1:3000`。重复装载样例会保留当前焦点和已有记录。需要从 A 重新走流程时，可在 `.env` 设置一个新的 `DEV_LEARNER_ID` 并重新装载和启动。

## 验收步骤

使用[共享样例的 `textbook_flow.api`](../study-agent-backend/docs/development/examples.json) 中的请求。将后续请求里的问题、支线、记录和任务 ID 替换为前一步的实际响应。 每次新写操作使用新的 `Idempotency-Key`，网络重试复用原键。

| 动作 | 预期 |
| --- | --- |
| 请求 `GET /workspace?graph_id=g_network&node_id=node_b` | `data.focus.node_id` 仍为 `node_a`，`data.node.id` 为 `node_b`。 |
| 发问，开支线并保存成果 | 问题记在 A，S 有自己的焦点和记录版本。 |
| 请求 `POST /branches/:id/return` | 返回 202、恢复后的焦点、返回事件和续学任务 ID。重复提交同一操作返回相同结果。 |
| 轮询 `GET /jobs/:id` | 完成后 `result` 提供答复记录和这次采用的出处。任务失败后可通过 `POST /jobs/:id/retry` 重新执行同一输入快照。 |
| 请求 `GET /refs?kind=record&id=<实际记录ID>&revision=<版本>` | 返回指定版本的原文。 |

上表路径相对于 `/api/v1`。焦点写入带 `expected_focus_revision`，记录更新另带 `base_revision`。收到 `FOCUS_CHANGED` 或 `REVISION_CONFLICT` 时，重新读取工作台或记录列表后再让用户提交。

## 教学工作流

`WORKFLOW_MODE=mock` 是默认联调模式。普通问答和核查返回明确标记的联调答复。支线续学使用同一份响应校验，对共享样例中两份支线成果返回不同解释和对应版本引用。

教学负责人提供已发布的 `resume_branch` 部署后，可设置 `WORKFLOW_MODE=agentarts`、`AGENTARTS_RESUME_URL` 和 `AGENTARTS_RESUME_AUTH_VALUE`。默认认证头为 `Authorization`，认证值填部署要求的完整值。请求以 `inputs.payload_json` 传入快照，默认从 JSON 响应的 `result_json` 读取结果。若部署返回嵌套字段，可设置点分隔的 `AGENTARTS_RESUME_RESULT_PATH`。后端以同一个请求 ID 校验结果和出处。 [AgentArts 调用说明](https://support.huaweicloud.com/bestpractice-agentarts/agentarts_06_0022.html)

本轮已验证 PostgreSQL 和 mock 续学。真实 AgentArts 接入仍需已发布部署的调用参数和一次实际运行记录。教材上传及编排落库在 B2 开发。

## 复跑检查

将 `TEST_DATABASE_URL` 指向允许创建临时 schema 的 PostgreSQL 测试库。

```powershell
npm.cmd run typecheck
npm.cmd run test:b1
```

测试覆盖 A/B/S 焦点和出处、重复请求、焦点及记录版本冲突、重启后执行已排队任务、两种支线成果、无效工作流输出重试和 worker 中断后接管。临时 schema 在测试退出时移除。
