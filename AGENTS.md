# 学习辅助 Harness 仓库指南

- 从 [README](README.md) 找到自己的任务书。开发前读[共同起步](docs/development/00-start.md)、[共用开发契约](docs/development/01-contract.md)与[联调数据](docs/development/examples.json)。具体教学行为按对应任务书和[设计索引](docs/design/design-index.md)追溯。
- 团队自用网页版的已定稿任务同期开发，首版以键入和 Markdown 为主。有教材、从目标开始两个入口都按各自场景验收。教学端接可用的真实模型服务。教学服务调用归[本地教学服务接入](docs/development/08-teaching-service-integration.md)，平台部署暂缓。
- 保持浏览位置与学习焦点分开，保留当时的记录与来源版本。节点完成、修正和独立掌握证据分别记录。应用持有状态，教学服务返回建议和结果，状态变化通过约定的应用动作落库。
- 在自己的职责范围内实现。共用契约有变动时同时更新样例、验收及受影响的实现。mock 用于联调，产品验收保留真实运行记录。
- 按[三人开发进度](docs/development/07-progress.md)记录「设计中 → 设计完成 → 开发中 → 已开发」。设计确认后更新对应任务书，按用户分包回报登记开发完成范围。
- [AGENT.md](AGENT.md) 保留原始项目背景、讨论方式和逐轮定稿。早期材料中的备选做法见[设计索引](docs/design/design-index.md)。原始讨论与现行开发约定产生歧义时，按共享契约列出具体冲突交由对应负责人核实。
