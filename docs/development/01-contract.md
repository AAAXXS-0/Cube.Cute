# 共用开发契约

契约版本 **1.0**。此页约定应用、网页、工作流怎样交接。首批基准数据在 [examples.json](examples.json)。正式接口以此页为准，样例用于联调和验收。

## 对象和引用

应用 ID 为不透明字符串。长期引用一律带整数 `revision`，从 1 开始。同一对象正文变更后产生新版本，历史版本冻结不可变。时间用 UTC ISO 8601，展示时按用户当地时间换算。**应用数据库内部与模型交互一律使用带版本的 `Ref`**，不将无版本 `[[wikilink]]` 作为出处或模型白名单；导出 Obsidian vault（`.zip`）时由后端按稳定 `id` 动态渲染为 `[[当前标题]]` 与 YAML front matter，未采纳的灰色候选不生成 `.md` 文件以在 Obsidian 图谱中自然呈现为未解析节点。写法见[资料整理与知识点入库](../design/record-normalization-draft.md)。

| 对象 | 主要字段 | 行为 |
| --- | --- | --- |
| 学习图 | `id, mode, title, goal, origin_ref?, status` | `mode` 为 `textbook` 或 `goal`，表示从什么入口开始。`status` 为 `preparing/sparse/ready`，分别表示首条路线准备中、可探索、已有正式路线。从目标开始的原图可以进入 ready，并保留探索内容。 |
| 学习节点 | `id, graph_id, revision, kind, title, objectives, knowledge_points, reading, activities, source_refs` | `kind` 为 `mainline/branch/predicted/exam/summary`。前三个是学习节点来源，后两个是整理和自测用途。灰色候选是尚未采纳的建议，采纳后产生正式学习节点。可在正式路线中加入等价的旧节点。一个节点围绕一段有问题或目标的学习，可以涉及多个知识点。 |
| 学习目标 | `id, text` | 一条可以观察的学习要求，例如「能用 TTL 判断缓存条目是否已过期」。目标请求与证据可通过节点版本和目标 ID 精确对齐。掌握证据挂在目标上。 |
| 知识点 | `id, title, source_refs` | 节点内的内容单元，一个节点可以有多个。ID 稳定，跨节点、跨图可引用。跨课程关联挂在知识点上，关联的是内容而不是某次学习过程。资料整理产出的知识点与教材主线里的知识点按语义对齐，不按标题字符串。 |
| 阅读安排 | `intro_md, steps, source_refs, visual_aids?` | 主线和预备候选带实际学习材料入口（进入主线节点直接展示备课静态 `intro_md`，不额外调模型）。步骤可短到一两段。`visual_aids` 可选，承载 Mermaid / SVG 或受限沙箱交互 HTML 演示。临时支线按原问题先起步，内容可随问答补充。 |
| 路线与关系 | `id, revision, graph_id, kind, title, node_ids, counted_node_ids, edges` | `kind` 为 `full/core/limited`。顺序由 `node_ids` 表达。关系由边单独表达，`kind` 为 `prerequisite/related`，前者必有方向和理由且无环。章节可自由起步，路线推荐顺序只负责导航。`core` 路线相对稳定；备考、按周跟课或限时初学另排 `limited`，完整编排与原核心路线继续保留。 |
| 跨图关系 | `id, relation_kind, from_node_ref, from_knowledge_point_id?, to_node_ref, to_knowledge_point_id?, reason_md, source_refs, status` | `relation_kind` 为 `prerequisite/shared_concept/analogy/related`。`shared_concept` 指两门课在各自语境里使用同一基础概念，需保留语境和来源。`status` 为 `suggested/retracted/dismissed`。关系挂在知识点上；只连节点时两个知识点字段留空。 |
| 学习记录 | `id, graph_id, node_id?, revision, kind, visibility, body_md, refs, created_at` | 类型至少有 `note/question/answer/explanation/exercise/feedback/branch_summary/merge_summary/exam_review/imported/visual_aid`。`visibility` 默认 `public`；`branch_summary` 设为 `internal`（用户工作台默认隐藏、不导出为用户笔记，专供 teacher 后续续学）。`imported` 挂在图级、`node_id` 为空。其余类型归提交当时的焦点，`node_id` 必填。修改后的正文、反馈和跨节点引用可分别回查。 |
| 节点完成 | `node_id, marked_at` | 每位学习者每个节点一份可取消的标记。相同节点在各路线共用此标记。 |
| 掌握证据 | `id, target_node_ref, objective_id, record_ref, independence, demonstrated, assessment_md` | `independence` 为 `unaided/with_reference/with_hint`。`demonstrated` 取 `recall/execute/explain/transfer`。可以引用其他节点的独立表现。已有提示后的修订记录在反馈状态，`with_hint` 不增加掌握分。 |
| 候选 | `id, graph_id, parent_candidate_id?, anchor_node_id?, based_on_refs, preparation, reason_md, source_refs, recommended, status` | `status` 为 `proposed/adopted/dismissed`。准备内容含标题、目标、引入、阅读步骤、知识点、活动；知识点带稳定 ID，采纳后沿用到正式节点。被采纳时可返回对应正式 `node_id`。未采纳候选在 Obsidian 导出时不生成 `.md` 文件。 |
| 里程碑 | `id, graph_id, revision, outcome, status, evidence_refs` | `status` 为 `active/achieved`。阶段产出可链接当时的实际作品和记录。Teacher 凭作品建议已达成，用户确认后可由 `teacher/milestone_next` 立下一项并备下一批候选。 |
| 黑板画布 | `node_id, cards_revision, strokes_revision, cards[], connectors[], strokes[], floating_scratchpad?, last_distilled_at?, last_distilled_revisions?` | 一节点一黑板。`cards[]` 含 `id, card_no (#1/#2...), kind (text/markdown/excerpt/image/scratchpad/visual_aid), record_ref?, source_ref?, x, y, width, height, z_index, content_md?, asset_ref?, revision`；`connectors[]` 含 `id, from_card_id, to_card_id, label?`；`strokes[]` 为矢量自由笔迹，独立维护 `strokes_revision` 供 Harness 零成本判断画笔/图案层是否变化。`floating_scratchpad` 为浮动演算纸，可收起、清空或钉为 `scratchpad` 卡片。见[黑板工作台设计稿](../design/workbench-blackboard-draft.md)。 |
| 同步状态 | `focus, preferences, ready_routes, recent_jobs` | 只有一个当前焦点。浏览位置由网页独立维护。`preferences` 含 `proactive_level`（`quiet/balanced/active`，默认 `balanced`）、`board_hint_mode`（`sticky/sidebar`，默认 `sticky` 便利贴）、`auto_distill_board`（布尔，默认 `true`）、`board_idle_distill_seconds`（默认 `300`）、`visual_preference`（`none/diagrams/interactive`，默认 `none`）和可选 `visual_style`。多个标签页从 API 读最新的焦点、版本和自测锁。 |

