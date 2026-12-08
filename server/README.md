# Cube.Cute 应用后端

应用后端使用 PostgreSQL 与 Fastify。可联调「浏览并引用 B → 开支线 S → 返回 A → 回查 S 原文」，也可从上传自编短教材开始，后台生成并发布全书和核心路线。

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

## 初次教材导入

1. 向 `POST /graphs` 提交 `mode: "textbook"`、`title`、`goal`，读取 `data.graph.id`。
2. 向 `POST /graphs/:id/sources` 以 multipart 上传 [网络短教材](../study-agent-backend/docs/development/fixtures/network-mini-textbook.md)。原件放在 `file` 字段，默认用途是 `textbook`。响应提供 `source_ref` 和 `parse_status`。
3. 向 `POST /graphs/:id/plans` 提交 `{ "intent": "full", "source_refs": [...] }`，将上一步的文件版本引用放进 `source_refs`。任务会从后台解析、编排、验收到发布，轮询 `GET /jobs/:id` 可以看到阶段和结果。
4. 成功后用 `GET /workspace?graph_id=...` 读取全书和核心路线。节点原文引用可送到 `GET /refs`，响应含摘录和原件下载路径。Markdown 使用小节和行号，PDF 使用物理页码，若有印刷页标也会保存。

要验收完全丢失一节的情况，删除短教材里的「缓存与 TTL」小节，并在步骤 3 明确传入预期范围。

```json
{
  "kind": "all",
  "section_ids": ["DNS 查询和记录", "缓存与 TTL", "HTTP 请求与响应"]
}
```

将上面的对象作为 `scope`。仅凭收到的原件可以识别空小节和无文字层的 PDF 页，已从文件消失的标题需要预期范围才能查出。编排缺件时任务返回 `needs_source` 及具体小节。重新上传完整原件后，向 `POST /jobs/:id/retry` 提交新的 `source_refs`，后端保留原范围并创建新任务。普通网络重试沿用原请求键和原输入。

文件支持带文字层的 PDF、Word（DOCX）、EPUB、UTF-8 Markdown 和纯文本，单文件上限为 12 MiB。PDF 空页或无法提取文字的页会给出待补件状态；DOCX 和 EPUB 会按正文结构保存小节定位。

同一接口也接受 JSON 资料：`kind: "url"` 会抓取网页并记录访问时间，`kind: "raw_text"` 保存直接粘贴的正文，`kind: "chat_log"` 保存对话记录。`purpose` 可取 `textbook`、`assessment`、`supplement` 或 `records`；multipart 文件默认 `textbook`，JSON 来源默认 `supplement`。`supplement` 和 `records` 会自动排入资料整理任务，生成导入记录、知识点、关系和待人工处理的问题；相同图内相同内容哈希会复用已有来源版本。整理结果可从 `GET /graphs/:id/normalization/issues` 回查。

## 原图补教材与修订

样例装载包含目标图 `g_web_goal`、已采纳的两个节点及旧学习记录。在该图上传网络短教材，向 `POST /graphs/:id/plans` 提交 `intent: "add_textbook"` 和本次 `source_refs`。任务返回 `route_proposal`，`preview` 列出复用、扩展和新增节点及原文依据。

使用 `POST /suggestions/:id/decisions` 提交 `decision: "adopt"` 或 `"dismiss"`。确认前图与路线照常使用。采用后，学习要求和目标 ID 一致的节点沿用原 ID、完成标记和历史记录，新增学习要求使用新节点。刷新后可从原任务的 `result.decision` 查看决定。

修订已发布的路线使用 `intent: "revise"`，同时传现行 `base_route_ref` 和已上传的教材引用，采纳时传该路线的 `base_revision`。从目标图再次补教材时，若已有教材路线，也要给基准版本。其他方案先一步更新了路线或相关节点时，采纳返回 `REVISION_CONFLICT`，可按当前版本重新准备。旧路线和旧节点可通过 `GET /refs` 按原版本读取。

## 从新目标开始

