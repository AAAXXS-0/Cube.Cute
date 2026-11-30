import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fencedCode, formatMarkdown, inferFlowchart, localCompletion, normalizeLooseMarkdown } from '../src/assistant.ts'
import { parseDocumentFormatEdits, type DocumentFormatRequest } from '../src/document-format.ts'
import { requestModel } from '../server/model-assistant.ts'
import { createModelConnectionStore } from '../server/model-connections.ts'

test('formats informal Chinese Markdown without changing existing fenced code', async () => {
  const originalBlock = fencedCode('text', '标题：原样保留\n1）原样保留\nprint("原样保留")')
  const draft = `标题：实验记录\r\n\r\n1）读取输入\n2）检查输出\n\nPython 代码：\nprint("完成")\n\n${originalBlock}\n`
  const formatted = await formatMarkdown(draft)
  assert.match(formatted, /^## 实验记录/m)
  assert.match(formatted, /^1\. 读取输入\n2\. 检查输出/m)
  assert.ok(formatted.includes(fencedCode('python', 'print("完成")')))
  assert.ok(formatted.includes(originalBlock))
  assert.equal(await formatMarkdown(formatted), formatted)
})

test('leaves nested Markdown, quotations and indented code in context', () => {
  const markdown = '- 外层\n  - 内层\n\n> 标题：引语\n\n    print("缩进代码")'
  assert.equal(normalizeLooseMarkdown(markdown), markdown)
  const nestedFence = '- ```text\n  标题：不处理\n  ```\n\n标题：正常处理'
  assert.equal(normalizeLooseMarkdown(nestedFence), '- ```text\n  标题：不处理\n  ```\n\n## 正常处理')
})

test('uses a declared code language and keeps decimal numbers as prose', async () => {
  const formatted = await formatMarkdown('1.读取题目\n2.5 秒后结束\n\nSQL 代码：\nSELECT * FROM notes\nWHERE id = 2;')
  assert.match(formatted, /1\. 读取题目/)
  assert.match(formatted, /2\.5 秒后结束/)
  assert.ok(formatted.includes(fencedCode('sql', 'SELECT * FROM notes\nWHERE id = 2;')))
})

test('generates sequential and explicit branching flowcharts', () => {
  const linear = inferFlowchart('先打开笔记，再比较结果，最后提交。')
  assert.ok(linear?.includes('N2 --> N3["提交"]'))
  const branch = inferFlowchart('先检查输入。如果有权限，就保存；否则，提示登录。最后记录结果。')
  assert.ok(branch?.includes('N1 --> D{"有权限？"}'))
  assert.ok(branch?.includes('D -->|是| N2["保存"]'))
  assert.ok(branch?.includes('D -->|否| N3["提示登录"]'))
  assert.ok(branch?.includes('N3 --> N4'))
  assert.equal(inferFlowchart('只有一个步骤'), null)
})

test('offers completion only for supported local cues', () => {
  assert.equal(localCompletion({ prefix: '例如', context: '读取题目\n记录结果' }), '，可以先读取题目，再记录结果。')
  assert.equal(localCompletion({ prefix: '一行普通内容', context: '' }), null)
  assert.equal(localCompletion({ prefix: '复盘：', context: '', suffix: '已有内容' }), null)
})

test('offers integral, fraction and matrix templates as inline LaTeX', () => {
  assert.equal(localCompletion({ prefix: '分数：', context: '' }), '$\\frac{a}{b}$')
  assert.equal(localCompletion({ prefix: '分式：', context: '', suffix: '，然后化简' }), '$\\frac{a}{b}$')
  assert.equal(localCompletion({ prefix: '不定积分：', context: '' }), '$\\int f(x)\\,\\mathrm{d}x$')
  assert.equal(localCompletion({ prefix: '矩阵：', context: '' }), '$\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}$')
})

test('preserves inline and display LaTeX when formatting Markdown', async () => {
  const math = '积分为 $\\int_0^1 x\\,\\mathrm{d}x$。\n\n$$\n\\frac{1}{2}\n$$\n'
  assert.equal(await formatMarkdown(math), math)
})

test('sends the server-side model a continuation request and rejects truncated replies', async (context) => {
  const settings = { url: 'https://model.example.invalid/chat/completions', model: 'test-model', key: 'test-key' }
  const formula = String.raw`$\frac{a}{b}$`
  const fetchMock = context.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, config?: RequestInit) => {
    assert.equal(url, settings.url)
    assert.equal(new Headers(config?.headers).get('Authorization'), 'Bearer test-key')
    const request = JSON.parse(String(config?.body))
    assert.equal(request.model, settings.model)
    assert.ok(request.messages[0].content.includes(formula))
    assert.equal(request.messages[1].content, [
      '<heading>公式练习</heading>',
      `<context>前文 ${formula}</context>`,
      '<prefix>光标前的文字</prefix>',
      '<suffix>已有后文</suffix>',
    ].join('\n'))
    return Response.json({ choices: [{ message: { content: ' 继续写' }, finish_reason: 'stop' }] })
  })
  const input = { action: 'complete', prefix: '光标前的文字', suffix: '已有后文', context: `前文 ${formula}`, heading: '公式练习' } as const
  assert.equal(await requestModel(settings, input, new AbortController().signal), ' 继续写')
  fetchMock.mock.mockImplementationOnce(async () => Response.json({ choices: [{ finish_reason: 'length', message: { content: '半句话' } }] }))
  await assert.rejects(() => requestModel(settings, input, new AbortController().signal), /不完整/)
})