路线成员资格由发布的路线记录决定。一个过去从候选采纳的节点可以同时是教材路线成员。应用用成员资格、当前学习方式和支线关系共同决定主线或探索的推荐规则。

### 引用对象

`Ref = { kind, id, revision, locator? }`。支持 `source/node/route/record/exam_item/board`。读取接口按版本命中原件或其冻结快照。已上传教材可同时展示带页定位的原文件和当时选用的摘录。网页来源保存 URL、取用时间、标题、相关摘录及可得的章节。`board` 引用可用 `locator.card_id` 或 `locator.region` 定位黑板快照中的卡片或圈选区域。精确版本缺失时返回明确原因。

- PDF 页定位用 `locator.page`，从文件物理第一页算 1，另可附 `label` 或 `section` 供人阅读。Markdown、文本和网页用 `section`，提取时有行号可加 `line_start,line_end`。
- 记录定位可用 `locator.quote` 和可选 `start,end`。若暂不做范围高亮，仍须打开该版正文并显示对应引文。模型产出的引用只能指向应用随本次请求提供或经本次工具读取登记的版本和范围。
- 节点引用可用 `locator.activity_id` 指向该节点版本的过关活动。
- 比赛演示样例用自编短教材和示例记录。正式计划对教材原节、教材口径、补充来源、勘误分别保留可核查的来源或说明。

每一条过关活动含 `id, kind, objective_ids, prompt_md, source_refs`，准备结果另含 `solution_md`，供预备检查和需要时讲解。活动作答作为 `exercise` 记录，`refs` 给活动所在节点版及具体题目标识。

## 焦点、记录与学习状态

- 焦点形如 `{ graph_id, node_id, revision, checkpoint, lock }`。版本号随切换或锁状态变化而增。断点保存可用的段落、当前问题或上次学习位置。`lock` 为空或 `{ kind: "exam", attempt_id }`。首次尚未学习时焦点可空，初次正式进入以空版本比较写入。
- 每个学习节点可为该用户保留最近断点。普通断点保存校验同一焦点版本，焦点版本只标识切换和锁定。版本有效时，恢复原处仍优先用该次支线记录的出发断点。打开另一节点的浏览位置单独由前端管理。
- 浏览另一个节点只取资料。发问、提交草稿、过关题等动作带预期焦点版本，另带明确的资料引用。浏览 B 时仍可把问题记在 A 并引用 B。开始在 B 学习要用显式 `focus/start` 动作。
- 开支线时写入来源节点、可选 `parent_branch_id`（支持多层嵌套子支线）、出发断点、原问题或原因的引用，并切焦到新支线。返回默认回到直接父节点（也可带 `to_mainline: true` 一键直回原主线），应用先恢复目标焦点及断点，再排续学任务。续学只使用从本次支线选取的内容和原问题，同时产出 `visibility: "internal"` 的结构化 `branch_summary` 记录（`resolved_points, open_questions, verified_refs`）持久化供后续复用，引用可回查。当支线深度 ≥ 2 层或连续推进 ≥ 3 个节点时，作为检查信号由 teacher 温和提醒是否返回或另开学习树。任务失败时，用户可在已恢复的焦点重试同一上下文。
- 手动合并由用户选记录及其版本，可追加到现有目标节点或创建阶段整理节点。整理的原始输入各自保留，汇总结果有独立记录及出处。手动合并保留当前焦点，用户可随后显式切换。支线返回的自动 merge 接续当前教学并保存内部 `branch_summary`。两种 merge 都保留来源、完成标记及证据关系。
- 每个学习表达区分最新草稿与用于学习判断的已保存版本。笔记持续保存，用户写完整可做 `finish_expression` 立即触发核查；普通 `save` 也可进入待核查候选，但必经下文「三级省 Token 门控」。允许用户写口语或模糊直觉（如「懂我意思？」），teacher 先列 2–3 种顺着思路拆出的精确理解候选供确认，再做正式正误评估。Teacher 反馈按 `target_record_ref` 指向被核查的正文版本。修订后的新版本再次核查时，通过 `resolves_feedback_refs[]` 按**单条反馈**独立标记已修正（`resolved: true`）并收起，未改对的问题继续保留。每条反馈含 `category, severity, anchor_quote?, hint_md, refs`。类别至少有 `supplement/misunderstanding/error/insufficient_basis`，严重程度用 `low/medium/high`，同一表达可有多类问题。`insufficient_basis` 表示条件不足、题面歧义或证据不足以判断，teacher 不得在这种情况下硬判成前三类；`hint_md` 要写清还缺什么条件或哪一步无法判断。
- 已发布的全面路线、核心路线、限时路线分别计算推进度 `completed_count / counted_count` 与路线掌握度，各自统计。目标准备区呈现里程碑与阶段产出。同一活动的证据可支持明确的目标，证据可回查原版。
- 唯一强制复习条件是用户跳过某个真实必要且未完成的前置后，在后继节点至少两次表现出由该前置缺失导致的同一类困难。Teacher 给出对应证据和前置方向，应用核对边、完成状态、两次记录及焦点可切条件后记录原因并执行回到前置。保留后继节点断点，方便复习后返回。普通缺口、已完成前置或证据不足时以解释和建议处理。正常开节点无课程锁，计时自测的焦点锁单独处理。