1. 向 `POST /graphs` 提交 `mode: "goal"`、`title` 和 `goal`。要复跑目标式联调，可以用「根据访问日志理解 DNS 查询、TTL 和 HTTP 请求」作为目标。
2. 调用 `POST /graphs/:id/plans`，传入 `{ "intent": "goal", "source_refs": [] }`，轮询任务直到 `goal_prepared`。工作台返回 `candidates`、`milestones` 和正式 `nodes`。候选有推荐理由、先后关系及可点开的出处。
3. 用 `POST /suggestions/:id/decisions` 采纳或忽略候选。采纳才会创建学习节点，可以先采纳后续候选。进入节点后保存笔记，或通过 `PATCH /milestones/:id` 带 `base_revision` 更新阶段目标和已保存产出引用。
4. 调用 `POST /graphs/:id/merges` 并提供精确版本的 `record_refs`，从 `target_node_id` 和 `new_title` 选择一种去向。任务完成后可用 `summary_ref` 回查摘录式汇总，或用 `node_ref` 浏览整理节点。当前焦点由用户另行切换。
5. 在同一图上传短教材并提交 `add_textbook`。预览中会显示可复用的旧节点和新增学习要求，确认后补入正式教材路线。
6. 在新路线发出与旧记录相关的问题。普通问答会从当前图查找相关的已保存学习记录，冻结命中的版本，再把值得引用的记录交给 Teacher。使用 `GET /exports/markdown?graph_id=...` 可下载 `application/zip` 的 Obsidian vault；附 `node_id` 时只导出那个节点。

导出压缩包内含 `MOC.md`、节点、知识点、记录、路线和附件目录。文件名和 wikilink 由稳定 ID 动态生成，关系写入 YAML front matter；未采纳候选只在 MOC 中保留未解析链接，不生成候选 `.md`，草稿、内部记录和未解锁试题不会导出。公开来源没有原件时，会导出带 URL、访问时间和已登记小节摘录的 Markdown 附件。

本地目标联调使用仓库中的网络学习样例或用户上传的原件。缺少可匹配的资料时，任务会返回 `needs_source`，可上传后带新版本重试。也可配置 `GOAL_PROVIDER_URL` 和可选的 `GOAL_PROVIDER_AUTH_VALUE` 接专用 Teacher 服务。该服务接收 `request_id`、`goal` 和可引用的 `materials` 摘录，返回 `milestone, candidates, source_catalog`。新公开出处应由该服务核验并提供 HTTPS 地址、查阅时间、小节和原文摘录。后端核对候选使用的来源及版本在输入或返回的来源目录内，再以应用 ID 入库。

普通问答和指定表达核查可通过 `TEACHER_PROVIDER_URL` 和可选的 `TEACHER_PROVIDER_AUTH_VALUE` 配置 HTTPS 服务。它接收提问、焦点和可引用的精确版本内容，返回 `reply_md` 和 `used_refs`。答复仍写回提问时的节点。默认 mock 的相关问答会带一条旧记录和出处，无关问答只保留本次问题和显式引用。

## 理解反馈与掌握证据

- 写作时用 `save_draft`。写完一段后用 `finish_expression`，轮询返回的任务。同一保存版本只自动核查一次。可通过 `POST /teacher/messages` 发起显式重查，设 `intent: "check"` 并在 `refs` 指定保存的表达版本。
- 任务的 `feedback_refs` 指向含类别、程度、原句、建议和出处的反馈记录。再次提交同一条表达的修订时，可以核对并关闭旧提示。节点记录接口返回独立的 `feedback_resolutions`，旧反馈和原稿仍可按版本回查。
- 用 `kind: "exercise"` 提交一次新练习，`refs` 包含题目所在节点的版本和 `locator.activity_id`。节点可与当前焦点不同。可附 `independence` 说明获得的帮助，后端结合明示的参考资料和反馈引用确认支持程度。经核查后任务会给出 `evidence_ids`，在目标节点和作答节点的记录接口均可回查。完成标记和修正记录分别保存。

有核查任务时，Teacher 服务还可返回 `feedback`、`evidence` 和 `resolved_feedback_refs`。后端只接受本次冻结的原文、待复核提示与练习目标。练习判定的本地 mock 使用仓库的 TTL 样例，就其中的合成作答演示反馈、修订与独立证据。

## Keeper 关联提示

