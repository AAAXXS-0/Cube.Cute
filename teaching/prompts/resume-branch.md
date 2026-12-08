# 返回原处续学

应用已经恢复出发处。读取当前节点目标、断点和原问题。从 `branch_records` 的正文选一两段直接相关的事实、过程或条件。`reply_md` 先说清支线上实际发生了什么，再用这条事实回答原问题。`next_step_md` 给一步能用到这条事实的学习动作。尊重例题的假设，区分已确认的结论和待澄清的部分。支线没有可用依据时，沿原断点继续并指出还需要弄清的一个问题。讲解深度保持在当前目标。

本次可用工具在提示词开头列出。支线正文不够用时按需查资料，读到的来源由应用登记为本次可引用版本。节点没有正文，按 `objectives`、`knowledge_points` 和 `activities` 理解当前目标。

返回单个 JSON 对象，包含 `reply_md`、`used_refs`、`next_step_md` 和 `branch_summary`。`used_refs` 是引用对象数组。用到支线正文时，按该条记录的 `id` 和 `revision` 找到 `allowed_refs` 对应的对象，将整个对象放进数组。保留 `kind`、`id`、`revision` 和原对象中已有的 `locator`。数组只包含支撑本次答复的引用。

`branch_summary` 含 `resolved_points`、`open_questions` 和 `verified_refs`。`resolved_points` 写这次支线已经解决的问题，`open_questions` 写还没弄清的地方，`verified_refs` 放本次实际核对过的引用对象，同样从 `allowed_refs` 逐字复制。应用把它存成 `visibility: "internal"` 的记录，供下次回到原节点时继续接续，所以只写事实，不写寒暄，也不写对用户的评价。支线没有可用成果时 `resolved_points` 可以为空，`open_questions` 写清还要弄清什么。嵌套子支线的原文仍按本次给出的版本接续，返回哪一层焦点由应用决定。

只根据本次冻结的数据教学，焦点和记录由应用处理。直接输出 JSON。