### 掌握度计算规则

掌握度由后端基于掌握证据和未解决反馈纯确定性计算，不消耗模型调用，并与目标证据清单一同返回。

1. **单条证据得分** $e = I \times D$：
   - 独立程度系数 $I$：`unaided = 1.0`，`with_reference = 0.75`，`with_hint = 0.0`（看过提示改对只标反馈已修正，不涨掌握分）。
   - 能力表现系数 $D$：`recall = 0.60`，`execute = 0.75`，`explain = 0.90`，`transfer = 1.00`。
2. **单条目标得分** $S_{\text{obj}} \in [0, 1]$：
   - 无任何有效证据（$e > 0$）：状态为 `unassessed`（未评估），汇总时按 `0` 计。
   - 有有效证据：$S_{\text{raw}} = \min(1.0,\; \max_i e_i + 0.05 \times \min(2,\; N_{\text{distinct}} - 1))$，其中 $N_{\text{distinct}}$ 为该目标跨不同节点或不同日期的独立有效验证次数（最多加 `0.10`，同题重复提交不叠加）。
   - 若该目标关联最新未解决（`resolved = false`）且严重度为 `medium / high` 的 `error` 或 `misunderstanding`，则 $S_{\text{obj}} = \min(S_{\text{raw}}, 0.40)$ 并标 `has_unresolved_gap: true`；否则 $S_{\text{obj}} = S_{\text{raw}}$。
3. **单目标分级标签**：无有效证据 → `unassessed`（未评估）；$0 < S_{\text{obj}} < 0.60$ 或 `has_unresolved_gap` → `emerging`（初步掌握/存疑）；$0.60 \le S_{\text{obj}} < 0.85$ → `proficient`（基本掌握）；$S_{\text{obj}} \ge 0.85$ 且无未解决中/高级误解 → `mastered`（独立掌握）。
4. **节点与路线汇总**：节点掌握度 = $\frac{\sum S_{\text{obj}}}{\text{节点总目标数}}$，并列返回 `assessed_count / total_count`；路线掌握度 = 该路线 `counted_node_ids` 下全部目标得分均值，并列返回 `assessed_count / total_count`，防止少测虚高。

### 事件触发、黑板视觉喂送与三级省 Token 门控

所有非用户显式点击发起的主动教学输出（邀请表达、主动核查、邀请过关题、里程碑达成建议、返回/另开树提醒、Keeper 关联）绝不弹窗、不抢焦点：在 `board_hint_mode = "sticky"`（默认）下以便利贴/角标贴在黑板对应卡片旁，在 `"sidebar"`（纯净黑板）下仅写入右侧栏并在悬停/点击时高亮对应卡片。

- **三级省 Token 门控（面向普通 `save` / 卡片文本保存）**：① 本地零成本门控：停笔去抖 **60 秒**无新保存 + 距上次扫描新增或实质改写 **≥ 60 字**（或新增完整段落/公式块）+ 同节点扫描冷却 **≥ 3 分钟**（`active` 档位缩至 90 秒；`quiet` 档位关闭普通保存扫描）；② 通过后才发起轻量路由 `teacher/workspace_scan`（**只扫文字卡与 Markdown 卡正文，绝不截黑板图，0 视觉 token**），返回极短动作枚举；③ 仅命中具体动作时才执行对应完整操作。点「这段写完了」(`finish_expression`) 跳过冷却直接入队；用户主动发消息时在当轮回复内顺带评估邀请/提醒，不额外发扫描调用。
- **Harness 黑板视觉增量喂送（Set-of-Mark 三件套）**：用户发起 `POST /teacher/messages` 时，Harness 比对黑板的 `strokes_revision`（及图片卡版本）与上次喂给 Teacher 的快照版本：
  - **画笔/图片层无变化且无套索圈选**：只附最新纯文本卡片与连线结构清单（**0 视觉 token**）。
  - **有变化或带 `board_selection` 套索圈选**：打包三件套随请求塞给 Teacher：① 纯文本卡片结构清单（含 `#1/#2/...` 编号、方位与连线）；② 截图前临时在每张卡片左上角叠印 `#1/#2/...` 水印（用户界面不可见）的局部/总览图（套索圈选仅截圈选区；未圈选但有局部涂改仅截最近改动区；全局提问附带编号整板缩略图）；③ 若浮动演算纸打开且非空，一并打包附入。
- **Keeper 透明玻璃房与自动收黑板**：全应用无 Keeper 聊天接口，用户向 Keeper 交代任务或纠错一律通过 Teacher 对话转达（`keeper_delegations[]`）。`keeper/distill_board` 在手动点击、停笔 **5 分钟**有实质改动、或离开/标记完成节点且黑板自上次整理后有改动时运行（无改动则跳过，0 token），提炼干净 Markdown 记录入库并保留黑板原样。