普通提问匹配到其他学习图的已保存记录时，响应会额外提供 `related_job_id`。Teacher 与 Keeper 分别取任务，正文可以先返回。前端通过 `GET /nodes/:id/related` 读取提示，可用返回的 `updated_at` 作为下一次 `after`。提示归到提问时的节点，包含关系类型、理由和可回查的旧记录版本。相同提示会合并显示，正文已引用的同一版本也会去重。

用户可以通过 `POST /suggestions/:id/decisions` 关闭提示。需要让 Teacher 核查时，向 `POST /teacher/messages` 提交 `intent: "check"` 和 `related_suggestion_id`。Teacher 可返回 `related_retraction`，其中含 `suggestion_id` 和 `correction_md`。被撤回的提示保留原因和原始引用，复核答复仍归当时的提问节点。

`KEEPER_PROVIDER_URL` 与可选的 `KEEPER_PROVIDER_AUTH_VALUE` 可配置 HTTPS 关联服务。它返回 `related` 数组，每条含 `target_node_ref`、`source_ref`、`relation_kind` 和 `reason_md`。应用只接受原问题的节点版本及任务捕获的可读记录。默认 mock 使用半开区间和 TTL 的联调样例。

## 限时学习

在已有全书路线的图调用 `POST /graphs/:id/plans`，提供 `intent: "limited"`、`days_available` 和 `source_refs`。已有教材只需传空的 `source_refs`。如有样题或考查范围，可填写 `assessment_md`，或以 `purpose: "assessment"` 上传后传入文件版本。

后端按已发布节点的标题和术语匹配考查资料，并补齐必要前置。没有匹配到具体章节时，结果标明教材基础。少于 7 天返回带原文和节点入口的 `study_checklist`，至少 7 天发布独立的限时路线。路线沿用同一节点 ID，完成与取消会反映在引用该节点的各条路线里。

## 计时自测

样例装载包含 `node_e` 的 DNS 与缓存短测，默认 600 秒。使用 `GET /exams/node_e/preview` 获取规则、范围和 `preview_revision`。用 `POST /exams/node_e/start` 提交 `confirmed: true`、预览版本和当前焦点版本，开考后才通过场次接口收到题面。

| 操作 | 接口和结果 |
| --- | --- |
| 刷新或在第二个标签页进入 | `GET /attempts/:id` 返回同一场次、服务端时间、截止时间和已保存作答。 |
| 保存解答 | `PUT /attempts/:id/answers/:item_id` 带 `body_md` 和 `base_revision`。首次作答用 `null`。版本冲突时回读当前作答。 |
| 阅读或提问 | 开考后焦点锁定，只开放本场许可的整份资料版本。问答接口直接返回 `mode: "exam_rules"` 和规则提示。 |
| 报告题面问题 | `POST /attempts/:id/reports` 带 `item_id`、`concern_md`，留存报告和当时题面版本。 |
| 交卷 | `POST /attempts/:id/submit` 带 `confirmed: true`，或由后台时钟到点结束。场次保留最终作答和题面，考后可在场次详情查看参考解析。 |

场次结束时焦点仍在自测节点，锁已解除。后台时钟无需网页在线，服务重启后也能从数据库补齐过期场次。开考时每道题都会进入后台核查队列；用户报告题面问题会提高该题优先级并重新核查，核查结果可保留、勘误或作废当前题面版本。交卷后可用 `POST /attempts/:id/reviews` 发起复盘对话。目标学习图还可用 `POST /graphs/:id/exams` 按节点或目标异步生成新自测。

## 教学工作流

`WORKFLOW_MODE=mock` 是默认联调模式。普通问答和核查返回明确标记的联调答复。支线续学使用同一份响应校验，对共享样例中两份支线成果返回不同解释和对应版本引用。

