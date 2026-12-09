import { expect, test } from '@playwright/test'

test('E1: card mode hides sidebar/outline, keeps #M & 分数：, and blocks prose/auto-review', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(async () => {
    const { mountStudyMarkdownEditor } = (await import('/src/editor.ts' as string) as typeof import('../src/editor.ts'))
    const host = document.createElement('div')
    host.id = 'test-card-host'
    document.body.replaceChildren(host)
    const calls: string[] = []
    ;(window as unknown as Record<string, unknown>).__testCalls = calls
    ;(window as unknown as Record<string, unknown>).__testEditor = await mountStudyMarkdownEditor(host, {
      mode: 'card',
      markdown: '# 标题\n\n',
      assistant: {
        label: 'MockModel',
        source: 'model',
        async complete(input) {
          calls.push(`complete:${input.prefix}`)
          return '不该出现的续写'
        },
        async review() {
          calls.push('review')
          return []
        },
        async format(md) { return md },
        async diagram() {
          calls.push('diagram')
          return null
        },
      },
    })
  })

  await expect(page.locator('.study-assistant-panel')).toHaveCount(0)
  await expect(page.locator('.study-document-label')).toBeHidden()
  await expect(page.locator('.study-note-outline')).toBeHidden()

  const textbox = page.getByRole('textbox', { name: '可视笔记' })
  await textbox.click()
  await textbox.press('Control+End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('分数：')
  await expect(page.locator('.study-completion-ghost .katex-html .mfrac')).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(textbox.locator('[data-type="math_inline"] .mfrac')).toBeVisible()

  await page.keyboard.press('Enter')
  await page.keyboard.insertText('#Mint')
  await expect(page.getByRole('listbox', { name: '数学符号候选' })).toBeVisible()
  await page.keyboard.press('Escape')

  await page.keyboard.press('Enter')
  await page.keyboard.insertText('例如')
  await page.waitForTimeout(450)
  await expect(page.locator('.study-completion-ghost')).toHaveCount(0)

  const calls = await page.evaluate(() => (window as unknown as Record<string, string[]>).__testCalls)
  expect(calls).toEqual([])
})

test('E1: exam mode hides all AI entries and hard-blocks assistant network calls', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(async () => {
    const { mountStudyMarkdownEditor } = (await import('/src/editor.ts' as string) as typeof import('../src/editor.ts'))
    const host = document.createElement('div')
    document.body.replaceChildren(host)
    const calls: string[] = []
    ;(window as unknown as Record<string, unknown>).__examCalls = calls
    await mountStudyMarkdownEditor(host, {
      mode: 'exam',
      enableProseCompletion: true,
      enableAutoReview: true,
      assistant: {
        label: 'MockModel',
        source: 'model',
        async complete() { calls.push('complete'); return 'AI续写' },
        async review() { calls.push('review'); return [] },
        async format(md) { calls.push('format'); return md },
        async organize() { calls.push('organize'); return [] },
        async diagram() { calls.push('diagram'); return 'flowchart TD\nA-->B' },
      },
    })
  })

  await expect(page.locator('.study-assistant-panel')).toHaveCount(0)
  await expect(page.locator('[data-part="compact-format"]')).toBeHidden()

  const textbox = page.getByRole('textbox', { name: '可视笔记' })
  await textbox.click()
  await page.keyboard.insertText('例如')
  await page.waitForTimeout(450)
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('以下是流程图例：')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(200)

  const calls = await page.evaluate(() => (window as unknown as Record<string, string[]>).__examCalls)
  expect(calls).toEqual([])
})

test('E2: popupContainer portals #M and @ popups into document.body without drift under CSS transform', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(async () => {
    const { mountStudyMarkdownEditor } = (await import('/src/editor.ts' as string) as typeof import('../src/editor.ts'))
    const stage = document.createElement('div')
    stage.style.transform = 'scale(0.75) translate(80px, 60px)'
    stage.style.transformOrigin = 'top left'
    stage.style.overflow = 'hidden'
    stage.style.width = '640px'
    const host = document.createElement('div')
    stage.append(host)
    document.body.replaceChildren(stage)

    await mountStudyMarkdownEditor(host, {
      mode: 'card',
      markdown: '前置知识：二分查找每轮缩小一半。\n\n',
      popupContainer: document.body,
    })
  })

  const textbox = page.getByRole('textbox', { name: '可视笔记' })
  await textbox.click()
  await textbox.press('Control+End')
  await page.keyboard.insertText('#M')

  const palette = page.locator('body > .study-math-palette')
  await expect(palette).toBeVisible()
  const paletteBox = await palette.boundingBox()
  expect(paletteBox).not.toBeNull()
  expect(paletteBox!.x).toBeGreaterThanOrEqual(0)
  expect(paletteBox!.y).toBeGreaterThanOrEqual(0)

  await page.keyboard.press('Escape')
  await page.keyboard.insertText(' ')
  await page.keyboard.insertText('@二分')
  const refPopup = page.locator('body > div > .study-reference-popup').first()
  await expect(refPopup).toBeVisible()
  const refBox = await refPopup.boundingBox()
  expect(refBox).not.toBeNull()
  expect(refBox!.x).toBeGreaterThanOrEqual(0)
  expect(refBox!.y).toBeGreaterThanOrEqual(0)
})