| 触发事件 | 触发操作 | 执行方式 |
| --- | --- | --- |
| 进入主线节点 | 无模型调用 | 直接展示静态 `reading.intro_md`、出处与节点黑板 |
| 用户发消息（`ask/check/practice/suggest_next/visualize`） | 对应 `teacher/*`（按需附带 Set-of-Mark 黑板三件套）+ 并行 `keeper/find_related` | 主答复走任务，Keeper 异步不阻塞；含转达指令时派发 `keeper_delegations` |
| 点击「这段写完了」（`finish_expression`） | `teacher/check`（或多段未核查时 `teacher/pick_expression`） | 立即入队，按 `board_hint_mode` 呈现 |
| 普通 `save` / 卡片文本更新通过三级门控 | `teacher/workspace_scan`（仅文字卡，0 视觉 token）→ 按需路由 | 静默异步，不打断书写与画图 |
| 手动点「整理成笔记」、或开启自动收且停笔 5 分钟/离开/完成节点时黑板有改动 | `keeper/distill_board` | 后台异步提炼干净记录，不擦除黑板；无改动跳过 |
| 核查出现 `error / misunderstanding` | `keeper/find_recurring_misconception`；中/高级另触发 `keeper/trace_impact` | 异步写入记忆分析区并在 Keeper 看板更新动态 |
| 支线返回 | `resume_branch`（含内部 `branch_summary`）+ 存在跨分支同概念说法时 `keeper/find_conflict` | 先恢复焦点，续学异步 |
| 支线深度 ≥ 2 层或连续推进 ≥ 3 节点 | `ask` 或 `workspace_scan` 内输出提醒建议 | 非阻塞提示返回或另开学习树 |
| `keeper/find_related` 产出提示且当轮主答复完成 | `teacher/review_related` | 异步复核，必要时撤回并附 `correction_md` |
| 开考 `POST /exams/:node_id/start` | 后台批量 `teacher/exam_check` | 异步全卷验题；用户报告题插队优先 |

## 两个入口和路线发布

| 输入或操作 | 应用输出与权限 |
| --- | --- |
| 导入教材 | 建立或选择图，选择系统学习或限时/备考目标。收集范围、目标、时间、章节或考试资料。缺省全书范围。后台解析、分组分析、编排、验收，待结果合格后事务性开放完整可用的正式路线。 |
| 时间或考试要求 | 留出至少 7 天时可安排独立的限时路线。结合用户提供的考查范围、重点和样题优先安排，资料不足时以教材基础为有注明的参考。少于 7 天返回优先清单、资源和说明，保留问答。 |
| 只输入目标 | 先备一个可观察的里程碑，查找并留存实用可靠来源，备好几个可连续学习的候选。准备好后用户选择要采纳的候选。前端显示理由、来源、关系和可读的「建议」状态。 |
| 主线答疑与支线 | 教材主线内在本节点解释、提示或练习。用户主动开支线后，可在局部目标内请求后续建议。新目标已需要系统学习时应建议新图，并在用户选建时保留起因与原节点链接。 |
| 改路线或为目标图补教材 | Teacher 给出修订建议或合并映射，用户查看并确认后应用。等价节点保留 ID 与完成状态，新增目标另备学习内容，证据只按实际展示的目标使用。保留旧路线、旧节点版本和可回查教材来源。 |

后台任务为 `{ id, kind, status, stage, result?, error?, updated_at }`。`status` 为 `queued/running/succeeded/needs_source/failed`。常用 `stage` 为 `parse/analyze/assemble/verify/publish`，其它任务带可展示的实际阶段。浏览器退出后任务仍可继续。验证失败或请求补件时，旧有可用图和路线可照常使用。

| 准备任务成功的情形 | `result` |
| --- | --- |
| 发布完整或限时路线 | `{ kind: "published_routes", graph_id, route_refs }` |
| 原图加教材或修订，等用户采纳 | `{ kind: "route_proposal", graph_id, suggestion_id, base_route_ref?, preview }`。预览展示复用、扩展、新增及范围检查。 |
| 不足一周的限时清单 | `{ kind: "study_checklist", graph_id, items, note_md }`。每项含标题、建议理由和来源。来源可以是教材、公开资料或公开视频；推荐视频时按可核查的标题、分集和时长说明依据，不把视频标题里的通过承诺当依据。教材入口在 `textbook_plan`（`intent=limited` 且 `days_available < 7`）产出；无教材的目标入口限时规划走 `teacher/limited`，同样遵守 7 天门槛（`days_available >= 7` 返回限时里程碑与精简连续候选，`< 7` 返回此 `study_checklist`）。 |
| 目标入口准备完成 | `{ kind: "goal_prepared", graph_id, milestone_id, candidate_ids }` |

## HTTP 约定

路径以 `/api/v1` 开头。JSON 成功为 `{ "data": ... }`，错误为 `{ "error": { "code": "...", "message": "...", "details": {} } }`。流式下载用对应内容类型。涉及学习记录或会话状态的写入带 `Idempotency-Key`，例如客户端为本次点击生成 UUID，网络重试复用原键。同用户、同路由及同键的不同载荷返回 409。焦点和当前草稿写入另作版本校验。

