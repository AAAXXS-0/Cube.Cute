import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, type Page } from '@playwright/test'
import type { MathfieldElement } from 'mathlive'
import type { DocumentFormatRequest } from '../src/document-format.ts'
import type { ReviewBlock, ReviewSuggestion } from '../src/review-types.ts'

const visualTab = (page: Page) => page.getByRole('button', { name: '可视编辑', exact: true })
const sourceTab = (page: Page) => page.getByRole('button', { name: 'Markdown', exact: true })
const visual = (page: Page) => page.getByRole('textbox', { name: '可视笔记' })
const source = (page: Page) => page.getByRole('textbox', { name: 'Markdown 源码' })
const formatPane = (page: Page) => page.getByRole('region', { name: '正文整理预览' })

async function expandFormat(page: Page) {
  await page.getByRole('button', { name: '展开预览', exact: true }).click()
  return formatPane(page)
}

async function openDraft(page: Page, markdown: string) {
  await page.goto('/')
  await sourceTab(page).click()
  await source(page).fill(markdown)
}

async function openFormatting(page: Page) {
  await page.getByRole('button', { name: '前序文本检查' }).click()
  await page.getByRole('button', { name: '整理标题、列表和代码块' }).click()
}

test('edits inside the rendered document with Markdown input rules', async ({ page }) => {
  await page.goto('/')
  await expect(visual(page).getByRole('heading', { name: '二分查找学习笔记' })).toBeVisible()
  await expect(page.locator('.study-mermaid-preview svg')).toBeVisible()

  await sourceTab(page).click()
  await source(page).fill('')
  await visualTab(page).click()
  await page.keyboard.type('# ')
  await page.keyboard.insertText('实验笔记')
  await expect(visual(page).getByRole('heading', { name: '实验笔记', level: 1 })).toBeVisible()
  await sourceTab(page).click()
  await expect(source(page)).toHaveValue(/^# 实验笔记/)
})

test('文内引用：键入 @ 选原句，重开后预览并回跳', async ({ page }) => {
  await openDraft(page, '# 对数\n\n这是前一句。对数的定义域是正实数。后面还有一句。\n\n写完这个推导。')
  await visualTab(page).click()
  await visual(page).press('Control+End')
  await page.keyboard.insertText('@')
  const candidates = page.getByRole('listbox', { name: '引用候选' })
  await expect(candidates.getByRole('option').first()).toContainText('后面还有一句。')
  await page.keyboard.insertText('定义域')
  await expect(candidates.getByRole('option').first()).toContainText('对数的定义域是正实数。')
  await expect(candidates.getByText('这是前一句。', { exact: true })).toHaveCount(0)
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('继续写。')
  const label = '@对数的定义域...'
  const link = visual(page).getByRole('link', { name: label, exact: true })
  await expect(link.locator('..')).toHaveText('写完这个推导。' + label + '继续写。')
  const href = await link.getAttribute('href')
  expect(href).toMatch(/^#study-ref-[a-f0-9]{24}$/)
  await sourceTab(page).click()
  const markdown = await source(page).inputValue()
  expect(markdown).toContain('[' + label + '](' + href + ')继续写。')
  expect(markdown).toContain('<wbr id="' + href!.slice(1) + '">对数的定义域是正实数。')

  // Notes saved before the label change are upgraded when reopened.
  await source(page).fill(markdown.replace('[' + label + ']', '[@原句]'))
  await visualTab(page).click()
  await expect(link).toBeVisible()
  await page.reload()
  await link.click()
  const preview = page.getByRole('dialog', { name: '引用出处' })
  await expect(preview.locator('.study-reference-quote')).toHaveText('对数的定义域是正实数。')
  await preview.getByRole('button', { name: '跳到原文' }).click()
  await expect(visual(page).locator('.study-reference-highlight')).toHaveText('对数的定义域是正实数。')
  await page.getByRole('button', { name: '返回引用处' }).click()
  await expect(link).toBeFocused()
})

test('文内引用：鼠标选择部分原文、返回写入点并单步撤销', async ({ page }) => {
  await openDraft(page, '先考虑 **对数定义** 的范围。本句还有后文。\n\n在这里写总结。')
  await visualTab(page).click()
  await visual(page).press('Control+End')
  await expect(page.locator('.study-document-header').getByRole('button', { name: '插入引用', exact: true })).toHaveCount(0)
  const insert = page.locator('.milkdown-toolbar').getByRole('button', { name: '插入引用', exact: true })
  const pick = page.getByRole('option', { name: '从正文选择' })
  await page.keyboard.press('Shift+Home')
  await insert.click()
  await pick.click()
  await page.keyboard.press('Escape')
  await expect(visual(page)).toBeFocused()
  await page.keyboard.press('Shift+Home')
  await insert.click()
  await page.getByRole('searchbox', { name: '搜索笔记原文' }).fill('定义')
  await pick.click()
  const text = visual(page).getByText('对数定义', { exact: true })
  const bounds = (await text.boundingBox())!
  const midline = bounds.y + bounds.height / 2
  await page.mouse.move(bounds.x + 1, midline)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width - 1, midline, { steps: 8 })
  await page.mouse.up()
  await page.getByRole('button', { name: '引用这段' }).click()

  const link = visual(page).getByRole('link', { name: '@对数定义' })
  await expect(link.locator('..')).toHaveText('在这里写总结。@对数定义')
  await link.click()
  const preview = page.getByRole('dialog', { name: '引用出处' })
  await expect(preview.locator('strong')).toHaveText('对数定义')
  await preview.getByRole('button', { name: '关闭' }).click()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(link).toHaveCount(0)
  await expect(visual(page).locator('[data-reference-edge]')).toHaveCount(0)
})

test('文内引用：邮箱保留为文本，缺失出处时显示说明', async ({ page }) => {
  const missingId = 'study-ref-' + '0'.repeat(24)
  await openDraft(page, '一条已失效的链接 [@原句](#' + missingId + ')\n\n邮箱 ')
  await visualTab(page).click()
  await visual(page).press('Control+End')
  await page.keyboard.insertText('study@example.test')
  await expect(page.getByRole('listbox', { name: '引用候选' })).toBeHidden()
  await expect(visual(page)).toContainText('study@example.test')
  await visual(page).getByRole('link', { name: '@出处缺失' }).click()
  const preview = page.getByRole('dialog', { name: '引用出处' })
  await expect(preview).toContainText('找不到出处')
  await expect(preview.getByRole('button', { name: '跳到原文' })).toBeHidden()
})

test('accepts a ghost completion and lets the user dismiss the next one', async ({ page }) => {
  await openDraft(page, '读取题目。\n\n列出已知条件。\n')
  await visualTab(page).click()
  await visual(page).press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('例如')
  await expect(page.locator('.study-completion-ghost')).toContainText('可以先读取题目')
  await page.keyboard.press('Tab')
  await expect(page.locator('.study-completion-ghost')).toHaveCount(0)
  await expect(visual(page)).toContainText('例如，可以先读取题目，再列出已知条件。')

  await page.keyboard.press('Enter')
  await page.keyboard.insertText('复盘：')
  await expect(page.locator('.study-completion-ghost')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.study-completion-ghost')).toHaveCount(0)
  await sourceTab(page).click()
  await expect(source(page)).not.toHaveValue(/我在哪一步卡住了/)
})

test('reviews individual fractions independently of the continuation', async ({ page }) => {
  await openDraft(page, '')
  await visualTab(page).click()
  await page.keyboard.insertText('1/x 的导数、2/x 的积分和 3/x 的极限。例如')
  const hint = page.getByText('上文有 3 处建议', { exact: false })
  const ghost = visual(page).locator('.study-completion-ghost')
  const review = page.getByRole('region', { name: '前序文本检查' })
  const formulas = visual(page).locator('[data-type="math_inline"]')
  await expect(ghost).toContainText('可以用一个小例子')
  await expect(hint).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(formulas).toHaveCount(0)
  await expect(hint).toBeVisible()
  await page.keyboard.press('Control+z')
  await expect(ghost).toBeVisible()

  await page.keyboard.press('Alt+Enter')
  await expect(review.locator('.katex-html .mfrac')).toHaveCount(3)
  await expect(review.getByRole('button', { name: '采纳 1/x' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(review.getByRole('button', { name: '采纳 2/x' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(review.getByRole('button', { name: '忽略 2/x' })).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(review.getByRole('button', { name: '忽略 3/x' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(review).toBeHidden()
  await expect(visual(page)).toBeFocused()
  await expect(formulas).toHaveCount(1)
  await expect(ghost).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(visual(page)).toContainText('例如，可以用一个小例子')

  await page.keyboard.press('Control+z')
  await expect(visual(page)).not.toContainText('例如，可以用一个小例子')
  await expect(formulas).toHaveCount(1)
  await page.keyboard.press('Control+z')
  await expect(formulas).toHaveCount(0)
  await expect(page.getByText('上文有 1 处建议', { exact: false })).toBeVisible()
  await page.keyboard.press('Alt+Enter')
  await expect(review.getByRole('button', { name: '采纳 1/x' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(visual(page)).toBeFocused()
  await page.keyboard.press('Alt+Enter')
  await page.keyboard.press('Enter')
  await sourceTab(page).click()
  await expect(source(page)).toHaveValue(/\$\\frac\{1\}\{x\}\$ 的导数、2\/x 的积分和 3\/x 的极限/)
})

test('reviews extra LaTeX backslashes after accepting a continuation', async ({ page }) => {
  const original = String.raw`\\\int x^n dx = \\\frac{x^{n+1}}{n+1} + C`
  const repaired = String.raw`\int x^n dx = \frac{x^{n+1}}{n+1} + C`
  const matrix = String.raw`\begin{pmatrix}a&b\\\frac{1}{2}&d\end{pmatrix}`
  const prefix = '这个结果揭示了'
  await page.route('**/api/study-markdown-connections', (route) => route.fulfill({
    json: { activeId: 'fake', connections: [{ id: 'fake', name: '测试', url: 'https://example.com/v1', model: 'fake', hasKey: false }] },
  }))
  await page.route('**/api/study-markdown-assistant?*', (route) => route.fulfill({
    json: { result: route.request().postDataJSON().prefix === prefix
      ? `幂函数积分公式 $${original}$ 在 $n=-1$ 时的特殊情况`
      : null },
  }))
  await openDraft(page, `行内矩阵 $${matrix}$`)
  await visualTab(page).click()
  await visual(page).press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText(prefix)
  await page.keyboard.press('Alt+Enter')
  await expect(visual(page).locator('.study-completion-ghost')).toContainText('幂函数积分公式')
  await expect(page.getByText('上文有', { exact: false })).toHaveCount(0)
  await page.keyboard.press('Tab')
  await page.keyboard.insertText('，接着讨论。')
  await expect(page.getByText('上文有 1 处建议', { exact: false })).toBeVisible()

  await page.keyboard.press('Alt+Enter')
  const review = page.getByRole('region', { name: '前序文本检查' })
  await expect(review.locator('code')).toHaveText(original)
  await expect(review.getByText('疑似多余反斜杠', { exact: false })).toBeVisible()
  await expect(review.locator('.katex-html .mfrac')).toBeVisible()
  await review.getByRole('button', { name: '采纳 公式修复' }).click()
  await sourceTab(page).click()
  const markdown = await source(page).inputValue()
  expect(markdown).toContain(`$${repaired}$ 在 $n=-1$ 时的特殊情况，接着讨论。`)
  expect(markdown).toContain(`$${matrix}$`)
})

test('reviews accepted model text and applies formula, emphasis and diagram suggestions independently', async ({ page }) => {
  const flow = '先读取题目。条件充足时直接计算，否则先补充条件。'
  const later = '第二个结论需要独立验证'
  const reviewInputs: ReviewBlock[][] = []
  await page.route('**/api/study-markdown-connections', (route) => route.fulfill({
    json: { activeId: 'fake', connections: [{ id: 'fake', name: '测试', url: 'https://example.com/v1', model: 'fake', hasKey: false }] },
  }))
  await page.route('**/api/study-markdown-assistant?*', (route) => {
    const input = route.request().postDataJSON()
    if (input.action === 'complete') {
      return route.fulfill({ json: { result: input.prefix === '输入必须有序。' ? flow : null } })
    }
    const blocks: ReviewBlock[] = input.blocks
    reviewInputs.push(blocks)
    const suggestions: ReviewSuggestion[] = []
    for (const block of blocks.filter(({ target }) => target)) {
      if (block.text.includes('sqrt(1+x^2)')) {
        suggestions.push({ blockId: block.id, kind: 'formula', original: 'sqrt(1+x^2)', replacement: String.raw`\sqrt{1+x^2}`, reason: '根号表达式适合排成行内公式' })
      }
      if (block.text.includes('输入必须有序')) {
        suggestions.push({ blockId: block.id, kind: 'emphasis', original: '输入必须有序', reason: '这是适用条件' })
      }
      if (block.text.includes(flow) && block.diagram) {
        suggestions.push({
          blockId: block.id, kind: 'diagram', original: flow, reason: '把两个条件分支画出来',
          replacement: 'flowchart TD\nA["读取题目"] --> B{"条件充足"}\nB -->|是| C["计算"]\nB -->|否| D["补充条件"]',
        })
      }
      if (block.text.includes(later)) {
        suggestions.push({ blockId: block.id, kind: 'emphasis', original: later, reason: '提醒读者验证结论' })
      }
    }
    return route.fulfill({ json: { result: JSON.stringify(suggestions) } })
  })

  await openDraft(page, '平方根写作 sqrt(1+x^2)。')
  await visualTab(page).click()
  await visual(page).press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('输入必须有序。')
  await expect(visual(page).locator('.study-completion-ghost')).toContainText(flow)
  await page.keyboard.press('Tab')
  await expect(page.getByText('上文有 3 处建议', { exact: false })).toBeVisible()
  expect(reviewInputs.at(-1)?.[1]?.text).toContain(flow)

  await page.keyboard.press('Alt+Enter')
  const review = page.getByRole('region', { name: '前序文本检查' })
  await expect(review.locator('.katex-html .sqrt')).toBeVisible()
  await expect(review.locator('.study-preceding-comparison strong')).toHaveText('输入必须有序')
  await expect(review.getByRole('img', { name: '建议的流程图' }).locator('svg')).toBeVisible()
  await review.getByRole('button', { name: '采纳 流程图' }).click()
  await expect(visual(page).locator('.study-mermaid-preview svg')).toBeVisible()
  await review.getByRole('button', { name: '忽略 重点强调' }).click()
  await review.getByRole('button', { name: '采纳 sqrt(1+x^2)' }).click()
  await expect(review).toBeHidden()
  await expect(visual(page)).toBeFocused()

  await page.keyboard.insertText(`${later}。`)
  await expect(page.getByText('上文有 1 处建议', { exact: false })).toBeVisible()
  await page.keyboard.press('Alt+Enter')
  await expect(review.locator('.study-preceding-comparison strong')).toHaveText(later)
  await review.getByRole('button', { name: '采纳 重点强调' }).click()
  await sourceTab(page).click()
  const markdown = await source(page).inputValue()
  expect(markdown).toContain(String.raw`$\sqrt{1+x^2}$`)
  expect(markdown).toContain(`${flow}**${later}**。`)
  expect(markdown).toContain('```mermaid\nflowchart TD')
  expect(markdown).not.toContain('**输入必须有序**')
})

test('drops stale model review results and rejects ambiguous matches', async ({ page }) => {
  let releaseOld!: () => void
  const delayed = new Promise<void>((resolve) => { releaseOld = resolve })
  let startedOld!: () => void
  const oldRequest = new Promise<void>((resolve) => { startedOld = resolve })
  await page.route('**/api/study-markdown-connections', (route) => route.fulfill({
    json: { activeId: 'fake', connections: [{ id: 'fake', name: '测试', url: 'https://example.com/v1', model: 'fake', hasKey: false }] },
  }))
  await page.route('**/api/study-markdown-assistant?*', async (route) => {
    const input = route.request().postDataJSON()
    if (input.action !== 'review') return route.fulfill({ json: { result: null } })
    if (input.blocks[0].text.includes('旧结论')) {
      startedOld()
      await delayed
      return route.fulfill({ json: { result: JSON.stringify([
        { blockId: 1, kind: 'emphasis', original: '旧结论', reason: '等待中的旧建议' },
      ]) } }).catch(() => {})
    }
    return route.fulfill({ json: { result: JSON.stringify([
      { blockId: 1, kind: 'emphasis', original: '重复', reason: '这两个位置有歧义' },
      { blockId: 1, kind: 'emphasis', original: '新结论', reason: '这是现在的结论' },
    ]) } })
  })
  await openDraft(page, '')
  await visualTab(page).click()
  await page.keyboard.insertText('旧结论。')
  await oldRequest
  try {
    await page.keyboard.press('Control+a')
    await page.keyboard.insertText('重复，重复。新结论。')
  } finally {
    releaseOld()
  }
  await expect(page.getByText('上文有 1 处建议', { exact: false })).toBeVisible()
  await page.keyboard.press('Alt+Enter')
  const review = page.getByRole('region', { name: '前序文本检查' })
  await expect(review.locator('.study-preceding-comparison strong')).toHaveText('新结论')
  await review.getByRole('button', { name: '采纳 重点强调' }).click()
  await sourceTab(page).click()
  await expect(source(page)).toHaveValue(/^重复，重复。\*\*新结论\*\*。\n?$/)
})

test('reviews and applies formatting from the visual editor', async ({ page }) => {
  const draft = '标题：实验\n\n1）读取输入\n2）查看结果\n\nprint("完成")\n'
  await openDraft(page, draft)
  await visualTab(page).click()
  await openFormatting(page)
  await expect(visual(page)).toContainText('标题：实验')
  const preview = await expandFormat(page)
  await expect(preview.getByRole('heading', { name: '实验' })).toBeVisible()
  await expect(visual(page)).toBeHidden()
  await preview.getByRole('button', { name: '原文', exact: true }).click()
  await expect(preview.getByText('标题：实验', { exact: true })).toBeVisible()
  await preview.getByRole('button', { name: '源码差异', exact: true }).click()
  await expect(preview).toContainText('```python')
  await expect(preview.locator('ins').first()).toBeVisible()
  await expect(preview.locator('del').first()).toBeVisible()
  await preview.getByRole('button', { name: '应用整理' }).click()
  await expect(preview).toBeHidden()
  await expect(visual(page).getByRole('heading', { name: '实验' })).toBeVisible()
  await sourceTab(page).click()
  await expect(source(page)).toHaveValue(/## 实验[\s\S]*1\. 读取输入[\s\S]*```python/)
})

test('limits formatting to the selected Markdown blocks in either editing mode', async ({ page }) => {
  const draft = '标题：保留前面\n\n标题：只整理这里\n\n标题：保留后面\n'
  const apply = page.getByRole('button', { name: '应用整理' })
  const scope = page.locator('[data-part="format-scope"]')
  await openDraft(page, draft)
  await visualTab(page).click()
  await visual(page).getByText('标题：只整理这里').click()
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+ArrowDown')
  await openFormatting(page)
  await expect(scope).toHaveText('选中块')
  const preview = await expandFormat(page)
  await expect(preview.getByRole('heading', { name: '只整理这里' })).toBeVisible()
  await expect(preview.getByText('标题：保留前面', { exact: true })).toBeVisible()
  await expect(preview.getByText('标题：保留后面', { exact: true })).toBeVisible()
  await preview.getByRole('button', { name: '源码差异', exact: true }).click()
  const diff = preview.getByRole('region', { name: 'Markdown 源码差异' })
  await expect(diff).not.toContainText('保留')
  await apply.click()
  await expect(visual(page).getByRole('heading', { name: '只整理这里' })).toBeVisible()
  await sourceTab(page).click()
  const expected = draft.replace('标题：只整理这里', '## 只整理这里')
  await expect(source(page)).toHaveValue(expected)

  await source(page).fill(draft)
  await source(page).evaluate((textarea: HTMLTextAreaElement) => {
    const start = textarea.value.indexOf('只整理')
    textarea.setSelectionRange(start, start + 3)
  })
  await openFormatting(page)
  await expect(scope).toHaveText('选中块')
  await expandFormat(page)
  await expect(preview.getByRole('heading', { name: '只整理这里' })).toBeVisible()
  await preview.getByRole('button', { name: '源码差异', exact: true }).click()
  await expect(diff).not.toContainText('保留')
  await apply.click()
  await expect(source(page)).toHaveValue(expected)
})

test('全文格式整理手动读取整篇笔记，保留公式、引用和收起的图', async ({ page }) => {
  await page.setViewportSize({ width: 947, height: 773 })
  const anchor = 'study-ref-' + '1'.repeat(24)
  const formula = String.raw`$\log_2 n$`
  const diagram = '```mermaid\nflowchart LR\nA --> B\n```'
  const draft = [
    '# 二分查找', '<wbr id="' + anchor + '">有序序列是前提。<!-- study-ref-end:' + anchor + ' -->',
    '先检查范围，再取中点。', diagram, '复杂度', '比较次数为 ' + formula + '，参见 [@有序序列](#' + anchor + ')。',
    '末尾记录边界条件。',
  ].join('\n\n')
  let payload: DocumentFormatRequest | undefined
  await page.route('**/api/study-markdown-connections', (route) => route.fulfill({
    json: { activeId: 'fixture', connections: [{ id: 'fixture', name: '样例', url: 'https://example.invalid/v1', model: 'fixture', hasKey: false }] },
  }))
  await page.route('**/api/study-markdown-assistant?*', (route) => {
    const input = route.request().postDataJSON()
    if (input.action !== 'organize') return route.fulfill({ json: { result: null } })
    payload = input
    const outline = payload!.blocks
    return route.fulfill({ json: { result: JSON.stringify([
      { kind: 'heading-before', blockId: outline.find((block) => block.markdown.includes('取中点'))!.id, level: 2, title: '查找步骤' },
      { kind: 'make-heading', blockId: outline.find((block) => block.markdown === '复杂度')!.id, level: 2 },
    ]) } })
  })
  await openDraft(page, draft)
  await visualTab(page).click()
  const fold = visual(page).getByRole('button', { name: 'Mermaid 流程图', exact: true })
  await fold.click()
  await visual(page).press('Control+End')
  await page.keyboard.press('Shift+Home')
  await page.getByRole('button', { name: '全文格式整理', exact: true }).click()
  expect(payload).toBeUndefined()
  await page.getByRole('checkbox', { name: '本次启用模型思考' }).check()
  await page.getByRole('button', { name: '生成整理预览' }).click()
  const preview = await expandFormat(page)
  await expect(preview.getByRole('heading', { name: '查找步骤', level: 2 })).toBeVisible()
  await expect(preview.locator('[data-preview-content="after"] .katex')).toBeVisible()
  await expect(preview.locator('[data-preview-current]')).toContainText('查找步骤')
  const graph = preview.locator('[data-preview-content="after"] details').filter({ hasText: 'Mermaid 流程图' })
  await expect(graph).not.toHaveAttribute('open')
  await graph.locator('summary').click()
  await expect(graph.locator('svg')).toBeVisible()
  await preview.getByRole('button', { name: '下一处改动' }).click()
  await expect(preview.locator('[data-preview-current]')).toContainText('复杂度')
  await preview.getByRole('button', { name: '原文', exact: true }).click()
  await expect(preview.getByText('此处新增内容', { exact: true })).toBeVisible()
  await expect(preview.getByRole('heading', { name: '查找步骤' })).toHaveCount(0)
  await preview.getByRole('button', { name: '收起预览', exact: true }).click()
  await expect(visual(page)).toBeFocused()
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  expect(payload?.thinking).toBe(true)
  expect(payload?.blocks[0].headingLevel).toBe(1)
  expect(payload?.blocks.at(-1)?.markdown).toBe('末尾记录边界条件。')
  await expect(visual(page).getByRole('heading', { name: '查找步骤' })).toHaveCount(0)
  await expandFormat(page)
  await preview.getByRole('button', { name: '应用整理' }).click()
  await expect(visual(page).getByRole('heading', { name: '查找步骤', level: 2 })).toBeVisible()
  await expect(visual(page).getByRole('heading', { name: '复杂度', level: 2 })).toBeVisible()
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await expect(visual(page).getByRole('link', { name: '@有序序列' })).toHaveAttribute('href', '#' + anchor)
  await sourceTab(page).click()
  expect(await source(page).inputValue()).toContain(formula)
  expect(await source(page).inputValue()).toContain(diagram)
})

test('全文格式整理可以取消，等待期间的修改使旧预览失效', async ({ page }) => {
  await page.route('**/api/study-markdown-connections', (route) => route.fulfill({
    json: { activeId: 'fixture', connections: [{ id: 'fixture', name: '样例', url: 'https://example.invalid/v1', model: 'fixture', hasKey: false }] },
  }))
  let release: (() => void) | undefined
  await page.route('**/api/study-markdown-assistant?*', async (route) => {
    if (route.request().postDataJSON().action !== 'organize') return route.fulfill({ json: { result: null } })
    await new Promise<void>((resolve) => { release = resolve })
    await route.fulfill({ json: { result: '[]' } }).catch(() => {})
  })
  const draft = '保留原稿。'
  await openDraft(page, draft)
  await page.getByRole('button', { name: '全文格式整理', exact: true }).click()
  const generate = page.getByRole('button', { name: '生成整理预览' })
  await generate.click()
  await expect.poll(() => !!release).toBe(true)
  await source(page).fill(draft + '\n\n等待时写下的新内容。')
  release!()
  await expect(page.getByText('整理期间笔记有新改动。可重新生成预览。')).toBeVisible()
  await expect(page.getByRole('button', { name: '展开预览', exact: true })).toBeHidden()
  release = undefined
  await generate.click()
  await expect.poll(() => !!release).toBe(true)
  await page.getByRole('button', { name: '取消整理', exact: true }).click()
  release!()
  await expect(page.getByText('已取消全文整理。')).toBeVisible()
  await expect(source(page)).toHaveValue(draft + '\n\n等待时写下的新内容。')
})

test('全文格式整理可在本地识别明确的章节标题', async ({ page }) => {
  await openDraft(page, '第一章 定义\n\n这是正文。\n\n第一节 性质\n\n继续推导。\n')
  await page.getByRole('button', { name: '全文格式整理', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: '本次启用模型思考' })).toBeHidden()
  await page.getByRole('button', { name: '生成整理预览' }).click()
  const preview = await expandFormat(page)
  await expect(preview.getByRole('heading', { name: '第一节 性质', level: 3 })).toBeVisible()
  await expect(source(page)).toBeHidden()
  await page.getByRole('button', { name: '应用整理' }).click()
  await expect(source(page)).toHaveValue('## 第一章 定义\n\n这是正文。\n\n### 第一节 性质\n\n继续推导。\n')
})

test('folds Mermaid blocks independently and opens code from a folded summary', async ({ page }) => {
  const first = '```mermaid\nflowchart TD\nA["第一张图"] --> B["完成"]\n```'
  const second = '```mermaid\nflowchart LR\nA["第二张图"] --> B["结束"]\n```'
  await openDraft(page, ['读图笔记', first, second].join('\n\n'))
  await visualTab(page).click()
  const toggles = visual(page).getByRole('button', { name: 'Mermaid 流程图', exact: true })
  const graphs = visual(page).locator('.study-mermaid-preview svg')
  await expect(graphs.first()).toBeVisible()
  await expect(graphs.last()).toBeVisible()
  await toggles.first().focus()
  await page.keyboard.press('Enter')
  await expect(toggles.first()).toHaveAttribute('aria-expanded', 'false')
  await expect(toggles.first()).toBeFocused()
  await expect(graphs.first()).toBeHidden()
  await expect(graphs.last()).toBeVisible()

  await visual(page).press('Control+Home')
  await page.keyboard.insertText('更新后的')
  await expect(toggles.first()).toHaveAttribute('aria-expanded', 'false')
  await expect(graphs.first()).toBeHidden()
  const summary = visual(page).locator('.study-mermaid-summary').first()
  await summary.getByRole('button', { name: '查看代码' }).click()
  await expect(toggles.first()).toHaveAttribute('aria-expanded', 'true')
  await expect(visual(page).locator('.milkdown-code-block .cm-content').first()).toBeVisible()
  await sourceTab(page).click()
  const markdown = await source(page).inputValue()
  expect(markdown).toContain(first)
  expect(markdown).toContain(second)
})

test('collapses all Mermaid previews and keeps each note’s fold state across switches and reload', async ({ page }) => {
  const graph = '```mermaid\nflowchart LR\nA --> B\n```'
  await openDraft(page, ['# 流程笔记甲', graph, graph, graph].join('\n\n'))
  await visualTab(page).click()
  const collapse = page.getByRole('button', { name: '全部收起流程图', exact: true })
  const toggles = visual(page).getByRole('button', { name: 'Mermaid 流程图', exact: true })
  const drafts = page.getByRole('combobox', { name: '本地笔记' })
  const expanded = () => visual(page).locator('.study-mermaid-toggle[aria-expanded="true"]')

  await collapse.click()
  await expect(expanded()).toHaveCount(0)
  await expect(collapse).toBeDisabled()
  await toggles.nth(1).click()
  await expect(toggles.nth(1)).toHaveAttribute('aria-expanded', 'true')

  await page.getByRole('button', { name: '新建 .md' }).click()
  await expect(collapse).toBeHidden()
  await sourceTab(page).click()
  await source(page).fill(['# 流程笔记乙', graph, graph].join('\n\n'))
  await visualTab(page).click()
  await expect(expanded()).toHaveCount(2)
  await toggles.nth(1).click()
  await expect(expanded()).toHaveCount(1)

  await drafts.selectOption({ label: '流程笔记甲' })
  await expect(toggles).toHaveCount(3)
  await expect(expanded()).toHaveCount(1)
  await expect(toggles.nth(1)).toHaveAttribute('aria-expanded', 'true')
  await sourceTab(page).click()
  const markdown = await source(page).inputValue()
  expect(markdown).toBe(['# 流程笔记甲', graph, graph, graph].join('\n\n') + '\n')
  await source(page).fill(markdown.replace('# 流程笔记甲\n\n', '# 流程笔记甲\n\n插入一行说明。\n\n'))
  await visualTab(page).click()
  await expect(toggles.nth(1)).toHaveAttribute('aria-expanded', 'true')
  await expect(expanded()).toHaveCount(1)
  await page.reload()
  await expect(expanded()).toHaveCount(1)
  await expect(toggles.nth(1)).toHaveAttribute('aria-expanded', 'true')
  await drafts.selectOption({ label: '流程笔记乙' })
  await expect(toggles).toHaveCount(2)
  await expect(toggles.first()).toHaveAttribute('aria-expanded', 'true')
  await expect(toggles.last()).toHaveAttribute('aria-expanded', 'false')
})

test('turns a cue into an inline Mermaid block and supports undo', async ({ page }) => {
  await openDraft(page, '## 例题\n\n先读取题目，再比较结果，最后提交。\n')
  await visualTab(page).click()
  await visual(page).press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('以下是流程图例：')
  await page.keyboard.press('Enter')
  await expect(page.locator('.study-mermaid-preview svg')).toBeVisible()
  await expect(page.locator('[data-part="status"]')).toContainText('已插入')
  await sourceTab(page).click()
  await expect(source(page)).toHaveValue(/以下是流程图例：[\s\S]*```mermaid\nflowchart TD[\s\S]*```/)
  await visualTab(page).click()
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(page.locator('.study-mermaid-preview svg')).toHaveCount(0)
  await expect(visual(page)).toContainText('以下是流程图例：')
})

test('generates a branch diagram, restores the draft and exports Markdown', async ({ page }) => {
  await openDraft(page, '# 流程练习\n')
  await visualTab(page).click()
  await page.getByRole('button', { name: /生成流程图/ }).click()
  await page.getByRole('textbox', { name: '流程描述' }).fill('如果检查通过，就提交；否则，返回修改。')
  await page.getByRole('button', { name: '生成并插入' }).click()
  await expect(page.locator('.study-mermaid-preview svg')).toBeVisible()
  await page.reload()
  await expect(page.locator('.study-mermaid-preview svg')).toBeVisible()
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载 .md' }).click()
  const download = await downloadPromise
  assertExport(await readFile((await download.path())!, 'utf8'))
})

function assertExport(markdown: string) {
  expect(markdown).toContain('# 流程练习')
  expect(markdown).toMatch(/```mermaid\nflowchart TD/)
  expect(markdown).toContain('-->|否|')
}

test('redraws edited Mermaid source and recovers from invalid syntax', async ({ page }) => {
  await openDraft(page, [
    '```mermaid\nflowchart TD\nA["原图"] --> B["第一图"]\n```',
    '```mermaid\nflowchart LR\nA["独立图"] --> B["第二图"]\n```',
  ].join('\n\n'))
  await visualTab(page).click()
  const diagrams = page.locator('.study-mermaid-preview')
  const diagram = diagrams.first()
  await expect(diagram.locator('svg')).toContainText('原图')
  await expect(diagrams.nth(1).locator('svg')).toContainText('独立图')
  await page.getByRole('button', { name: '查看代码', exact: true }).first().click()
  const code = page.locator('.milkdown-code-block .cm-content').first()
  await code.press('Control+A')
  await page.keyboard.insertText('flowchart TD\nA["不完整')
  await expect(diagram).toContainText('流程图暂时无法渲染')
  await expect(diagram.locator('.study-mermaid-fallback svg')).toContainText('原图')
  await expect(diagrams.nth(1).locator('.study-mermaid-fallback')).toHaveCount(0)
  await expect(diagrams.nth(1).locator('svg')).toContainText('独立图')
  await code.press('Control+A')
  await page.keyboard.insertText('flowchart LR\nA["修改以后"] --> B["完成"]')
  await expect(diagram.locator('svg')).toContainText('修改以后')
  await expect(diagram.locator('.study-mermaid-fallback')).toHaveCount(0)
  await page.getByRole('button', { name: '隐藏代码', exact: true }).click()
  await expect(code).toBeHidden()
  await sourceTab(page).click()
  await expect(source(page)).toHaveValue(/```mermaid\nflowchart LR\nA\["修改以后"\]/)
})

test('keeps new edits when formatting was generated for earlier content', async ({ page }) => {
  let respond!: () => void
  const waitForEdit = new Promise<void>((resolve) => { respond = resolve })
  await page.route('**/api/study-markdown-connections', (route) => route.fulfill({
    json: { activeId: 'fake', connections: [{ id: 'fake', name: '测试', url: 'https://example.com/v1', model: 'fake', hasKey: false }] },
  }))
  await page.route('**/api/study-markdown-assistant?*', async (route) => {
    await waitForEdit
    return route.fulfill({ json: { result: '## 原来的内容\n' } })
  })
  await openDraft(page, '原来的内容')
  const pending = page.waitForRequest((request) => request.method() === 'POST')
  await openFormatting(page)
  await pending
  await source(page).fill('新的笔记内容')
  respond()
  await page.getByRole('button', { name: '应用整理' }).click()
  await expect(source(page)).toHaveValue('新的笔记内容')
  await expect(page.locator('[data-part="status"]')).toContainText('笔记已有新编辑')
})

test('creates a new Markdown draft and keeps the previous note available', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('study-markdown-editor:draft:v1', '# 已有笔记\n\n保留这份草稿。\n')
  })
  await page.goto('/')
  await expect(visual(page)).toContainText('保留这份草稿')
  await page.getByRole('button', { name: '新建 .md' }).click()
  await expect(visual(page)).not.toContainText('保留这份草稿')
  await sourceTab(page).click()
  await source(page).fill('# 新实验\n\n记录原始数据。\n')
  const drafts = page.getByRole('combobox', { name: '本地笔记' })
  await drafts.selectOption({ label: '已有笔记' })
  await expect(source(page)).toHaveValue(/保留这份草稿/)

  await page.reload()
  await expect(visual(page)).toContainText('保留这份草稿')
  await drafts.selectOption({ label: '新实验' })
  await expect(visual(page)).toContainText('记录原始数据')
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await expect(visual(page)).toContainText('记录原始数据')
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载 .md' }).click()
  expect((await downloadPromise).suggestedFilename()).toBe('新实验.md')
})

test('按篇保存：迁移旧草稿，分别保存两篇并保留同篇的并行副本', async ({ page, context }) => {
  await context.addInitScript(() => {
    const key = 'study-markdown-editor:drafts:v2'
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      active: 0,
      notes: [{ name: '甲', markdown: '# 甲\n\n甲的原始内容。\n' }, { name: '乙', markdown: '# 乙\n\n乙的原始内容。\n' }],
    }))
  })
  const drafts = (tab: Page) => tab.getByRole('combobox', { name: '本地笔记' })
  const status = (tab: Page) => tab.locator('#save-status')
  const first = '# 甲\n\n更新甲。\n'
  const second = '# 乙\n\n更新乙。\n'
  const primary = '# 甲\n\n甲的主版本。\n'
  const parallel = '# 甲\n\n甲的并行版本。\n'
  await page.goto('/')
  await expect(visual(page)).toContainText('甲的原始内容')
  const peer = await context.newPage()
  await peer.goto('/')
  await drafts(peer).selectOption({ label: '乙' })
  await expect(visual(peer)).toContainText('乙的原始内容')
  await sourceTab(page).click()
  await sourceTab(peer).click()
  await Promise.all([source(page).fill(first), source(peer).fill(second)])
  await expect(status(page)).toHaveText('已保存到浏览器')
  await expect(status(peer)).toHaveText('已保存到浏览器')

  await drafts(peer).selectOption({ label: '甲' })
  await expect(source(peer)).toHaveValue(first)
  await source(page).fill(primary)
  await expect(status(page)).toHaveText('已保存到浏览器')
  await expect(status(peer)).toHaveText('此笔记已在另一页修改')
  await source(peer).fill(parallel)
  await expect(status(peer)).toHaveText('已保存为并行副本')
  await expect(drafts(peer).locator('option:checked')).toHaveText('甲（并行副本）')
  const copyId = await drafts(peer).inputValue()

  await page.reload()
  await expect(visual(page)).toContainText('甲的主版本')
  await drafts(page).selectOption(copyId)
  await expect(visual(page)).toContainText('甲的并行版本')
  await drafts(page).selectOption({ label: '乙' })
  await expect(visual(page)).toContainText('更新乙')
  await peer.reload()
  await expect(drafts(peer)).toHaveValue(copyId)
  await expect(visual(peer)).toContainText('甲的并行版本')
})

test('笔记目录：跳转后保留写作光标，切换笔记后更新标题', async ({ page }) => {
  const filler = Array.from({ length: 22 }, () => '这是学习过程中记录的一段内容，包含阅读和练习时的观察。')
  await openDraft(page, ['# 学习笔记', '在这里续写。', ...filler, '## 算法原理', ...filler].join('\n\n'))
  await visualTab(page).click()
  const outline = page.locator('.study-note-outline')
  const summary = outline.locator('summary')
  const lastHeading = visual(page).getByRole('heading', { name: '算法原理', exact: true })
  await expect(lastHeading).not.toBeInViewport()
  await visual(page).getByText('在这里续写。', { exact: true }).click()
  await page.keyboard.press('End')
  await summary.click()
  await page.getByRole('navigation', { name: '笔记目录' }).getByRole('button', { name: '算法原理' }).click()
  await expect(lastHeading).toBeInViewport()
  await expect(summary).toBeInViewport()
  await expect(visual(page)).toBeFocused()
  await page.keyboard.insertText('接着写。')
  await expect(visual(page).getByText('在这里续写。接着写。', { exact: true })).toBeAttached()
  await page.getByRole('button', { name: '新建 .md' }).click()
  await expect(outline).toBeHidden()
  await sourceTab(page).click()
  await source(page).fill('# 新实验\n\n记录。\n')
  await visualTab(page).click()
  await summary.click()
  const contents = page.getByRole('navigation', { name: '笔记目录' })
  await expect(contents.getByRole('button')).toHaveText(['新实验'])
})

test('renders local fraction and integral suggestions and exports their LaTeX', async ({ page }) => {
  await openDraft(page, '')
  await visualTab(page).click()
  const ghost = page.locator('.study-completion-ghost')
  const formula = visual(page).locator('[data-type="math_inline"]:not(.study-completion-ghost *)')
  await page.keyboard.insertText('分数：')
  await expect(ghost.locator('.katex-html .mfrac')).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(formula).toHaveCount(1)
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('积分：')
  await expect(ghost.locator('.katex-html .mop.op-symbol')).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(formula).toHaveCount(2)
  await sourceTab(page).click()
  const markdown = await source(page).inputValue()
  expect(markdown).toContain('分数：$\\frac{a}{b}$')
  expect(markdown).toContain('积分：$\\int_a^b f(x)\\,\\mathrm{d}x$')
  await source(page).fill(`${markdown}\n\n$$\n\\sum_{k=1}^n a_k\n$$\n`)
  await visualTab(page).click()
  await expect(visual(page).locator('.milkdown-code-block .preview .katex')).toBeVisible()
})

test('finds math symbols by Chinese aliases and inserts the formula as Markdown', async ({ page }) => {
  await openDraft(page, '结果为')
  await visualTab(page).click()
  await visual(page).press('Control+End')
  const symbols = page.getByRole('button', { name: '数学符号', exact: true })
  const query = page.getByRole('searchbox', { name: '搜索数学符号' })
  await symbols.click()
  await query.fill('分式')
  await page.getByRole('button', { name: '分数', exact: true }).click()
  await expect(visual(page).locator('[data-type="math_inline"] .mfrac')).toBeVisible()
  await page.keyboard.insertText('，上界')
  await symbols.click()
  await query.fill('无穷')
  await page.getByRole('button', { name: '无穷大', exact: true }).click()
  await sourceTab(page).click()
  await expect(source(page)).toHaveValue(/结果为\$\\frac\{a\}\{b\}\$，上界∞/)
  await source(page).press('Control+End')
  await symbols.click()
  await query.fill('矩阵')
  await query.press('Enter')
  await expect(query).toBeHidden()
  await expect(source(page)).toHaveValue(/\$\\begin\{pmatrix\}/)
})

test('fills a filtered math template using the keyboard at the caret', async ({ page }) => {
  await openDraft(page, '')
  await visualTab(page).click()
  await page.keyboard.insertText('面积为 #Mint')
  const menu = page.getByRole('listbox', { name: '数学符号候选' })
  await expect(menu.getByRole('option', { name: '不定积分' })).toBeVisible()
  await expect(visual(page)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('option', { name: '定积分', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  const form = page.getByRole('form', { name: '定积分' })
  const lower = form.getByLabel('下限')
  await expect(lower).toBeFocused()
  await lower.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(form).toBeVisible()
  await page.keyboard.insertText('0')
  await page.keyboard.press('Tab')
  await expect(form.getByLabel('上限')).toBeFocused()
  await page.keyboard.insertText('1')
  await page.keyboard.press('Tab')
  await expect(form.getByLabel('被积函数')).toBeFocused()
  await page.keyboard.insertText('x^2')
  await page.keyboard.press('Enter')
  await expect(form).toBeHidden()
  await expect(visual(page)).toBeFocused()
  await expect(visual(page).locator('[data-type="math_inline"] .mop.op-symbol')).toBeVisible()
  await page.keyboard.insertText('。')
  await sourceTab(page).click()
  const markdown = await source(page).inputValue()
  expect(markdown).toContain(String.raw`面积为 $\int_{0}^{1} x^2\,\mathrm{d}x$。`)
})

test('inserts physics operators and an index while Escape keeps the typed query', async ({ page }) => {
  await openDraft(page, '')
  await visualTab(page).click()
  const menu = page.getByRole('listbox', { name: '数学符号候选' })
  await page.keyboard.insertText('#M拉普拉斯')
  await expect(menu.getByRole('option', { name: '拉普拉斯算子 ∇²' })).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(menu).toBeHidden()
  await page.keyboard.insertText(' 和 #M达朗贝尔')
  await expect(menu.getByRole('option', { name: '达朗贝尔算子' })).toBeVisible()
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('，记作 #M角标')
  await expect(menu.getByRole('option', { name: '下标', exact: true })).toBeVisible()
  await page.keyboard.press('Enter')
  const form = page.getByRole('form', { name: '下标' })
  await expect(form.getByLabel('底字')).toBeFocused()
  await page.keyboard.insertText('a')
  await page.keyboard.press('Tab')
  await page.keyboard.insertText('i+1')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('，保留 #M字面')
  const empty = page.getByText('没有匹配的数学符号。', { exact: true })
  await expect(empty).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(empty).toBeHidden()
  await expect(visual(page)).toBeFocused()
  await expect(visual(page)).toContainText('#M字面')
  await page.keyboard.insertText(' #M')
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Backspace')
  await page.keyboard.insertText('M')
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await sourceTab(page).click()
  const markdown = await source(page).inputValue()
  expect(markdown).toContain('$\\Delta$ 和 $\\Box$，记作 ${a}_{i+1}$，保留 #M字面')
})

test('browses the full catalog and nests superscripts inside an integral field', async ({ page }) => {
  await openDraft(page, '')
  await visualTab(page).click()
  await page.keyboard.insertText('#M')
  const menu = page.getByRole('listbox', { name: '数学符号候选' })
  for (let step = 0; step < 8; step++) await page.keyboard.press('ArrowDown')
  await expect(menu.getByRole('option', { name: '上标', exact: true })).toHaveAttribute('aria-selected', 'true')
  expect(await menu.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await page.keyboard.insertText('不定积分')
  await page.keyboard.press('Enter')
  const integral = page.getByRole('form', { name: '不定积分' })
  const variable = integral.getByLabel('微分对象')
  await expect(integral.getByLabel('被积函数')).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.insertText('#M上标')
  await page.keyboard.press('Enter')
  const superscript = page.getByRole('form', { name: '上标', exact: true })
  await expect(superscript.getByLabel('底字')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(variable).toBeFocused()
  await expect(variable).toHaveValue('#M上标')
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('#M上标')
  await page.keyboard.press('Enter')
  await expect(superscript.getByLabel('底字')).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.insertText('2')
  await page.keyboard.press('Enter')
  await expect(variable).toBeFocused()
  await expect(variable).toHaveValue('{x}^{2}')
  await page.keyboard.press('Enter')
  await sourceTab(page).click()
  expect(await source(page).inputValue()).toContain(String.raw`$\int f(x)\,\mathrm{d}({x}^{2})$`)
})

test('resizes a matrix, preserves drafted cells and reopens its grid', async ({ page }) => {
  await openDraft(page, '')
  await visualTab(page).click()
  await page.keyboard.insertText('#M矩阵')
  await page.keyboard.press('Enter')
  const matrix = page.getByRole('form', { name: '矩阵', exact: true })
  await matrix.getByLabel('行数').selectOption('3')
  const thirdRow = matrix.getByLabel('第 3 行第 1 列')
  await thirdRow.fill('5')
  await matrix.getByLabel('行数').selectOption('2')
  await matrix.getByLabel('行数').selectOption('3')
  await expect(thirdRow).toHaveValue('5')
  await matrix.getByLabel('第 3 行第 2 列').fill('6')
  await page.keyboard.press('Enter')

  const formula = visual(page).locator('[data-type="math_inline"]')
  await expect(formula).toHaveCount(1)
  await formula.click()
  const reopened = page.getByRole('form', { name: '编辑矩阵' })
  await reopened.getByRole('button', { name: '矩阵网格' }).click()
  await expect(reopened.getByLabel('行数')).toHaveValue('3')
  await expect(reopened.getByLabel('第 3 行第 2 列')).toHaveValue('6')
  await reopened.getByLabel('第 1 行第 1 列').fill('#M无穷')
  await page.keyboard.press('Enter')
  await expect(reopened.getByLabel('第 1 行第 1 列')).toHaveValue('∞')
  await page.keyboard.press('Enter')
  await sourceTab(page).click()
  expect(await source(page).inputValue()).toContain(String.raw`$\begin{pmatrix}∞&b\\c&d\\5&6\end{pmatrix}$`)
})

test('keeps a formula draft after clicking outside and restores the last saved formula on cancel', async ({ page }) => {
  await openDraft(page, String.raw`算式 $\frac{2}{3}$`)
  await visualTab(page).click()
  const outside = (await sourceTab(page).boundingBox())!
  const formula = visual(page).locator('[data-type="math_inline"]')
  await formula.click()
  const dialog = page.getByRole('dialog', { name: '数学公式编辑' })
  await dialog.getByRole('button', { name: '表达式', exact: true }).click()
  const expression = dialog.getByLabel('表达式')
  const draft = String.raw`\frac{x^2+1}{y_{n+1}}`
  await expression.fill(draft)
  await page.mouse.click(outside.x + outside.width / 2, outside.y + outside.height / 2)
  await expect(expression).toHaveValue(draft)
  await expect(expression).toBeFocused()
  await page.keyboard.press('End')
  await page.keyboard.insertText('+10')
  await dialog.getByRole('button', { name: '保存公式' }).click()
  await expect(dialog).toBeHidden()
  await expect(formula).toHaveAttribute('data-value', draft + '+10')

  await formula.click()
  await dialog.getByRole('button', { name: '表达式', exact: true }).click()
  await expression.fill('a')
  await dialog.getByRole('button', { name: '取消', exact: true }).press('Enter')
  await expect(dialog).toBeHidden()
  await expect(formula).toHaveAttribute('data-value', draft + '+10')
})

test('adds a fraction to an existing formula from the keyboard and saves one expression', async ({ page }) => {
  await openDraft(page, String.raw`算式 $\nabla^2$`)
  await visualTab(page).click()
  await visual(page).press('Control+End')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('Enter')
  const form = page.getByRole('form', { name: '编辑公式' })
  await form.getByRole('button', { name: '表达式', exact: true }).click()
  const expression = form.getByLabel('表达式')
  await expect(expression).toBeFocused()
  await page.keyboard.insertText('+#M分数')
  await page.keyboard.press('Enter')
  const fraction = page.getByRole('form', { name: '分数' })
  await fraction.getByLabel('分子').fill('1')
  await fraction.getByLabel('分母').fill('x')
  await page.keyboard.press('Enter')
  await expect(expression).toBeFocused()
  await page.keyboard.insertText('=10')
  await page.keyboard.press('Enter')
  await sourceTab(page).click()
  expect(await source(page).inputValue()).toContain(String.raw`算式 $\nabla^2+\frac{1}{x}=10$`)
})

test('visually edits a matrix inside an exponent and shares the draft with the expression editor', async ({ page }) => {
  const original = String.raw`x^{\begin{pmatrix}x^2&x\\x^3&1\end{pmatrix}}`
  await openDraft(page, `算式 $${original}$`)
  await visualTab(page).click()
  const formula = visual(page).locator('[data-type="math_inline"]')
  await formula.click()
  const form = page.getByRole('form', { name: '编辑公式' })
  const editor = form.locator('math-field')
  await expect(editor).toBeFocused()
  const cell = editor.locator('.ML__mtable [data-atom-id]').filter({ hasText: /^1$/ }).last()
  const bounds = (await cell.boundingBox())!
  await cell.click({ position: { x: bounds.width - 1, y: bounds.height / 2 } })
  await page.keyboard.press('Backspace')
  await page.keyboard.type('2')
  const latex = await editor.evaluate((element: MathfieldElement) => element.getValue())
  expect(latex.replace(/\s/g, '')).toMatch(/\\\\x\^\{?3\}?&2\\end\{pmatrix\}/)

  await form.getByRole('button', { name: '表达式', exact: true }).click()
  const expression = form.getByLabel('表达式')
  await expect(expression).toHaveValue(latex)
  const updated = latex.replace(/(&\s*)2/, (_match, separator: string) => separator + '5')
  await expression.fill(updated)
  await form.getByRole('button', { name: '可视', exact: true }).click()
  await expect(editor).toBeFocused()
  await expect(editor.locator('.ML__mtable [data-atom-id]').filter({ hasText: /^5$/ }).last()).toBeVisible()
  await form.getByRole('button', { name: '保存公式' }).click()
  await expect(formula).toHaveAttribute('data-value', updated)
})

test('uses Tab to move through filled visual matrix cells and inserts a #M template at that caret', async ({ page }) => {
  const original = String.raw`\begin{pmatrix}1&2\\3&4\end{pmatrix}`
  await openDraft(page, `算式 $${original}$`)
  await visualTab(page).click()
  const formula = visual(page).locator('[data-type="math_inline"]')
  await formula.click()
  const form = page.getByRole('form', { name: '编辑矩阵' })
  const editor = form.locator('math-field')
  await expect(editor).toBeFocused()
  await editor.locator('.ML__mtable [data-atom-id]').filter({ hasText: /^1$/ }).last().click()
  await page.keyboard.press('Tab')
  await page.keyboard.type('#M')
  const lookup = form.getByLabel('公式符号搜索')
  await expect(lookup).toBeFocused()
  await page.keyboard.insertText('分数')
  await page.keyboard.press('Escape')
  await expect(editor).toBeFocused()
  await page.keyboard.type('#M')
  await page.keyboard.insertText('分数')
  await page.keyboard.press('Enter')
  const fraction = page.getByRole('form', { name: '分数' })
  await fraction.getByLabel('分子').fill('5')
  await fraction.getByLabel('分母').fill('6')
  await page.keyboard.press('Enter')
  await expect(editor).toBeFocused()
  const latex = await editor.evaluate((element: MathfieldElement) => element.getValue())
  expect(latex.replace(/\s/g, '')).toMatch(/1&2\\frac(?:5|\{5\})(?:6|\{6\})\\\\3&4/)
  await form.getByRole('button', { name: '保存公式' }).click()
  await expect(formula).toHaveAttribute('data-value', latex)
})

test('merges an equation split across formula markup and prose and round trips Markdown', async ({ page }) => {
  const original = String.raw`$\nabla^2$$+\frac{1}{x}$ =10`
  const latex = String.raw`\nabla^2+\frac{1}{x}=10`
  await page.route('**/api/study-markdown-connections', (route) => route.fulfill({
    json: { activeId: 'fake', connections: [{ id: 'fake', name: '测试', url: 'https://example.com/v1', model: 'fake', hasKey: false }] },
  }))
  await page.route('**/api/study-markdown-assistant?*', (route) => {
    const input = route.request().postDataJSON()
    const block: ReviewBlock | undefined = input.blocks?.find(({ text }: ReviewBlock) => text.includes(original))
    const result: ReviewSuggestion[] = block ? [
      { blockId: block.id, kind: 'formula', original, replacement: latex, reason: '把等号和右端接进公式' },
    ] : []
    return route.fulfill({ json: { result: input.action === 'review' ? JSON.stringify(result) : null } })
  })
  await openDraft(page, `原来的算式 ${original}。后面还有正文。`)
  await visualTab(page).click()
  await visual(page).press('Control+End')
  await page.getByRole('button', { name: '前序文本检查' }).click()
  const review = page.getByRole('region', { name: '前序文本检查' })
  await expect(review.locator('code')).toHaveText(original)
  await review.getByRole('button', { name: '采纳 合并公式' }).click()

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: '下载 .md' }).click()
  const file = await (await downloadPromise).path()
  const markdown = await readFile(file!, 'utf8')
  expect(markdown).toContain(`原来的算式 $${latex}$。后面还有正文。`)
  await page.locator('#file-input').setInputFiles({ name: '再打开.md', mimeType: 'text/markdown', buffer: Buffer.from(markdown) })
  await expect(visual(page).locator('[data-type="math_inline"]')).toHaveCount(1)
  await expect(visual(page).locator('[data-type="math_inline"]')).toHaveAttribute('data-value', latex)
})

test('adds, tests and enables a model from the UI and accepts its LaTeX', async ({ page }) => {
  const token = 'fixture-key'
  const calls: string[] = []
  const model = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (request.url !== '/v1/chat/completions' || request.headers.authorization !== `Bearer ${token}` || body.model !== 'fixture-model') {
      response.writeHead(401).end()
      return
    }
    calls.push(body.messages[1].content)
    const separator = body.messages[1].content.includes('then simplify.') ? ' ' : ''
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { content: ' $\\frac{1}{1+x^2}$' + separator }, finish_reason: 'stop' }],
    }))
  })
  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = model.address() as AddressInfo
    await openDraft(page, '当前笔记')
    await page.getByRole('button', { name: '模型接入' }).click()
    const settings = page.getByRole('dialog', { name: '模型连接' })
    await settings.getByRole('button', { name: '新增连接' }).click()
    await settings.getByLabel('连接名称').fill('本机测试模型')
    await settings.getByLabel('服务地址').fill(`http://127.0.0.1:${port}/v1`)
    await settings.getByLabel('模型 ID').fill('fixture-model')
    await settings.getByLabel('API Key', { exact: true }).fill('wrong-key')
    await settings.getByRole('button', { name: '测试连接' }).click()
    await expect(settings.getByRole('status')).toContainText('HTTP 401')
    await settings.getByLabel('API Key', { exact: true }).fill(token)
    await settings.getByRole('button', { name: '测试连接' }).click()
    await expect(settings.getByRole('status')).toHaveText('模型连接成功。')
    await settings.getByRole('button', { name: '保存并启用' }).click()
    await expect(settings.getByRole('status')).toHaveText('连接已保存并启用。')
    await expect(settings.getByLabel('API Key', { exact: true })).toHaveValue('')
    await settings.getByRole('button', { name: '关闭' }).click()
    await expect(source(page)).toHaveValue('当前笔记')
    await expect(page.locator('[data-part="provider"]')).toContainText('本机测试模型')

    await visualTab(page).click()
    await visual(page).press('Control+End')
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('then simplify.')
    await page.keyboard.press('Home')
    await page.keyboard.insertText('Write the function')
    await page.keyboard.press('Alt+Enter')
    await expect(page.locator('.study-completion-ghost .katex-html .mfrac')).toBeVisible()
    await page.keyboard.press('Tab')
    await sourceTab(page).click()
    await expect(source(page)).toHaveValue(/Write the function \$\\frac\{1\}\{1\+x\^2\}\$ then simplify\./)
    expect(calls.some((content) => content.includes('<prefix>Write the function</prefix>\n<suffix>then simplify.</suffix>'))).toBe(true)

    await page.reload()
    await expect(page.locator('[data-part="provider"]')).toContainText('本机测试模型')
    await page.getByRole('button', { name: '模型接入' }).click()
    await settings.getByLabel('当前连接').selectOption({ label: '本地规则' })
    await expect(settings.getByRole('status')).toHaveText('已切换到本地规则。')
    const listed = await page.request.get('/api/study-markdown-connections')
    expect(await listed.text()).not.toContain(token)
  } finally {
    await new Promise<void>((resolve) => model.close(() => resolve()))
  }
})
test('增量检查：只检查新写或改动的句子，并保留旧建议', async ({ page }) => {
  const old = '第一条结论值得强调'
  const context = '这句只作上下文'
  const added = '第二条结论来自实验。'
  const changed = '第二条结论来自推导。'
  const reviewInputs: ReviewBlock[] = []
  await page.route('**/api/study-markdown-connections', (route) => route.fulfill({
    json: { activeId: 'fake', connections: [{ id: 'fake', name: '测试', url: 'https://example.com/v1', model: 'fake', hasKey: false }] },
  }))
  await page.route('**/api/study-markdown-assistant?*', (route) => {
    const input = route.request().postDataJSON()
    if (input.action !== 'review') return route.fulfill({ json: { result: null } })
    const block: ReviewBlock = input.blocks[0]
    reviewInputs.push(block)
    const emphasis = (original: string) => ({ blockId: block.id, kind: 'emphasis', original, reason: '标出要点' })
    const suggestions = block.targets ? [emphasis(context), emphasis(block.text.includes(changed) ? changed : added)] : [emphasis(old)]
    return route.fulfill({ json: { result: JSON.stringify(suggestions) } })
  })

  await openDraft(page, '')
  await visualTab(page).click()
  await page.keyboard.insertText('最早的句子。' + '这是先前的学习背景。'.repeat(32) + old + '。' + context + '。')
  await expect(page.getByText('上文有 1 处建议', { exact: false })).toBeVisible()
  await page.keyboard.insertText(added)
  await expect(page.getByText('上文有 2 处建议', { exact: false })).toBeVisible()
  const incremental = reviewInputs.at(-1)!
  expect(incremental.text).toContain(context)
  expect(incremental.text).not.toContain('最早的句子')
  expect(incremental.targets?.map(({ from, to }) => incremental.text.slice(from, to))).toEqual([added])

  for (const _ of added) await page.keyboard.press('Shift+ArrowLeft')
  await page.keyboard.insertText(changed)
  await expect.poll(() => reviewInputs.at(-1)?.text).toContain(changed)
  const updated = reviewInputs.at(-1)!
  expect(updated.targets?.map(({ from, to }) => updated.text.slice(from, to))).toEqual([changed])
  await page.keyboard.press('Alt+Enter')
  const review = page.getByRole('region', { name: '前序文本检查' })
  await expect(review.locator('.study-preceding-comparison strong')).toHaveText([old, changed])
})