test('E2: renderStudyMarkdownStatic renders 20 cards with KaTeX/Mermaid and switches on click/blur', async ({ page }) => {
  await page.goto('/')
  const counts = await page.evaluate(async () => {
    const { renderStudyMarkdownStatic } = (await import('/src/editor.ts' as string) as typeof import('../src/editor.ts'))
    const board = document.createElement('div')
    document.body.replaceChildren(board)
    for (let i = 0; i < 20; i++) {
      const md = `## 卡片 ${i + 1}\n\n公式 $x^2 + ${i}$。\n\n\`\`\`mermaid\nflowchart TD\n  A${i} --> B${i}\n\`\`\``
      const el = await renderStudyMarkdownStatic(md)
      el.dataset.cardIndex = String(i)
      board.append(el)
    }
    return {
      cards: board.querySelectorAll('.study-static-markdown').length,
      katex: board.querySelectorAll('.katex').length,
      mermaid: board.querySelectorAll('.study-mermaid-preview svg').length,
    }
  })

  expect(counts.cards).toBe(20)
  expect(counts.katex).toBe(20)
  expect(counts.mermaid).toBe(20)

  const blurredMarkdown = await page.evaluate(async () => {
    const { mountStudyMarkdownEditor } = (await import('/src/editor.ts' as string) as typeof import('../src/editor.ts'))
    const host = document.createElement('div')
    const outside = document.createElement('button')
    outside.textContent = 'Outside'
    document.body.replaceChildren(host, outside)

    return await new Promise<string>((resolve) => {
      void mountStudyMarkdownEditor(host, {
        mode: 'card',
        markdown: '初始内容',
        onBlur: (md) => resolve(md),
      }).then((editor) => {
        editor.focus()
        outside.focus()
      })
    })
  })
  expect(blurredMarkdown).toContain('初始内容')
})

test('E3: external @ references, highlights/setHighlights, and Ctrl+Shift+Enter hook', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(async () => {
    const { mountStudyMarkdownEditor } = (await import('/src/editor.ts' as string) as typeof import('../src/editor.ts'))
    const host = document.createElement('div')
    document.body.replaceChildren(host)
    const state = {
      selectedExt: null as unknown,
      clickedHighlight: null as string | null,
      finishedMarkdown: null as string | null,
    }
    ;(window as unknown as Record<string, unknown>).__e3State = state
    ;(window as unknown as Record<string, unknown>).__e3Editor = await mountStudyMarkdownEditor(host, {
      mode: 'card',
      markdown: '这里包含关键步骤的推导。\n\n',
      highlights: [{ id: 'fb-1', quote: '关键步骤', severity: 'high', category: 'error' }],
      onHighlightClick: (id) => { state.clickedHighlight = id },
      onFinishExpression: (md) => { state.finishedMarkdown = md },
      externalReferences: async (keyword) => {
        if (!keyword.includes('#1') && keyword !== '') return []
        return [{
          id: 'ext-1',
          label: '@#1 教材：缓存与 TTL',
          preview: 'TTL 过期后触发回源更新',
          ref: { kind: 'source', id: 'src-1', revision: 1 },
        }]
      },
      onSelectExternalReference: (candidate) => { state.selectedExt = candidate },
    })
  })

  const highlight = page.locator('[data-highlight-id="fb-1"]')
  await expect(highlight).toBeVisible()
  await highlight.click()

  await page.evaluate(() => {
    const editor = (window as unknown as Record<string, { setHighlights: (h: unknown[]) => void }>).__e3Editor
    editor.setHighlights([{ id: 'fb-1', quote: '关键步骤', severity: 'high', resolved: true }])
  })
  await expect(page.locator('[data-highlight-id="fb-1"]')).toHaveCount(0)

  const textbox = page.getByRole('textbox', { name: '可视笔记' })
  await textbox.click()
  await textbox.press('Control+End')
  await page.keyboard.insertText('@#1')
  const extOption = page.getByRole('option', { name: /@#1 教材：缓存与 TTL/ })
  await expect(extOption).toBeVisible()
  await extOption.click()

  await page.keyboard.press('Control+Shift+Enter')

  const e3State = await page.evaluate(() => (window as unknown as Record<string, unknown>).__e3State as {
    selectedExt: { id: string; ref: { kind: string; id: string } } | null
    clickedHighlight: string | null
    finishedMarkdown: string | null
  })
  expect(e3State.clickedHighlight).toBe('fb-1')
  expect(e3State.selectedExt?.id).toBe('ext-1')
  expect(e3State.selectedExt?.ref.kind).toBe('source')
  expect(e3State.finishedMarkdown).toContain('@#1 教材：缓存与 TTL')
})