| 方法及路径 | 输入要点 | `data` 要点 |
| --- | --- | --- |
| GET `/workspace` | 可选查询 `graph_id, node_id` 表示浏览 | `focus, preferences, graphs, graph?, node?, routes, jobs, candidates, milestones, completions, route_progress, mastery_summary`。带浏览参数时追加该节点及其学习材料索引与图示记录。导入草稿只返回任务状态。每条进度有 `route_id, completed_count, counted_count, mastery_score, assessed_count, total_objective_count`。 |
| PATCH `/preferences` | `proactive_level?, board_hint_mode?, auto_distill_board?, board_idle_distill_seconds?, visual_preference?, visual_style?` | 更新后的学习者偏好（主动扫描档位、便利贴/纯净黑板模式、自动收黑板开关与停笔秒数、图示偏好与风格）。 |
| GET `/nodes/:id/board` / PUT `/nodes/:id/board` | PUT 传 `cards?, connectors?, strokes?, floating_scratchpad?, expected_cards_revision?, expected_strokes_revision?` | 节点专属黑板状态与最新 `cards_revision, strokes_revision`。文字/Markdown 卡变动经三级门控可附带后台扫描 `job_id`；画笔变动不触发主动扫描。 |
| POST `/nodes/:id/board/distill` | 可选 `force?` | 202 与 `keeper/distill_board` 后台整理任务（或当黑板相对上次整理无改动且非 `force` 时返回 `skipped: true`）。 |
| POST `/editor/assist` | `{ action: "format"\|"diagram", markdown?, description? }`（可选薄代理，供嵌入的 `study-markdown-editor` 调用；详见[09 编辑器契约](09-markdown-editor.md)） | `{ result: string \| null }`。持有自测锁时一律返回 `409 EXAM_LOCKED`；不支持内容/推导续写。 |
| GET `/graphs/:id/keeper/activity` | 可选 `cursor, limit` | Keeper 透明玻璃房实时工作动态流（通俗人话状态文案、任务阶段、关联结果引用与轻量状态操作入口；**无 Keeper 聊天发送接口**）。 |
| POST `/graphs` | `mode, title, goal, origin_ref?` | 新图和下一步。可重复回到稍后继续填写的图。 |
| POST `/graphs/:id/sources` | multipart `file` 或 JSON `{ kind: "url"\|"raw_text"\|"chat_log", url?, title?, body_md? }`，可选 `purpose` 为 `textbook/assessment/supplement/records` | `source_ref` 与解析状态（`records` 与补充资料同时入队 `keeper/normalize_records` 后台整理，不进主线编排）。每份资料独立提交，按内容指纹幂等。 |
| POST `/graphs/:id/intake` | `source_refs, goal?, intent?, days_available?, assessment_md?` | 202 或同步返回一次性导入问项任务（运行 `teacher/plan_intake`），产出 `questions[], options[], summary_md`。问项只影响编排输入，不产生学习记录，不改已有图。 |
| POST `/graphs/:id/plans` | `intent, source_refs, scope?, days_available?, assessment_md?, base_route_ref?, intake_answers?, visual_preference?, visual_style?`。`intent` 为 `full/limited/goal/add_textbook/revise`。已有路线的修订带基准引用。 | 202 与任务。目标入口可传空材料列表，学习目标来自学习图。 |
| GET `/jobs/:id` / POST `/jobs/:id/retry` | retry 可补 `source_refs` | 任务及阶段，或新任务 ID。重放已成功任务回原结果。 |
| POST `/focus/start` | `node_id, expected_focus_revision, checkpoint?` | `focus` 和起步所用的节点版本。 |
| PATCH `/focus/checkpoint` | `checkpoint, expected_focus_revision` | 更新的 `focus`。仅保存当前焦点的合法学习位置。 |
| POST `/branches` | `expected_focus_revision, title, question_md, origin_refs, checkpoint, parent_branch_id?` | 新 `branch`（支持多层嵌套）、来源关系及已切换的 `focus`。 |
| POST `/branches/:id/return` | `expected_focus_revision, to_mainline?` | 恢复的 `focus`（默认回上一层，`to_mainline: true` 直回原主线）、`return_event_id`、续学 `job_id`。该支线可保留供之后回访。 |
| POST `/graphs/:id/merges` | `record_refs, target_node_id?, new_title?`，指定一种去向 | 整理任务及目标。结果含 `summary_ref` 和用于阅读的原始引用。 |
| PUT `/nodes/:id/completion` | `completed` | 节点的完成标记和受影响的路线计数。 |
| POST `/nodes/:id/records` / PATCH `/records/:id` | `kind, body_md, refs, action, expected_focus_revision`。更新带 `base_revision`。`action` 为 `save_draft/save/finish_expression` | 当前版本 `record_ref`，`finish_expression` 立即触发核查，`save` 经三级省 Token 门控可附带后台扫描 `job_id`。 |
| POST `/teacher/messages` | `message_md, expected_focus_revision, refs, intent?, visual_style?, board_selection?`。意图可为 `ask/check/practice/suggest_next/visualize`；`board_selection` 可带套索区域 `region`、选中 `card_ids[]`、是否附带浮动演算纸与局部截图附件 | 提问 `record_ref`，答复 `job_id`。后端按 `strokes_revision` 差量决定是否附带 Set-of-Mark 黑板视觉三件套；最终由任务回教学记录、引用、反馈、图示、建议及可选的 `keeper_delegations`。 |
| GET `/nodes/:id/records` | 可选 `cursor, include_internal?` | 分页的教学、活动、图示及记录索引（默认排除 `visibility: "internal"` 的 `branch_summary`），含证据、合并和支线返回事件链接。 |
| GET `/graphs/:id/mastery` | 可选 `node_id` | 按节点与目标返回掌握度得分、分级标签（`unassessed/emerging/proficient/mastered`）、`assessed_count/total_count`、`has_unresolved_gap` 及逐条掌握证据链接。 |
| GET `/refs` | `kind,id,revision`，定位参数按引用类型 | 该版本的内容、可用定位及附件入口。阅卷和开考规则对全部读取路径生效。 |
| GET `/nodes/:id/related` | 可选 `after` 用来增量查询 | keeper 提示、解释与引用，每条含 `hint_id, relation_kind, target_node_ref, knowledge_point_id?, reason_md, source_refs, status, correction_md?`，`status` 为 `suggested/retracted/dismissed`。 |
| GET `/graphs/:id/memory/misconceptions` / `/conflicts` / `/impacts` | 可选 `node_id, status` | Keeper 落库的重复误解证据链、跨分支冲突清单与误解影响面回看列表（均带 `id, status` 与原始引用；支持 `POST /suggestions/:id/decisions` 标记已查看/关闭）。 |
| GET `/graphs/:id/normalization/issues` | 可选 `source_id` | 资料整理产出的存疑位置、合并记录与待补件说明，供用户核对与回查原件。 |
| POST `/suggestions/:id/decisions` | `decision` 为 `adopt/dismiss`，路线修订接受时带 `base_revision` | 采纳结果。候选生成正式节点及映射，路线变更提交新版本，里程碑达成采纳时可触发 `teacher/milestone_next` 立下一项，关联提示/记忆项可关闭。 |
| PATCH `/milestones/:id` | `base_revision, outcome?, status?, evidence_refs?` | 更新后的里程碑；当状态改为 `achieved` 时可附带触发下一项里程碑规划的 `job_id`。 |
| GET `/exports/markdown` | `graph_id`，可选 `node_id` | `application/zip` 压缩包，解压即一个可直接用 Obsidian 打开的 vault 目录（UTF-8）。后端按稳定 `id` 动态渲染 `[[wikilink]]` 与 front matter 关系，未采纳候选不生成 `.md` 文件，交互动画降级为说明与静态附件。 |

