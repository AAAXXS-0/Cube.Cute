# 09 · Markdown 编辑器组件契约与改造任务书

本页定义 `study-markdown-editor`（`markdown-editor` 分支）融入主应用黑板工作台与计时自测的**嵌入式组件契约**、**E1–E3 改造任务**与验收标准。

编辑器在主系统中的定位是**纯前端独立组件包（第 4 个包）**，承接黑板卡片中的 `<StudyEditorSlot>` 与计时自测答题框，解决电脑端不接外设时顺滑输入数学公式、推导和流程图的核心需求。它不直接连接数据库、不持有第二套模型凭据、不运行独立的 AI 理解审查。

## 跨端交接边界

| 关联方 | 交接内容 | 明确不做 |
| --- | --- | --- |
| 主前端（`web/`） | 通过 `mountStudyMarkdownEditor` 与 `renderStudyMarkdownStatic` 接入黑板卡片（`mode: 'card'`）和自测答题框（`mode: 'exam'`）。 | 不在主前端里重复实现公式模板或 Mermaid 折叠；不在黑板里同时挂载多个活编辑器实例。 |
| 应用后端（`server/`） | 可选提供薄代理 `POST /api/v1/editor/assist`（仅限 `format` / `diagram` 写作辅助，走应用统一模型配置；持有自测锁时直接返回 `409 EXAM_LOCKED`）。 | 不再单独部署 `study-markdown-editor/server/`，不维护第二套 API Key 或独立草稿库。 |
| 教学端（`teaching/`） | 遵守教学红线：学习模式默认禁用内容/推导续写与编辑器自带审查；通过 `highlights` 消费 Teacher 反馈的 `anchor_quote`。 | 编辑器不生成反馈、掌握证据或教学建议。 |

## `<StudyEditorSlot>` 嵌入式 TypeScript 接口契约

改造须保持对现有独立预览页（`mode: 'standalone'`）向后兼容。`src/editor.ts` 对外导出以下完整接口（所有新增选项均带安全默认值）：

```ts
export type EditorMode = 'standalone' | 'card' | 'exam'

export interface ExternalReferenceCandidate {
  id: string
  label: string           // 例如 "@#1 教材：缓存与 TTL"
  preview: string         // 悬停或列表摘要
  ref: {
    kind: 'source' | 'node' | 'route' | 'record' | 'exam_item' | 'board'
    id: string
    revision: number
    locator?: Record<string, unknown>
  }
}

export interface EditorHighlight {
  id: string              // 对应 feedback_ref 或提示 ID
  quote: string           // Teacher 反馈的 anchor_quote
  severity: 'low' | 'medium' | 'high'
  category?: 'supplement' | 'misunderstanding' | 'error' | 'insufficient_basis'
  resolved?: boolean
}

export interface StudyMarkdownEditorOptions {
  // 既有字段（保持兼容）
  markdown?: string
  mermaidFolds?: readonly string[]
  assistant?: MarkdownAssistant
  onChange?: (markdown: string) => void
  onMermaidFoldChange?: () => void
  observeActivity?: ObserveActivity

  // 新增嵌入与模式开关
  mode?: EditorMode                       // 默认 'standalone'
  enableFormulaShortcuts?: boolean        // 默认 true：#M 符号速搜、MathLive、公式模板、本地 1/x 转 LaTeX
  enableProseCompletion?: boolean         // standalone 默认 true；card / exam 强制默认 false
  enableAutoReview?: boolean              // standalone 默认 true；card / exam 强制默认 false
  popupContainer?: HTMLElement            // 弹窗 Portal 容器（黑板缩放场景传 document.body）

  // 主系统联动钩子
  externalReferences?: (keyword: string) => Promise<readonly ExternalReferenceCandidate[]>
  onSelectExternalReference?: (candidate: ExternalReferenceCandidate) => void
  highlights?: readonly EditorHighlight[]
  onHighlightClick?: (highlightId: string) => void
  onFinishExpression?: (markdown: string) => void   // Ctrl+Shift+Enter 触发「这段写完了」
  onBlur?: (markdown: string) => void               // 失焦回调，供黑板切换回静态渲染
}

export interface StudyMarkdownEditor {
  getMarkdown(): string
  getMermaidFolds(): string[]
  setMarkdown(markdown: string, options?: { resetHistory?: boolean; mermaidFolds?: readonly string[] }): void
  setAssistant(assistant: MarkdownAssistant): void
  setHighlights(highlights: readonly EditorHighlight[]): void
  focus(): void
  destroy(): Promise<void>
}

export interface StaticMarkdownRenderOptions {
  mermaidFolds?: readonly string[]
  highlights?: readonly EditorHighlight[]
  onHighlightClick?: (highlightId: string) => void
}

export function renderStudyMarkdownStatic(
  markdown: string,
  options?: StaticMarkdownRenderOptions,
): Promise<HTMLElement>
```

## 三种外观与能力矩阵

