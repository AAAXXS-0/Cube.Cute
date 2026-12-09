# 设计稿索引

先看[产品功能大纲](product-outline.md)了解全局。开始开发时，以[共同起步](../development/00-start.md)、[共用开发契约](../development/01-contract.md)和[验收流程](../development/05-acceptance.md)对齐多人交接。下表可按当前实现的问题查找原设计。工程上为联调补定的默认值见共同起步。

## 产品与专项设计

| 主题 | 设计稿 | 重点 |
| --- | --- | --- |
| 全部产品功能与边界 | [产品功能大纲](product-outline.md) | 两种入口、节点、焦点、预测、学习证据、计时自测、赛题工作流和三人分工。 |
| 节点与教材备课 | [节点概念与教材编排](node-concept-draft.md) | 三类学习节点、教材来源、导入问项、全书覆盖、必要前置和验题。 |
| 路线、分支及合并 | [路线与 merge](path-and-merge-draft.md) | 推荐顺序、必要前置、返回原处、手动整理、原图增加教材。 |
| 上下文和长期记录 | [Teacher、Keeper 与检索](teacher-keeper-retrieval-draft.md) | 单焦点、引用、检索时机、提示撤回、长期保存和版本。 |
| 资料整理与知识点入库 | [资料整理与知识点入库](record-normalization-draft.md) | 异构资料规范化成统一 Markdown 记录、去重与合并、知识点对齐、关系候选。 |
| 黑板工作台与 Keeper 看板 | [黑板工作台与 Keeper 透明玻璃房](workbench-blackboard-draft.md) | 一节点一黑板、卡片/自由画笔/浮动演算纸、Set-of-Mark 喂图、便利贴/纯净切换、Keeper 只看状态不聊天由 Teacher 传话。 |
| 教学工具接口 | [Teacher 与 Keeper 的工具契约](../development/06-agent-tools.md) | 个人记录搜索、精确版本读取、公开资料搜索与核对。 |
| 检查怎样支持后续学习 | [反馈与节点学习](feedback-and-node-learning.md) | 人写完整后再核查，修正、独立表现与后续帮助的关系。 |

## 留存的讨论与出处

[AGENT.md](../../AGENT.md) 是项目背景与设计决定日志。下列早期评审用于追溯各方案的形成。当时记录的实现边界与未决项可对照上面的开发契约及大纲阅读。

- [设计评审一](design-review-01.md) · [设计评审二](design-review-02.md) · [设计评审三](design-review-03.md)
- [队友的早期方案评审](team-proposal-review.md)
- [项目整体评价](overall-assessment.md) · [2026-11-19 设计盘点](design-status-2026-11-19.md)

队友提供的《Knowledge IDE 开发规格》和《Knowledge IDE 项目方案》已在评审中摘述。两份原始附件由团队自行保管。