以后台任务为主要结果的操作使用 202。同步新建对象可返回 201 并附后续任务 ID。常用校验失败使用 422 `INVALID_INPUT`。409 可用 `FOCUS_CHANGED/EXAM_LOCKED/REVISION_CONFLICT/IDEMPOTENCY_CONFLICT/ATTEMPT_CLOSED`。无效或不可见的引用使用 404 `REF_UNAVAILABLE`，待补材料的任务给出 `NEEDS_SOURCE` 以及缺失范围。结果只在学习者可以访问的图和记录下读取。前端遇版本冲突刷新当前状态，保留用户未提交的文本。

## 自测 API 与约束

| 方法及路径 | 输入要点 | `data` 要点 |
| --- | --- | --- |
| POST `/graphs/:id/exams` | `node_ids?, title?, objective_ids?`（用于目标入口按需出题，教材主线自测在 `textbook_plan` 时已一并生成） | 202 与出题任务（运行 `teacher/generate_exam`）。完成后返回新 `exam` 节点 ID，题面考前隐藏。 |
| GET `/exams/:node_id/preview` | 节点 ID | `duration_seconds, allowed_materials, objectives, rules_md, preview_revision`。开闭卷与时长由 teacher 按客观目标定死，不提供考前协商修改。有当前场次时附状态和进入入口。 |
| POST `/exams/:node_id/start` | `confirmed: true, preview_revision, expected_focus_revision` | 当前场次 `attempt`、试题、服务端时间和锁定焦点。只能由最终确认发起，同时触发后台全卷验题队列。 |
| GET `/attempts/:id` | 场次 ID | 状态、当时允许显示的试题和勘误、当前答题版本或正式答卷链接。运行中返回 `server_time` 和 `deadline_at`。 |
| PUT `/attempts/:id/answers/:item_id` | `body_md, base_revision` | 已保存的答题版本。独立校验截止时间、题目归属和版本。 |
| POST `/attempts/:id/reports` | `item_id, concern_md` | 已接收，将对应题目插队至后台验题队列最前。 |
| POST `/attempts/:id/submit` | `confirmed: true` | 终态 `attempt`、正式答卷引用和复盘入口。 |
| POST `/attempts/:id/reviews` | `expected_focus_revision, message_md?, refs?` | 考后复盘任务或已有复盘记录。考试节点保持焦点，能显式引用相关知识节点。 |

考前预览、节点数据、素材查询与导出均隐藏本场试题和解析。场次持有自己的 `question_set_revision, started_at, deadline_at, status`。`status` 为 `active/submitted/expired`。计时期间仅开放本场允许的资料、规则问答、作答和题目报告。开考后由应用在后台批量排入全卷独立验题任务（用户报告的题优先），题目对用户可见的变更只有确认的勘误、作废及理由。到点以服务端事务锁冻结已持久化答卷，即使没有页面在线。终态保留原交卷版本和时间线，独立的复盘记录和复测证据另写。

## 教学任务调用

应用后端执行模型调用和工具调用，按教学端给出的系统提示词、工具声明和步骤协议完成一次教学任务，再按业务结构和引用规则验证结果。业务请求和结果包的结构不随执行位置变化。mock 联调可用教学端样例，产品验收接可用的真实模型服务。声明与步骤协议见[教学执行器与工具接入](08-teaching-executor.md)，平台执行暂缓。

两个工作流由后端按步骤协议驱动：教学端的步骤函数给出下一步要生成的提示词、上下文和可用工具，后端调模型、跑工具、累积分节产物，直到拿到业务结果包。

```json
{
  "schema_version": "1.0",
  "workflow": "resume_branch",
  "request_id": "req_resume_01",
  "input": {}
}
```

输出统一为 `{ schema_version, workflow, request_id, outcome, result, issues }`。`outcome` 为 `ok/needs_source/failed`。成功填 `result`，非成功以 `issues` 给范围、可改正问题和说明。请求及结果范例均在 [examples.json](examples.json)。

| 工作流 | 核心输入 | 必验输出 |
| --- | --- | --- |
| `textbook_plan` | `goal, intent, scope, sections, assessment_refs, existing_nodes, source_catalog, intake_answers?, visual_preference?, visual_style?`。材料片段带原始定位。长教材可提前按目录分析并用同版本阶段结果汇编。 | 单元节点草案、目标/阅读（含可选 `visual_aids`）/活动、**可选综合自测节点与隐藏 `exam_items`**、路线顺序和真实前置、节到节点的覆盖、题目到目标的映射、复用建议和验收问题。使用请求提供的章节和来源，计划内临时节点 ID 由应用在发布时映射。 |
| `resume_branch` | `focus, focus_node, origin_question, branch_records, allowed_refs`。附与此次接续有关的支线正文版本和原文。 | `reply_md, used_refs, next_step_md, branch_summary`。`branch_summary` 含 `{ resolved_points[], open_questions[], verified_refs[] }`，由应用写入 `visibility: "internal"` 的记录供后续复用；答复接到原问题，`used_refs` 精确引用本次实际采用材料。 |

应用锁定工作输入的版本，解析并检查结构、引用集合、归属与业务关系后再写入。超时可重试，同一次操作最多发布一份结果。浏览器侧通过任务和引用读取结果。

## 其他教学操作的最小返回

