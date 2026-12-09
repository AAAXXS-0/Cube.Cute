import katex from 'katex'
import type { EditorHighlight } from './highlights.ts'
import { renderMermaidSvg } from './mermaid.ts'
import { diagramSignatureFromCode } from './mermaid-fold.ts'

export interface StaticMarkdownRenderOptions {
  mermaidFolds?: readonly string[]
  highlights?: readonly EditorHighlight[]
  onHighlightClick?: (highlightId: string) => void
}

const refStartTag = /<wbr\s+id="study-ref-[a-f0-9]{24}"\s*\/?>/g
const refEndComment = /<!--\s*study-ref-end:study-ref-[a-f0-9]{24}\s*-->/g
const fenceOpen = /^ {0,3}(`{3,}|~{3,})(.*)$/
const headingLine = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/
const hrLine = /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/
const ulLine = /^ {0,3}[-*+]\s+(.*)$/
const olLine = /^ {0,3}\d{1,9}[.)]\s+(.*)$/
const quoteLine = /^ {0,3}>\s?(.*)$/

function stripReferenceMarkers(text: string): string {
  return text.replace(refStartTag, '').replace(refEndComment, '')
}

function renderMathNode(doc: Document, latex: string, displayMode: boolean): HTMLElement {
  const span = doc.createElement(displayMode ? 'div' : 'span')
  span.className = displayMode ? 'study-static-math-block' : 'study-static-math-inline'
  span.innerHTML = katex.renderToString(latex, { throwOnError: false, displayMode })
  return span
}

function appendInline(doc: Document, parent: HTMLElement, raw: string) {
  const text = stripReferenceMarkers(raw)
  let i = 0
  let buffer = ''
  const flush = () => {
    if (buffer) {
      parent.append(doc.createTextNode(buffer))
      buffer = ''
    }
  }

  while (i < text.length) {
    // Escaped character
    if (text[i] === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!$>~|]/.test(text[i + 1])) {
      buffer += text[i + 1]
      i += 2
      continue
    }
    // Inline code
    if (text[i] === '`') {
      const tickMatch = text.slice(i).match(/^`+/)
      const ticks = tickMatch![0]
      const close = text.indexOf(ticks, i + ticks.length)
      if (close > i) {
        flush()
        const code = doc.createElement('code')
        code.textContent = text.slice(i + ticks.length, close).trim()
        parent.append(code)
        i = close + ticks.length
        continue
      }
    }
    // Display math $$...$$ inline
    if (text.startsWith('$$', i)) {
      const close = text.indexOf('$$', i + 2)
      if (close > i + 2) {
        flush()
        parent.append(renderMathNode(doc, text.slice(i + 2, close).trim(), true))
        i = close + 2
        continue
      }
    }
    // Inline math $...$
    if (text[i] === '$' && text[i + 1] !== '$') {
      let close = i + 1
      while (close < text.length) {
        if (text[close] === '\\') { close += 2; continue }
        if (text[close] === '$' && text[close - 1] !== '\\') break
        close++
      }
      if (close < text.length && close > i + 1) {
        flush()
        parent.append(renderMathNode(doc, text.slice(i + 1, close), false))
        i = close + 1
        continue
      }
    }
    // Strong **...** or __...__
    if (text.startsWith('**', i) || text.startsWith('__', i)) {
      const marker = text.slice(i, i + 2)
      const close = text.indexOf(marker, i + 2)
      if (close > i + 2) {
        flush()
        const strong = doc.createElement('strong')
        appendInline(doc, strong, text.slice(i + 2, close))
        parent.append(strong)
        i = close + 2
        continue
      }
    }
    // Emphasis *...* or _..._
    if ((text[i] === '*' || text[i] === '_') && text[i + 1] !== text[i] && text[i + 1] && !/\s/.test(text[i + 1])) {
      const marker = text[i]
      let close = i + 1
      while (close < text.length) {
        if (text[close] === '\\') { close += 2; continue }
        if (text[close] === marker && !/\s/.test(text[close - 1])) break
        close++
      }
      if (close < text.length && close > i + 1) {
        flush()
        const em = doc.createElement('em')
        appendInline(doc, em, text.slice(i + 1, close))
        parent.append(em)
        i = close + 1
        continue
      }
    }
    // Link [label](url)
    if (text[i] === '[') {
      const closeBracket = text.indexOf(']', i + 1)
      if (closeBracket > i && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2)
        if (closeParen > closeBracket + 1) {
          flush()
          const label = text.slice(i + 1, closeBracket)
          const href = text.slice(closeBracket + 2, closeParen).trim()
          const a = doc.createElement('a')
          const refMatch = href.match(/^#(study-ref-[a-f0-9]{24})$/)
          if (refMatch) {
            a.className = 'study-reference-link'
            a.dataset.referenceLink = refMatch[1]
            a.href = href
          } else {
            a.href = href
            a.target = '_blank'
            a.rel = 'noopener noreferrer'
          }
          a.textContent = label
          parent.append(a)
          i = closeParen + 1
          continue
        }
      }
    }
    buffer += text[i]
    i++
  }
  flush()
}

function isTableDivider(line: string): boolean {
  return /^\|?(?:\s*:?-+:?\s*\|)+\s*(?::?-+:?\s*\|?)?$/.test(line.trim())
}

function splitTableRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
}

function applyHighlights(root: HTMLElement, highlights: readonly EditorHighlight[]) {
  const active = highlights.filter((item) => !item.resolved && item.quote.trim().length > 0)
  if (!active.length) return
  const doc = root.ownerDocument
  for (const item of active) {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement
        if (!parent || parent.closest('.katex, code, pre, .study-mermaid-summary, .study-mermaid-preview, mark[data-highlight-id]')) {
          return NodeFilter.FILTER_REJECT
        }
        return NodeFilter.FILTER_ACCEPT
      },
    })
    let node: Text | null
    while ((node = walker.nextNode() as Text | null)) {
      const value = node.nodeValue ?? ''
      const idx = value.indexOf(item.quote)
      if (idx < 0) continue
      const before = value.slice(0, idx)
      const after = value.slice(idx + item.quote.length)
      const mark = doc.createElement('mark')
      mark.className = `study-feedback-highlight study-highlight-${item.severity}`
      mark.dataset.highlightId = item.id
      mark.dataset.severity = item.severity
      if (item.category) mark.dataset.category = item.category
      mark.textContent = item.quote
      const fragment = doc.createDocumentFragment()
      if (before) fragment.append(doc.createTextNode(before))
      fragment.append(mark)
      if (after) fragment.append(doc.createTextNode(after))
      node.replaceWith(fragment)
      break
    }
  }
}

export async function renderStudyMarkdownStatic(
  markdown: string,
  options: StaticMarkdownRenderOptions = {},
): Promise<HTMLElement> {
  const doc = document
  const wrapper = doc.createElement('div')
  wrapper.className = 'study-static-markdown milkdown'
  const container = doc.createElement('div')
  container.className = 'ProseMirror study-static-document'
  wrapper.append(container)

  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const foldedSet = new Set(options.mermaidFolds ?? [])
  const mermaidOccurrences = new Map<string, number>()
  const pendingMermaid: Array<{ target: HTMLElement; code: string }> = []

  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    // Blank line
    if (!trimmed) { i++; continue }

    // Pure reference boundary comment/wbr line
    if (!stripReferenceMarkers(trimmed)) { i++; continue }

    // Display math block $$ ... $$
    if (trimmed.startsWith('$$')) {
      const rest = trimmed.slice(2)
      if (rest.endsWith('$$') && rest.length > 2) {
        container.append(renderMathNode(doc, rest.slice(0, -2).trim(), true))
        i++
        continue
      }
      const mathLines: string[] = []
      if (rest) mathLines.push(rest)
      i++
      while (i < lines.length && !lines[i].trim().endsWith('$$')) {
        mathLines.push(lines[i])
        i++
      }
      if (i < lines.length) {
        const last = lines[i].trim().slice(0, -2)
        if (last) mathLines.push(last)
        i++
      }
      container.append(renderMathNode(doc, mathLines.join('\n').trim(), true))
      continue
    }

    // Fenced code block
    const fence = line.match(fenceOpen)
    if (fence) {
      const marker = fence[1]
      const lang = fence[2].trim().toLowerCase()
      const codeLines: string[] = []
      i++
      while (i < lines.length) {
        const closeMatch = lines[i].match(fenceOpen)
        if (closeMatch && closeMatch[1][0] === marker[0] && closeMatch[1].length >= marker.length && !closeMatch[2].trim()) {
          i++
          break
        }
        codeLines.push(lines[i])
        i++
      }
      const code = codeLines.join('\n')
      if (lang === 'mermaid') {
        const sig = diagramSignatureFromCode(code)
        const occ = mermaidOccurrences.get(sig) ?? 0
        mermaidOccurrences.set(sig, occ + 1)
        const key = `${sig}:${occ}`
        const folded = foldedSet.has(key)

        const block = doc.createElement('div')
        block.className = 'study-mermaid-block'
        const summary = doc.createElement('div')
        summary.className = 'study-mermaid-summary'
        const toggle = doc.createElement('span')
        toggle.className = 'study-mermaid-toggle'
        toggle.setAttribute('aria-expanded', String(!folded))
        toggle.textContent = `${folded ? '▸' : '▾'}Mermaid 流程图`
        summary.append(toggle)
        block.append(summary)

        if (!folded && code.trim()) {
          const preview = doc.createElement('div')
          preview.className = 'study-mermaid-preview'
          preview.setAttribute('role', 'img')
          preview.setAttribute('aria-label', 'Mermaid 流程图')
          block.append(preview)
          pendingMermaid.push({ target: preview, code: code.trim() })
        }
        container.append(block)
      } else {
        const pre = doc.createElement('pre')
        const codeEl = doc.createElement('code')
        if (lang) codeEl.className = `language-${lang}`
        codeEl.textContent = code
        pre.append(codeEl)
        container.append(pre)
      }
      continue
    }

    // Heading
    const heading = line.match(headingLine)
    if (heading) {
      const h = doc.createElement(`h${heading[1].length}`)
      appendInline(doc, h, heading[2] ?? '')
      container.append(h)
      i++
      continue
    }

    // Horizontal rule
    if (hrLine.test(line)) {
      container.append(doc.createElement('hr'))
      i++
      continue
    }

    // Table
    if (line.includes('|') && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
      const table = doc.createElement('table')
      const thead = doc.createElement('thead')
      const headRow = doc.createElement('tr')
      for (const cell of splitTableRow(line)) {
        const th = doc.createElement('th')
        appendInline(doc, th, cell)
        headRow.append(th)
      }
      thead.append(headRow)
      table.append(thead)
      i += 2
      const tbody = doc.createElement('tbody')
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        const row = doc.createElement('tr')
        for (const cell of splitTableRow(lines[i])) {
          const td = doc.createElement('td')
          appendInline(doc, td, cell)
          row.append(td)
        }
        tbody.append(row)
        i++
      }
      table.append(tbody)
      container.append(table)
      continue
    }

    // Blockquote
    if (quoteLine.test(line)) {
      const bq = doc.createElement('blockquote')
      const quoteLines: string[] = []
      while (i < lines.length && quoteLine.test(lines[i])) {
        quoteLines.push(lines[i].replace(quoteLine, '$1'))
        i++
      }
      const p = doc.createElement('p')
      appendInline(doc, p, quoteLines.join('\n'))
      bq.append(p)
      container.append(bq)
      continue
    }

    // Unordered list
    if (ulLine.test(line)) {
      const ul = doc.createElement('ul')
      while (i < lines.length && ulLine.test(lines[i])) {
        const li = doc.createElement('li')
        const itemText = lines[i].replace(ulLine, '$1')
        const task = itemText.match(/^\[( |x|X)\]\s+(.*)$/)
        if (task) {
          const box = doc.createElement('input')
          box.type = 'checkbox'
          box.disabled = true
          box.checked = task[1].toLowerCase() === 'x'
          li.append(box, ' ')
          appendInline(doc, li, task[2])
        } else {
          appendInline(doc, li, itemText)
        }
        ul.append(li)
        i++
      }
      container.append(ul)
      continue
    }

    // Ordered list
    if (olLine.test(line)) {
      const ol = doc.createElement('ol')
      while (i < lines.length && olLine.test(lines[i])) {
        const li = doc.createElement('li')
        appendInline(doc, li, lines[i].replace(olLine, '$1'))
        ol.append(li)
        i++
      }
      container.append(ol)
      continue
    }

    // Paragraph
    const paraLines: string[] = []
    while (
      i < lines.length && lines[i].trim()
      && !fenceOpen.test(lines[i]) && !headingLine.test(lines[i]) && !hrLine.test(lines[i])
      && !ulLine.test(lines[i]) && !olLine.test(lines[i]) && !quoteLine.test(lines[i])
      && !lines[i].trim().startsWith('$$')
    ) {
      paraLines.push(lines[i])
      i++
    }
    const p = doc.createElement('p')
    appendInline(doc, p, paraLines.join(' '))
    container.append(p)
  }

  for (const { target, code } of pendingMermaid) {
    try {
      target.innerHTML = await renderMermaidSvg(code)
    } catch {
      target.dataset.invalid = 'true'
      target.textContent = '流程图暂时无法渲染。'
    }
  }

  if (options.highlights?.length) {
    applyHighlights(container, options.highlights)
  }

  if (options.onHighlightClick) {
    const onHighlightClick = options.onHighlightClick
    wrapper.addEventListener('click', (event) => {
      if (!(event.target instanceof Element)) return
      const mark = event.target.closest<HTMLElement>('[data-highlight-id]')
      const id = mark?.dataset.highlightId
      if (id) onHighlightClick(id)
    })
  }

  return wrapper
}
