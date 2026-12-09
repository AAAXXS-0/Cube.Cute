# study-markdown-editor 开发工作区约定

本文件只约束 `markdown-editor` 分支的 `study-markdown-editor` 组件包。权威设计稿与契约位于 `Cube.Cute-docs/`（`main` 分支）。

## 范围与文档

- 改造只按 `Cube.Cute-docs/docs/development/09-markdown-editor.md`（E1–E3 任务与 `<StudyEditorSlot>` TypeScript 契约）执行；如需了解黑板画布与教学红线背景，查阅 `Cube.Cute-docs/docs/design/workbench-blackboard-draft.md`。
- 改动只落在 `study-markdown-editor` 仓库内，不修改主应用前端（`frontend`）、后端（`backend`）、教学包（`teaching`）或其他分支文件。
- 需要改契约或设计时先说明，由负责人决定是否在 `Cube.Cute-docs`（`main` 分支）更新。

## 教学红线与边界

- 保持独立演示页（`mode: 'standalone'`）向后兼容，不破坏既有本地演示体验。
- 严格区分「公式/符号/模板快捷键（`enableFormulaShortcuts`）」与「AI 文本/推导续写（`enableProseCompletion`）」：`card` 与 `exam` 模式下默认关闭 AI 文本续写与编辑器自带停笔审查（`enableAutoReview`）。
- `exam` 模式下必须硬拦截一切模型网络调用，仅保留纯本地 Markdown 与公式输入。
- 不将 `.env`、`.env.local`、`.env.model-connections.local.json`、`node_modules/`、`dist/` 或测试产物提交入库。

## 验证与交付

- 不得自行启动任何本地模型运行时（ollama、llama.cpp、vLLM 等）或下载模型文件；测试中模型助手一律使用本地规则或 mock `MarkdownAssistant`。
- 每次提交前必须跑通并通过以下验证：
  - `npm test`
  - `npm run test:browser`
  - `npm run build`
- 每次功能改动同步更新本目录的 `CHANGELOG.md`，并报告复跑命令与实测结果。
