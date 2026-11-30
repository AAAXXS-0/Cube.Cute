# 学习笔记编辑器

可独立运行的所见即所得 Markdown 编辑器。浏览器演示包含一份二分查找示例，支持多份本地草稿、新建、导入和下载 `.md`。

## 运行

Windows 下双击 `start.cmd`。脚本会安装缺少的依赖、构建编辑器并打开本机页面。服务已启动时会打开同一个地址。关闭启动服务的脚本窗口可停止服务。

也可以使用 Node.js 22.18 或更新版本，在本目录执行。

```sh
npm ci
npm start
```

在同一页面写笔记和配置模型。[打开编辑器](http://127.0.0.1:4178/)

编辑器顶栏的「开发诊断」在新标签页打开。回到编辑器触发补全、整理或绘图，诊断页会更新执行状态、输入等待、执行耗时、上游耗时和 HTTP 状态。补全行还会显示发送的思考设置，以及服务商有返回时的思考 token。记录仅保存元数据，保留在当前浏览器。 [开发诊断](http://127.0.0.1:4178/dev.html)

需要热更新时，先停止当前服务，再运行 `npm run dev`。它使用同一个地址和浏览器草稿。旧版 `5178` 下的草稿可临时用 `npm run dev -- --port 5178` 打开，再下载为 `.md` 导入日常页面。

## 体验编辑流程

- **新建笔记**　点右上角「新建 .md」开始一份空白草稿。用「本地笔记」下拉框切回之前的草稿。点「下载 .md」保存实际文件，文件名优先使用笔记的一级标题。
- **多标签页保存**　草稿按篇保存在当前浏览器。两页同时改同一篇时，后保存的改动会出现在「本地笔记」下拉框中，名称带「并行副本」。
- **实时编辑**　在可视编辑里直接输入。可用工具栏设置标题、列表、加粗和代码块，也可以输入 `# ` 或 `- ` 触发 Markdown 快捷格式。在 `Markdown` 标签可以直接查看和修改源码。
- **笔记目录**　可视编辑工具栏下方的「目录」会从正文标题生成章节列表。选中某个标题即可滚动到该章节，写作光标保留原位。
- **文内引用**　在句尾输入 `@` 看附近的原句，或用 `@关键词` 搜整篇。选中文字后，也可以点浮动工具条的 `@` 打开引用。「从正文选择」支持圈取同一段内的具体文字。点 `@二分查找每轮...` 这样的引用短标签可预览、跳转和返回。引用随 Markdown 一起保存，外部阅读器能否跳转取决于它对 HTML 锚点的支持。
- **行内补全**　输入「例如」或「复盘：」后停顿，会在光标旁显示本地建议。按 `Tab` 采纳续写，按 `Esc` 忽略。配置模型后，段中补全会参考当前小节、光标前后的文字。没有上文建议时，可按 `Alt+Enter` 主动请求续写。
- **前序文本检查**　在可视编辑输入 `1/x 的导数、2/x 的积分和 3/x 的极限。例如`。看到「上文有 3 处建议」后按 `Alt+Enter`。用 `Tab` 移动焦点，按 `Enter` 逐条采纳或忽略，按 `Esc` 回到正文，再按 `Tab` 采纳光标后的灰色续写。检查使用本地规则，识别光标前本段及上一段数学语境里的简单分数，也会提示行内公式命令前疑似多余的反斜杠。采纳后的续写随正文一起检查。
- **模型检查**　启用模型后，暂时停笔会检查光标附近的小范围文字，模型可建议公式排版或修复、加粗重点、段后插入流程图。后续检查优先处理新写或改过的句子，旧句子可用作上下文。点击「前序文本检查」可查看建议并主动触发检查。开发诊断提供「前序文本检查」筛选项。
- **数学公式**　点编辑区右上角「数学符号」，搜索「无穷」「分数」或「矩阵」可插入符号或公式模板。在可视编辑里，输入「分数：」「积分：」「根号：」「求和：」「极限：」或「矩阵：」后也能按 `Tab` 采纳。行内公式写作 `$...$`，独立公式用两行 `$$` 包住 LaTeX。接入模型后，行内补全也能把模型返回的 `$...$` 渲染成公式。[KaTeX 支持的函数和符号](https://katex.org/docs/supported)
- **键盘找数学符号**　在可视编辑直接输 `#M`，可以翻完整列表，也可以接着输「积分」「角标」或 `sqrt` 筛选。`↑` `↓` 选择，`Enter` 确认。模板字段和矩阵单元格内可以再次输入 `#M`，`Tab` 换字段，`Enter` 确认当前层，`Esc` 返回上一层。点击已有行内公式，或选中后按 `Enter`，可再次编辑。打开公式卡片后，外部点击会保留草稿，卡片内可保存或明确取消。
- **在公式上编辑**　打开已有行内公式后，可直接在算式中定位修改。切到「表达式」可以继续编辑同一份 LaTeX。可视公式也能用 `#M` 插入符号或模板，矩阵支持用 `Tab` 换格。
- **段落排版**　试写「标题：实验记录」「1）读取输入」和 `print("完成")`。打开「前序文本检查」，点击「整理标题、列表和代码块」，查看高亮的增删后再应用。选中文字时，整理范围是选区所在的完整 Markdown 块。光标未选中文字时整理整篇笔记。
- **全文格式整理**　点写作助手的「全文格式整理」，选择是否为本次启用模型思考，再点「生成整理预览」。使用当前主模型根据整篇笔记建议章节和标题层级。使用本地规则时整理已有的章节标记和格式。点击「展开预览」在正文区域切换原文和整理后的版式，用上下箭头定位改动，也可查看源码差异。单次支持 50,000 字符和 500 个 Markdown 块。
- **流程图**　写下「先读取题目，再比较结果，最后提交。」另起一段输入「以下是流程图例：」并回车。也可以选中文字后点击「生成流程图」，或在面板填写流程。按图块标题可展开或收起，点「查看代码」可以编辑。编辑区顶栏的「全部收起流程图」作用于当前笔记，每篇本地笔记分别保存折叠状态。代码暂时出错时，预览会淡显该块上一张有效图。

本地规则识别常见中文标题、列表、待办、Python/JavaScript/TypeScript 代码，以及明确的顺序和简单分支。可视编辑按 CommonMark/GFM 解析及序列化，源码里的排版细节可能随可视编辑规范化。

## 配置模型

点右上角「模型接入」→「新增连接」，填写服务地址、模型 ID 和 API Key。支持 Chat Completions 的基础地址或完整接口地址，API Key 可按服务商要求填写。先点「测试连接」，再点「保存并启用」。连接保存在本机，当前页立即生效。可从「当前连接」切换已保存的模型或回到本地规则。

「补全专用模型」可填同一服务地址下响应更快的模型 ID，留空则使用上方模型。「补全思考模式」默认按服务地址和模型匹配已知的关闭参数。自定义网关可手动选服务支持的参数，或选择「沿用服务默认」。这些设置用于行内补全和「测试连接」，整理和绘图使用主模型。 [DeepSeek 思考设置](https://api-docs.deepseek.com/guides/thinking_mode/) · [OpenRouter 思考设置](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens) · [通义千问思考设置](https://www.alibabacloud.com/help/en/model-studio/deep-thinking.md) · [OpenAI 思考选项](https://developers.openai.com/api/docs/guides/reasoning?api-mode=chat)

已有 `.env.local` 配置会显示为「环境变量连接」。页面新增的连接单独保存在编辑器目录下，供下次启动使用。

```dotenv
MARKDOWN_AI_CHAT_URL=https://your-provider.example/v1/chat/completions
MARKDOWN_AI_MODEL=your-model-name
MARKDOWN_AI_API_KEY=
MARKDOWN_AI_COMPLETION_MODEL=
MARKDOWN_AI_COMPLETION_REASONING=auto
```

本机使用 Ollama 时，接口地址可填 `http://localhost:11434/v1/chat/completions`，模型名填 `ollama list` 中对应的名称，API Key 留空。[Ollama 兼容接口文档](https://docs.ollama.com/api/openai-compatibility#local-server-usage)

## 嵌入学习应用

将 `src/editor.ts` 作为入口。宿主传入初始 Markdown 和保存回调，负责笔记身份及持久化。

```ts
import { mountStudyMarkdownEditor } from './src/editor.ts'

const editor = await mountStudyMarkdownEditor(container, {
  markdown: initialMarkdown,
  onChange: saveMarkdown,
})

const currentMarkdown = editor.getMarkdown()
await editor.destroy()
```

`setMarkdown()` 可载入一份笔记。切换到另一份笔记时，传 `{ resetHistory: true }` 可开启独立的撤销历史。需要接入宿主服务时，传入实现 `complete`、`format`、`diagram` 的 `assistant`。也可以从 `src/assistant.ts` 引入 `createHttpMarkdownAssistant(endpoint)` 复用 HTTP 客户端。该接口接收 `AssistantRequest` JSON，返回 `{ result: string | null }`。`complete` 可接收光标后文 `suffix` 和小节标题 `heading`，返回可插入光标处的单行文字，可以包含 `$...$` 公式。

宿主可以在 `onChange` 和 `onMermaidFoldChange` 时调用 `getMermaidFolds()`，把流程图折叠状态保存到对应笔记。挂载或调用 `setMarkdown()` 时传入该笔记的 `mermaidFolds` 即可恢复。

## 验证与构建

每次更新功能时在 [更新日志](CHANGELOG.md) 记录改动和体验步骤。这个编辑器在本目录使用独立的 Git 仓库。

```sh
npm test
npx playwright install chromium
npm run test:browser
npm run build
npm run preview
```

若已安装 Edge，可将 `STUDY_MARKDOWN_BROWSER_CHANNEL` 设为 `msedge` 后运行浏览器测试。`dist/` 可由静态站点托管并使用本地规则。

## 社区项目

- **MikeDown**（MIT）提供网页组件和框架适配，已有可视编辑、Markdown 保存时规范化、KaTeX 和 Mermaid。其 AI 建议在停顿时显示，`Tab` 可接受，嵌入时由宿主提供模型回调。适合验证整套组件接入，学习场景中的自然语言画图可接宿主动作。[项目和功能说明](https://github.com/mikejoseph23/mikedown) · [行内 AI 操作](https://marketplace.visualstudio.com/items?itemName=interapp.mikedown-editor)
- **Markra** 有网页和桌面版本，提供可视 Markdown、文件工作区、KaTeX、Mermaid 和多模型写作助手。项目采用 AGPL-3.0。[项目和许可证](https://github.com/markrahq/markra)

当前演示复用 Milkdown Crepe 的编辑、公式和代码块，Mermaid 负责图表，Prettier 负责格式规范化。[Milkdown Crepe](https://milkdown.dev/docs/api/crepe) · [Mermaid](https://mermaid.js.org/config/usage) · [Prettier](https://prettier.io/docs/browser)

补全上下文、差异分组及数学符号搜索改编自 [Baram v0.8.0](https://github.com/sayinel/baram/tree/v0.8.0)，按 [Apache-2.0](public/licenses/Baram-LICENSE.txt) 使用。[Baram 署名](public/licenses/Baram-NOTICE.txt) · [fast-diff 许可证](public/licenses/fast-diff-LICENSE.txt)

可视公式输入使用 MathLive 0.111.4。[MathLive 许可证](public/licenses/MathLive-LICENSE.txt)
