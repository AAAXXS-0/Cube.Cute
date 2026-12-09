# 学习辅助 Harness · 开发文档

`docs` 分支集中维护产品设计、开发任务、接口约定、联调样例、验收和进度。三位负责人在各自现有的代码分支和工作目录继续开发。教学实现的代码分支是 `teaching`。

| 角色 | 入口 |
| --- | --- |
| 前端 | [前端开发交接](docs/roles/frontend.md) |
| 应用后端 | [应用后端开发交接](docs/roles/backend.md) |
| 产品与教学 | [产品与教学开发交接](docs/roles/teaching.md) |
| Markdown 编辑器组件 | [Markdown 编辑器组件开发交接](docs/roles/editor.md)（`markdown-editor` 分支） |

[开发进度](docs/development/07-progress.md) · [共用契约](docs/development/01-contract.md) · [完整验收](docs/development/05-acceptance.md) · [教学执行器与工具接入](docs/development/08-teaching-executor.md) · [Markdown 编辑器组件契约](docs/development/09-markdown-editor.md) · [设计索引](docs/design/design-index.md) · [AgentArts 部署说明（暂缓）](platform/agentarts-deployment.md)

文档和进度更新提交到 `docs`。实现、测试和运行所需的样例提交到对应代码分支。联调数据变更时，两边各更新自己的样例快照，并标注同一个契约版本。

## 目录

| 路径 | 内容 |
| --- | --- |
| `docs/development/` | 共同起步、共用契约、三份任务书、验收、工具契约、进度和教学执行器接入。联调样例在 `examples.json` 与 `fixtures/`。 |
| `docs/design/` | 产品大纲、设计稿和逐轮评审记录。 |
| `docs/roles/` | 三份角色交接说明，含可直接交给开发 Agent 的指令。 |
| `platform/` | 暂缓的 AgentArts 平台接线与部署。 |
| `AGENTS.md` · `AGENT.md` · `CONTRIBUTING.md` | 仓库约定、设计讨论约定和协作指南，各一份。 |

共用文档只保留一份。改动共用契约、进度或验收时只改 `docs/development/` 下的文件，三份角色说明不再各自复制。