test('requests thinking off for Qwen3.8 Flash on Model Studio workspace endpoints', async (context) => {
  const settings = {
    url: 'https://ws-fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen3.8-flash',
    completionReasoning: 'auto' as const,
  }
  context.mock.method(globalThis, 'fetch', async (_url: RequestInfo | URL, config?: RequestInit) => {
    const request = JSON.parse(String(config?.body))
    assert.equal(request.model, 'qwen3.8-flash')
    assert.equal(request.reasoning_effort, 'none')
    return Response.json({
      choices: [{ message: { content: ' 示例' }, finish_reason: 'stop' }],
      usage: { completion_tokens_details: { reasoning_tokens: 12 } },
    })
  })
  await requestModel(settings, { action: 'complete', prefix: '写一个', context: '' }, new AbortController().signal, (metrics) => {
    assert.equal(metrics.reasoning, 'reasoning-effort-none')
    assert.equal(metrics.reasoningTokens, 12)
  })
})

test('sends prior text review to the configured completion model with raw LaTeX in context', async (context) => {
  const settings = {
    url: 'https://ws-fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'main-model',
    completionModel: 'qwen3.8-flash',
    completionReasoning: 'auto' as const,
  }
  const formula = String.raw`$\int x\,dx$`
  const paragraphs: string[] = []
  context.mock.method(globalThis, 'fetch', async (_url: RequestInfo | URL, config?: RequestInit) => {
    const request = JSON.parse(String(config?.body))
    assert.equal(request.model, settings.completionModel)
    assert.equal(request.reasoning_effort, 'none')
    assert.equal(request.max_tokens, 1400)
    assert.match(request.messages[0].content, /blockId/)
    paragraphs.push(request.messages[1].content)
    return Response.json({ choices: [{ message: { content: '[]' }, finish_reason: 'stop' }] })
  })
  const block = { id: 1, text: `积分 ${formula}`, target: true, diagram: false }
  const signal = new AbortController().signal
  assert.equal(await requestModel(settings, { action: 'review', blocks: [block] }, signal), '[]')
  assert.equal(await requestModel(settings, {
    action: 'review', blocks: [{ ...block, targets: [{ from: 3, to: block.text.length }] }],
  }, signal), '[]')
  assert.deepEqual(paragraphs, [
    `<paragraph id="1" target="true" diagram="false">\n积分 ${formula}\n</paragraph>`,
    `<paragraph id="1" target="true" diagram="false">\n积分 <check>${formula}</check>\n</paragraph>`,
  ])
})

test('organizes the full document on the main model with per-run Qwen thinking settings', async (context) => {
  const settings = {
    url: 'https://ws-fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions',
    model: 'qwen3.8-flash',
    completionModel: 'short-model',
    completionReasoning: 'provider' as const,
  }
  const blocks: DocumentFormatRequest['blocks'] = [
    { id: 1, kind: 'heading', markdown: '# 笔记', headingLevel: 1, canMakeHeading: false },
    { id: 2, kind: 'paragraph', markdown: '最后一段也需要上下文。', canMakeHeading: true },
  ]
  const response = [{ kind: 'heading-before', blockId: 2, level: 2, title: '总结' }]
  const payloads: { model: string; reasoning_effort: string; messages: { content: string }[] }[] = []
  context.mock.method(globalThis, 'fetch', async (_url: RequestInfo | URL, config?: RequestInit) => {
    payloads.push(JSON.parse(String(config?.body)))
    return Response.json({ choices: [{ message: { content: JSON.stringify(response) }, finish_reason: 'stop' }] })
  })
  const signal = new AbortController().signal
  const result = await requestModel(settings, { action: 'organize', blocks, thinking: true }, signal, (metrics) => {
    assert.equal(metrics.reasoning, 'reasoning-effort-low')
  })
  await requestModel(settings, { action: 'organize', blocks, thinking: false }, signal)
  assert.deepEqual(parseDocumentFormatEdits(result), response)
  assert.deepEqual(payloads.map((payload) => payload.model), [settings.model, settings.model])
  assert.deepEqual(payloads.map((payload) => payload.reasoning_effort), ['low', 'none'])
  assert.deepEqual(JSON.parse(payloads[0].messages[1].content), blocks)
  assert.throws(() => parseDocumentFormatEdits(JSON.stringify([...response, ...response])), /位置或层级无效/)
})

test('reopens stored model connections and retains the API key when editing', (context) => {
  const directory = mkdtempSync(fileURLToPath(new URL('../node_modules/.study-model-connections-', import.meta.url)))
  const file = join(directory, 'connections.json')
  context.after(() => {
    rmSync(file, { force: true })
    rmdirSync(directory)
  })
  const legacy = { url: 'http://127.0.0.1:11434/v1/chat/completions', model: 'legacy' }
  const store = createModelConnectionStore(file, legacy)
  assert.equal(store.current()?.model, 'legacy')

  const draft = { name: 'Local test', model: 'test-model', url: 'http://127.0.0.1:11434/v1/', key: 'fixture-key' }
  const created = store.save(draft)
  const id = created.activeId!
  assert.doesNotMatch(JSON.stringify(created), /fixture-key/)
  assert.equal(store.current()?.url, legacy.url)

  const reopened = createModelConnectionStore(file, legacy)
  reopened.save({ ...draft, id, name: 'Renamed', key: undefined })
  assert.equal(reopened.current()?.key, 'fixture-key')
  assert.equal(reopened.list().connections.find((connection) => connection.id === id)?.name, 'Renamed')
  reopened.activate(null)
  assert.equal(createModelConnectionStore(file, legacy).current(), undefined)
  assert.equal(reopened.current(id)?.model, 'test-model')
})
