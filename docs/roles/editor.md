# 学习辅助 Harness · Markdown 编辑器组件开发交接

你负责 `markdown-editor` 分支的 `study-markdown-editor` 嵌入式组件改造（E1–E3），让它作为黑板工作台（`<StudyEditorSlot>`）和计时自测的键盘主力输入内核，解决无手写设备时的数学公式、推导和流程图输入。开工前查看[三人开发进度](../development/07-progress.md)，按[09 · Markdown 编辑器组件契约与改造任务书](../development/09-markdown-editor.md)施工。

## 从这里开工

1. 读 `markdown-editor` 分支根目录的 `AGENTS.md` 与 `README.md`。
2. 打开[09 · Markdown 编辑器组件契约与改造任务书](../development/09-markdown-editor.md)，核对 `StudyMarkdownEditorOptions`、`renderStudyMarkdownStatic` 与 E1–E3 任务清单。
3. 参照[黑板工作台设计稿](../design/workbench-blackboard-draft.md)理解卡片缩放、单实例激活与教学红线背景。
4. 在本地完成改造并跑绿 `npm test`、`npm run test:browser` 与 `npm run build`。

## 直接交给开发 Agent

> 读 `markdown-editor` 分支的 `AGENTS.md` 和 `Cube.Cute-docs/docs/development/09-markdown-editor.md`（必要时参考 `docs/design/workbench-blackboard-draft.md`）。在 `markdown-editor` 分支按 E1–E3 改造 `study-markdown-editor`：实现 `mode: 'standalone' | 'card' | 'exam'`、拆分公式快捷键与 AI 续写/审查开关、支持 `popupContainer` 防黑板缩放漂移、导出 `renderStudyMarkdownStatic` 供多卡黑板静态渲染，以及外部 `@` 引用、原文高亮与 `Ctrl+Shift+Enter` 钩子。保持 `standalone` 演示页零回归，提交前跑通 `npm test`、`npm run test:browser` 和 `npm run build`。

## 设计与关联文档

[黑板工作台设计稿](../design/workbench-blackboard-draft.md) · [前端开发任务书](../development/02-frontend.md) · [共用开发契约](../development/01-contract.md)