| 能力 | `standalone`（独立演示） | `card`（黑板卡片） | `exam`（计时自测） |
| --- | --- | --- | --- |
| 右侧「写作助手」侧边栏、文档头栏、目录 | 显示 | **隐藏**（工具缩为极瘦顶部/浮动微工具条） | **隐藏**（仅留最简公式/格式微工具条） |
| `#M` 数学符号、MathLive 公式、公式模板、本地排版 | 开启 | **开启** | **开启（纯本地）** |
| 行内 AI 文本/推导续写（`enableProseCompletion`） | 默认开启 | **默认关闭**（教学红线） | **强制禁用** |
| 编辑器自带停笔模型审查（`enableAutoReview`） | 默认开启 | **默认关闭**（核查归 Teacher） | **强制禁用** |
| AI 排版整理 / AI 生成流程图（经宿主 `assistant`） | 可用 | 可选可用（走宿主后端代理） | **强制禁用** |
| `@` 引用、反馈高亮、`Ctrl+Shift+Enter` 触发写完 | 本地 `@` | 全部可用（支持外部 `@` 卡片/教材） | 仅本地编辑，不触发核查 |

## 改造任务清单（E1–E3）

### E1 · 外观模式解耦与能力开关（必改 1 & 2）

1. 在 `src/editor.ts` 实现 `mode: 'standalone' | 'card' | 'exam'`：
   - `card` 模式下不渲染 `<aside class="study-assistant-panel">`、隐藏「当前笔记」标题栏与目录，将 `#M` 数学符号、可视/源码切换、流程图折叠与排版入口收拢为极紧凑的卡片顶栏（避免占去卡片高度）。
   - `exam` 模式进一步隐藏一切 AI 助手入口，并在逻辑层硬拦截任何 `assistant.complete / review / organize / diagram` 网络调用（只允许本地规则与公式编辑）。
2. 将「纯本地公式/符号模板补全（`enableFormulaShortcuts`）」与「AI 文本续写（`enableProseCompletion`）」彻底拆分为两个独立开关；将停笔自动审查（`enableAutoReview`）独立为开关。确认在 `card` 模式下：
   - 输入 `#M`、输入「分数：」「矩阵：」按 `Tab`、使用 MathLive 编辑公式、本地 `1/x` 转 LaTeX **完全正常**；
   - 输入「例如」「复盘：」或停笔时**绝不触发** AI 续写正文与自带模型检查。

### E2 · 黑板缩放弹窗 Portal 与轻量静态渲染（必改 3）

1. 实现 `popupContainer?: HTMLElement`（默认 `root`）：将 `note-references.ts` 的 `@` 候选/预览/返回浮层、`#M` 数学符号搜索弹窗、以及公式编辑浮层挂载到 `popupContainer`，并基于视口坐标正确定位，确保宿主黑板画布施加 `transform: scale(0.5 ~ 2.0) translate(...)` 时弹窗不漂移、不被卡片 `overflow: hidden` 裁切。
2. 导出 `renderStudyMarkdownStatic(markdown, options)`：复用与可视编辑一致的 Markdown / KaTeX / Mermaid 渲染样式（含流程图折叠与高亮下划线），但不启动 Milkdown / ProseMirror / CodeMirror / MathLive。配合 `onBlur` 钩子，使黑板可以轻松承载 30 张以上卡片（失焦静态渲染、点击单实例激活，视觉零跳变）。
3. 清理构建导出：在 `package.json` 规范纯前端库导出入口（如 `exports` 指向嵌入内核与样式），确保宿主引入时不打包 `server/`、`src/demo.ts`、`src/draft-store.ts`、`src/model-settings.ts`。

### E3 · 主系统联动增强（加分项）

1. **外部 `@` 引用扩展**：在 `src/note-references.ts` 接入 `externalReferences` 与 `onSelectExternalReference`，允许用户在黑板 `#2` 卡片里输入 `@` 同时搜索本卡原句与宿主提供的黑板卡片（如 `@#1`）/ 教材摘录，选中后插入短标签并回调宿主登记结构化 `Ref`。
2. **反馈原文高亮与快捷键**：实现 `highlights` 初始化与 `setHighlights()` 动态更新，在可视编辑区用 ProseMirror Decoration 按 `anchor_quote` 为未解决反馈绘制分级下划线（`resolved: true` 收起样式），点击高亮触发 `onHighlightClick(id)` 联动黑板便利贴或右栏反馈；绑定 `Ctrl+Shift+Enter` 触发 `onFinishExpression(markdown)`。

## 独立验收标准（不依赖主应用即可跑通）

所有改动在 `markdown-editor` 分支独立验收并记录结果：

1. **既有测试全绿**：`npm test`、`npm run test:browser`、`npm run build` 全部通过，`standalone` 演示页无回归。
2. **模式与红线测试（新增单测 + Playwright 用例）**：
   - `mode: 'card'` 下右侧写作助手栏不可见，输入「分数：」按 `Tab` 与 `#M` 搜索公式正常，输入「例如」停顿后**无** AI 续写与自带审查调用。
   - `mode: 'exam'` 下所有 AI 按钮不可见，即使传入 mock `assistant` 也不会触发任何网络请求。
3. **黑板缩放与多卡性能测试（Playwright）**：
   - 在外层施加 `transform: scale(0.75) translate(80px, 60px)` 的容器内，传入 `popupContainer: document.body`，触发 `#M` 与 `@` 菜单，断言弹窗坐标落在光标附近且在可视视口内。
   - 同页渲染 20 张 `renderStudyMarkdownStatic` 卡片，点击切换 1 个活跃 `mountStudyMarkdownEditor` 实例，失焦回退静态渲染，公式与 Mermaid 块无丢失、无明显闪烁。
4. **联动钩子测试**：mock `externalReferences`、`highlights` / `setHighlights`、`onHighlightClick` 与 `Ctrl+Shift+Enter` 触发 `onFinishExpression`，均按契约返回正确参数。