这些操作由应用后端执行模型循环。应用传事件版本、焦点与目标、允许引用的原文及明确的操作意图，教学端按 `role/operation` 给出系统提示词和本次可用的工具声明。首版按下表先接通稳定业务字段。

Teacher 与 keeper 共用资料检索、原文读取、学习状态查询和关系查询。Teacher 的公开搜索和来源核对也由应用工具提供。工具名称、参数、可用场景与负责方见[工具契约](06-agent-tools.md)。

| 业务场景 | `role/operation` | 模型输出并由应用核对 |
| --- | --- | --- |
| 普通问答与核查 | `teacher/ask`、`teacher/check`、`teacher/practice`、`teacher/suggest_next` | `reply_md, used_refs, feedback, resolves_feedback_refs?, clarification_options?, evidence, suggestions, keeper_delegations?`。可无核查或证据。反馈项给 `target_record_ref, target_card_id?, category, severity, anchor_quote, hint_md, explanation_md?, refs`；复核用户修订时通过 `resolves_feedback_refs[]` 按单条反馈独立标已修正。面对模糊口语直觉时可返回 `clarification_options[]`（2–3 个顺着用户思路的精确理解候选）先澄清再评估。当用户通过 Teacher 向 Keeper 交代整理/合并/屏蔽关联等指令时输出 `keeper_delegations[]`（每项含 `action, target_refs?, instruction_md`），由后端转交 Keeper 执行。证据只指真实表现和存在的目标。应用写入后，任务返回 `record_ref, used_refs, feedback_refs, resolved_feedback_refs, evidence_ids, suggestion_ids, delegated_job_ids`。 |
| 工作台主动扫描 | `teacher/workspace_scan` | `decision, target_record_ref?, target_card_id?, reason_md, prompt_md?`。`decision` 取 `none / invite_expression / check_expression / invite_practice / suggest_milestone_achieved / suggest_new_tree / remind_return`。由三级门控触发的极轻决策，**仅消费文字卡与 Markdown 卡文本（0 视觉 token）**，决定本轮静默跳过还是推送非打断提示/路由完整核查。 |
| 主动挑选待核查内容 | `teacher/pick_expression` | `record_ref, reason_md`。`record_ref` 必填，且须是本次 `list_pending_expressions` 给出的候选（含未核查的 `finish_expression` 与通过门控的普通 `save`，排除草稿与已核查版本）。应用核对归属后按核查流程处理。挑不出合适内容时返回失败包并写清原因，应用按「本轮不核查」处理，不产生反馈。 |
| 关联与回看 | `keeper/find_related`、`teacher/review_related` | `find_related` 输出 `target_node_ref, knowledge_point_id?, relation_kind, reason_md, source_refs`（`prerequisite/shared_concept/analogy/related`），应用补提示 ID 与状态。`review_related` 按提示 ID 提出撤回判定与可选的 `correction_md`（用户已打开且可能被误导时必填），应用校验当时的节点和出处。 |
| 重复误解 | `keeper/find_recurring_misconception` | `concept_md, occurrences[]`。每条含 `record_ref, node_ref, feedback_ref?, category, severity, anchor_quote, resolved, corrected_by_ref?`。同一误解在不同时间、不同节点的证据链。是否影响当前教学由 teacher 判断，应用保存证据链并开放查询接口。 |
| 跨分支冲突 | `keeper/find_conflict` | `concept_md, statements[]`。每条含 `record_ref, node_ref, branch_origin_ref?, excerpt_md, applicable_condition_md?`。指出两条说法冲突及各自适用条件，不替用户裁定哪条对。 |
| 误解影响面 | `keeper/trace_impact` | `misconception_ref, affected[]`。每条含 `node_ref, knowledge_point_id?, relation_kind, reason_md, record_refs`。由新发现的中/高级误解反查可能受影响的旧内容，由用户选择是否回看。不自动改掌握度，不强制重学。 |
| 资料整理 | `keeper/normalize_records` | `records[], knowledge_points[], relations[], issues`。字段和约束见[资料整理与知识点入库](../design/record-normalization-draft.md)。应用校验来源版本、知识点去重和合并归属后落库。 |
| 收黑板整理 | `keeper/distill_board` | `records[], knowledge_points[], relations[], summary_note_md, issues`。从节点黑板的卡片、连线与手写推导快照中提炼干净的 `note/explanation` 记录入库（带指向对应黑板版本快照的 `board` 引用），**不修改或擦除黑板本身**，并在 Keeper 透明玻璃房输出通俗人话动态摘要。 |
| 导入问项 | `teacher/plan_intake` | `questions[], options[], summary_md`。一次性问卷：每条问题含 `id, question_md, reason_md`；每个推荐选项含 `id, title_md, reason_md, focus_md, defer_md`，说明优先学什么、暂缓什么。用户可跳过、改写或自己写。问项只影响编排输入，不产生学习记录，也不改已有图。 |
| 目标与限时候选 | `teacher/goal`、`teacher/limited`、`teacher/textbook_supplement` | `goal` 输出 `milestone, candidates, source_catalog`。`limited`（无教材目标入口限时规划）遵守 7 天门槛：`days_available >= 7` 输出限时 `milestone, candidates, source_catalog`；`< 7` 输出 `study_checklist`（`items[], note_md`）。`textbook_supplement` 用于补查教材/公开资料。来源须可核对，待核实材料显式标明。 |
| 里程碑达成与推进 | `teacher/milestone_next` | `achieved_suggestion?, next_milestone, candidates, source_catalog`。用于无主线学习多轮闭环：凭已有独立成果建议当前里程碑达成，或在用户确认达成后拟定下一个可观察里程碑并提前备好下一批连续候选。 |
| 按需图示与动画 | `teacher/visualize` | `format, title, content, caption_md, fallback_md, used_refs`。`format` 取 `mermaid / svg / html_sandbox`。应用将结果存为节点的 `visual_aid` 记录供复用；`html_sandbox` 仅含自包含 HTML/SVG/JS（禁外部网络），导出 Obsidian 时落盘 `fallback_md` 与静态附件。 |
| 手动整理 | `teacher/merge` | `summary_md, used_refs`。汇总结果有独立记录及出处，被选中的原始记录各自保留。写入与目标节点归属由应用决定。 |
| 路线修订与补教材 | `textbook_plan`（`intent=revise / add_textbook`） | 给基准路线引用和采用后的预览（复用、扩展、新增及范围检查）。用户查看并确认后应用才提交新版本，旧路线与旧节点版本保留。 |
| 强制回学 | `teacher/review_back` | `prerequisite_node_ref, evidence_record_refs, reason_md`。`evidence_record_refs` 至少两条，且都指向同一类卡点的原始记录版本；少于两条按 `INSUFFICIENT_REVIEW_EVIDENCE` 判失败并写进 `issues`，不产生强制返回。应用再核对前置边、完成状态和焦点可切条件后记录原因并执行回到前置，后继节点断点保留。 |
| 目标入口出题 | `teacher/generate_exam` | `title, duration_seconds, allowed_materials, rules_md, objectives, exam_items[]`。每题含 `id, prompt_md, objective_ids, source_refs, solution_md`。开闭卷与时长由 teacher 按客观目标定死，考前隐藏题面与解析。 |
| 考中规则问答 | `teacher/exam_rules` | 只输出 `reply_md`。不带 `used_refs`、`feedback`、`evidence`、`suggestions`，应用拒收。解题求助只给鼓励和规则说明，不在考中讲解。 |
| 考中复核 | `teacher/exam_check` | 只读当场题目版本和用户报告。输出 `item_id, checked_revision, disposition, reason_md, corrected_prompt_md?`，处理状态为 `keep/erratum/void`。发勘误或作废前由应用按当场版本、说明和剩余时间验证。私有参考解供考后复盘。 |
| 考后讲题 | `teacher/exam_review` | 读正式答卷、试题版本和勘误时间线，输出 `reply_md, used_refs, followup_practice?, evidence`。补练与答卷分开存，相关证据可关联对应的学习目标。 |