教学负责人提供已发布的 `resume_branch` 部署后，可设置 `WORKFLOW_MODE=agentarts`、`AGENTARTS_RESUME_URL` 和 `AGENTARTS_RESUME_AUTH_VALUE`。默认认证头为 `Authorization`，认证值填部署要求的完整值。请求以 `inputs.payload_json` 传入快照，默认从 JSON 响应的 `result_json` 读取结果。若部署返回嵌套字段，可设置点分隔的 `AGENTARTS_RESUME_RESULT_PATH`。后端以同一个请求 ID 校验结果和出处。 [AgentArts 调用说明](https://support.huaweicloud.com/bestpractice-agentarts/agentarts_06_0022.html)

教材编排可用 `TEXTBOOK_WORKFLOW_MODE` 单独切换。使用 `agentarts` 时设置 `AGENTARTS_TEXTBOOK_URL`、`AGENTARTS_TEXTBOOK_AUTH_VALUE` 与所需的 `AGENTARTS_TEXTBOOK_RESULT_PATH`。本地 mock 对仓库网络短教材使用已知编排样例，对其他原件只生成基于原文的联调节点。两段真实调用仍需已发布部署的调用参数和实际运行记录。

教学执行器默认使用 `TEACHING_EXECUTOR_MODE=mock`，由应用内 mock 完成声明式操作。设置为 `declarations` 后，worker 会在启动时检查 `TEACHING_SERVICE_URL` 的 `/health`，并通过 `/config`、`/steps`、`/validate` 执行教学声明；需要模型生成时必须同时设置 `TEACHING_MODEL_BASE_URL` 和 `TEACHING_MODEL`。模型客户端使用 OpenAI 兼容的 `/chat/completions`，可用 `TEACHING_MODEL_API_KEY`、`TEACHING_MODEL_TIMEOUT_SECONDS` 和 `TEACHING_MODEL_JSON_MODE` 配置认证、超时和 JSON 模式。执行事件、模型调用、工具调用和最终结果会写入任务事件与执行回执，失败任务仍可基于同一输入快照重试。

声明式模式覆盖教材分节分析、支线续学、问答/核查、资料整理、工作区扫描、里程碑推进、限时规划、自测生成与核查、复盘、图示和 Keeper 记忆操作。应用工具只读取本次任务冻结的引用范围；模型输出仍需通过教学服务校验和应用侧引用校验后才能入库。

## 复跑检查

将 `TEST_DATABASE_URL` 指向允许创建临时 schema 的 PostgreSQL 测试库。

在 `server` 目录运行后端演示验收。

```powershell
npm.cmd run --silent verify:demo
```

每次运行自动迁移和初始化一个新的临时 schema，结束后移除。脚本通过 HTTP 复跑教材缺节、补件后发布全书和核心路线、原文及附件回查，以及两份支线成果分别续学。每次支线返回都会重复发送一次同一请求，核验事件复用、原断点和成果版本。

默认使用 mock。配置好上节的两套部署后，运行 `npm.cmd run --silent verify:demo -- --agentarts`，同一份样例会实际调用 `textbook_plan` 和 `resume_branch`。命令将验收结果以 JSON 输出到标准输出，其中包含任务和工作流请求 ID、从提交到任务结束的观测耗时、单次工作流调用耗时和相关引用。验收失败时退出码为 `1`。

常规回归命令如下。

```powershell
npm.cmd run typecheck
npm.cmd run test:unit
npm.cmd run test:b1
npm.cmd run test:b2
npm.cmd run test:goal
npm.cmd run test:feedback
npm.cmd run test:exams
```

测试覆盖 A/B/S 焦点和出处、重复请求、焦点及记录版本冲突、重启后执行已排队任务、两种支线成果、无效工作流输出重试和 worker 中断后接管。`test:unit` 不需要数据库，覆盖掌握度、扫描门控、语义检索、资料抽取、操作 mock 和工作流执行器。数据库测试各自创建临时 schema，并在退出时移除。

B2 通过真实 HTTP 和 PostgreSQL 检查原件回查、缺节补件、非法工作流结果、PDF 页码和无文字层状态。回归还覆盖采纳前后的版本与记录、修订并发冲突，以及有无考查资料时分别生成 3 天清单和 7 天路线。

目标入口回归从空图开始，涵盖后台准备、候选采纳与忽略、版本化里程碑、手动整理和原图补教材。回归同时检查相关与无关问答、迟到答复使用旧记录版本，以及整图和单节点的 Obsidian ZIP 导出。

反馈回归覆盖 A6、A7 的原文版本、主动重查、修正、独立和有提示练习，以及旧数据库自动核查任务的迁移。A9 回归覆盖后台关联、焦点切换后的归属、重复提示与撤回。