### 请求上下文

教学端不碰数据库，只拿到应用给的声明和上下文。这份清单是双方的对齐点：请求带定位信息和本次任务的授权范围，能由工具按需取的内容不塞进请求。

| `role/operation` | 请求必须带的上下文 |
| --- | --- |
| `teacher/ask`、`check`、`practice`、`suggest_next` | 焦点节点版本及其 `objectives`、`knowledge_points`；当前问题或被核查的记录版本；该节点未解决反馈摘要（供逐条标 `resolves_feedback_refs`）；用户点名引用的原文；黑板结构清单（及当画笔/图片层相对上次变化或带套索圈选时，由 Harness 打包的 Set-of-Mark 带编号水印截图与非空浮动演算纸）；当前支线深度与连续节点数（在支线时）；本次可引用的资料范围。 |
| `teacher/workspace_scan` | 焦点节点版本、学习目标与掌握状态摘要；本次触发门控的文字/Markdown 卡片增量 diff（**不附黑板截图**）；最近对话与提示冷却摘要；当前支线深度/里程碑状态。 |
| `teacher/pick_expression` | 焦点节点版本与本节点目标；该节点已保存未核查的表达由 `list_pending_expressions` 取，不预置。 |
| `keeper/find_related`、`teacher/review_related` | 焦点节点版本与知识点；当前问题；本图与跨图已有关系摘要；已出现的提示 ID 与状态（`review_related` 另附被复核提示创建时的上下文快照）。 |
| `keeper/find_recurring_misconception`、`find_conflict` | 当前概念或误解的描述；焦点节点与相关分支的来源；已有反馈摘要。 |
| `keeper/trace_impact` | 新发现中/高级误解的反馈引用；受影响范围候选（相关知识点与旧节点）。 |
| `keeper/normalize_records` | 抽取后的段落（带来源版本和定位）；本图已有记录摘要、已有知识点列表、已有关系摘要；可选整理意图。 |
| `keeper/distill_board` | 节点目标与知识点；本次黑板快照（`cards_revision, strokes_revision`、卡片正文、连线与变化的手写/图片区域截图）；上次整理后的变更范围；本节点已有记录与知识点摘要。 |
| `teacher/plan_intake` | 已上传材料的来源引用与目录范围；用户已给出的目标、期限和考核资料；本次要问清的事项清单。 |
| `teacher/goal`、`limited`、`textbook_supplement` | 学习目标、可用天数（`limited` 必填）、已有里程碑、已采纳候选、可用来源目录。 |
| `teacher/milestone_next` | 学习目标、当前里程碑、已采纳与已完成节点、可关联的独立作品/证据引用、可用来源目录。 |
| `teacher/visualize` | 焦点节点目标与知识点、用户要求图示的具体概念或卡点、偏好格式与风格（`visual_style?`）、可引用原文。 |
| `teacher/merge` | 被选中的记录版本及原文；目标节点的目标与知识点；已有关系摘要。 |
| `textbook_plan`（`revise/add_textbook`） | 基准路线引用；已有节点与目标；待补教材的来源与目录。 |
| `teacher/review_back` | 后继节点版本与卡点描述；候选前置节点及其边；该前置的完成状态；已有反馈摘要。 |
| `teacher/generate_exam` | 目标范围（节点与学习目标列表）、已学记录摘要与可用来源引用。 |
| `teacher/exam_rules` | 本场规则、允许资料、剩余时间和用户问题。不带任何教学检索范围，也不带试题内容。 |
| `teacher/exam_check` | 当场题目版本、用户报告、剩余时间。不带任何教学检索范围。 |
| `teacher/exam_review` | 正式答卷、试题版本、勘误时间线、相关节点与目标。 |
