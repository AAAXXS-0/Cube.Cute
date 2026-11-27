import { DOMSerializer, type Schema } from '@milkdown/kit/prose/model'
import type { MathfieldElement } from 'mathlive'
import { matrixGridLimit, matrixLatex, parseMatrix, type MathMatrix } from './math-matrix.ts'
import type { MathFields } from './math-symbols.ts'

export type MathFormContent = { fields: MathFields } | { matrix: MathMatrix } | { expression: string }

interface MathFormFields {
  element: HTMLElement
  focus(): void
  latex(): string | undefined
}

function makeField(doc: Document, label: string, value: string, maxLength = 240) {
  const field = doc.createElement('label')
  field.textContent = label
  const input = doc.createElement('input')
  input.type = 'text'
  input.value = value
  input.maxLength = maxLength
  input.spellcheck = false
  input.autocomplete = 'off'
  input.dataset.mathField = ''
  field.append(input)
  return { field, input }
}

function templateFields(doc: Document, template: MathFields): MathFormFields {
  const element = doc.createElement('div')
  element.className = 'study-math-fields'
  const inputs = template.fields.map(({ label, value }) => {
    const { field, input } = makeField(doc, label, value)
    input.addEventListener('focus', () => input.select())
    element.append(field)
    return input
  })
  return {
    element,
    focus: () => inputs[0]?.focus(),
    latex() {
      const values = inputs.map((input) => input.value.trim())
      return values.every(Boolean) ? template.latex(values) : undefined
    },
  }
}

function matrixFields(doc: Document, matrix: MathMatrix): MathFormFields {
  const element = doc.createElement('div')
  element.className = 'study-math-fields'
  const controls = doc.createElement('div')
  controls.className = 'study-math-matrix-controls'
  const grid = doc.createElement('div')
  grid.className = 'study-math-matrix-grid'
  grid.setAttribute('role', 'group')
  grid.setAttribute('aria-label', '矩阵单元格')
  element.append(controls, grid)
  const values = matrix.cells.map((row) => [...row])
  let inputs: HTMLInputElement[][] = []

  function sizeControl(label: string, value: number): HTMLSelectElement {
    const field = doc.createElement('label')
    const select = doc.createElement('select')
    for (let number = 1; number <= matrixGridLimit; number++) {
      const option = doc.createElement('option')
      option.textContent = String(number)
      select.append(option)
    }
    select.value = String(value)
    field.append(label, select)
    controls.append(field)
    select.addEventListener('change', resize)
    return select
  }

  const rows = sizeControl('行数', matrix.cells.length)
  const columns = sizeControl('列数', matrix.cells[0].length)

  function resize() {
    const restoreFocus = grid.contains(doc.activeElement)
    inputs.forEach((row, index) => {
      values[index] ??= []
      row.forEach((input, column) => { values[index][column] = input.value })
    })
    const width = Number(columns.value)
    grid.replaceChildren()
    grid.style.setProperty('--study-matrix-columns', String(width))
    inputs = Array.from({ length: Number(rows.value) }, (_, row) => Array.from({ length: width }, (_, column) => {
      const { input } = makeField(doc, '', values[row]?.[column] ?? '')
      input.setAttribute('aria-label', `第 ${row + 1} 行第 ${column + 1} 列`)
      input.addEventListener('focus', () => input.select())
      grid.append(input)
      return input
    }))
    if (restoreFocus) inputs[0]?.[0]?.focus()
  }

  resize()
  return {
    element,
    focus: () => inputs[0]?.[0]?.focus(),
    latex() {
      const cells = inputs.map((row) => row.map((input) => input.value.trim()))
      const latex = matrixLatex({ ...matrix, cells })
      const parsed = parseMatrix(latex)
      if (parsed?.cells.length === cells.length && parsed.cells[0].length === cells[0].length) return latex
    },
  }
}

export function createMathForm(doc: Document, schema: Schema, label: string, content: MathFormContent,
  { editing, nested, original }: { editing: boolean; nested: boolean; original?: string },
) {
  let fields = 'matrix' in content ? matrixFields(doc, content.matrix)
    : 'fields' in content ? templateFields(doc, content.fields) : undefined
  type Mode = 'visual' | 'expression' | 'fields'
  let mode: Mode = editing || !fields ? 'visual' : 'fields'
  let draft = original ?? ('expression' in content ? content.expression : fields?.latex() ?? '')
  let loadedDraft: string | undefined
  let mathfield: MathfieldElement | undefined
  let loading = false
  let message = ''
  let lookupSelection: MathfieldElement['selection'] | undefined

  const form = doc.createElement('form')
  form.className = 'study-math-template'
  form.setAttribute('aria-label', label)
  const title = doc.createElement('strong')
  title.textContent = label
  const modes = doc.createElement('div')
  modes.className = 'study-math-modes'
  modes.setAttribute('role', 'group')
  modes.setAttribute('aria-label', '公式编辑方式')
  const panels = doc.createElement('div')
  const fieldPanel = doc.createElement('div')
  if (fields) fieldPanel.append(fields.element)
  const source = makeField(doc, '表达式', draft, 6000)
  const visual = doc.createElement('div')
  visual.className = 'study-math-visual'
  const visualSurface = doc.createElement('div')
  const find = doc.createElement('button')
  find.className = 'study-math-find'
  find.type = 'button'
  find.textContent = '#M 找符号'
  const lookup = makeField(doc, '公式符号搜索', '')
  lookup.input.dataset.mathLookup = ''
  lookup.field.hidden = true
  visual.append(visualSurface, find, lookup.field)
  panels.append(fieldPanel, source.field, visual)
  const preview = doc.createElement('div')
  preview.className = 'study-math-template-preview'
  const help = doc.createElement('p')
  const actions = doc.createElement('div')
  actions.className = 'study-math-form-actions'
  const cancel = doc.createElement('button')
  cancel.type = 'button'
  cancel.textContent = nested ? '返回' : '取消'
  const submit = doc.createElement('button')
  submit.type = 'button'
  submit.textContent = editing ? '保存公式' : '插入公式'
  actions.append(cancel, submit)
  form.append(title, modes, panels, preview, help, actions)
  form.addEventListener('submit', (event) => event.preventDefault())
  const serializer = DOMSerializer.fromSchema(schema)
  const modeButtons = new Map<Mode, HTMLButtonElement>()
  for (const [key, name] of [
    ['visual', '可视'], ['expression', '表达式'], ['fields', 'matrix' in content ? '矩阵网格' : '模板字段'],
  ] as const) {
    if (key === 'fields' && !fields) continue
    const button = doc.createElement('button')
    button.type = 'button'
    button.textContent = name
    button.addEventListener('click', () => switchMode(key))
    modeButtons.set(key, button)
    modes.append(button)
  }

  function currentValue() {
    return mode === 'fields' ? fields?.latex() ?? '' : mode === 'expression' ? source.input.value : draft
  }

  function gridFor(value: string): MathMatrix | undefined {
    if (!('matrix' in content)) return
    const matrix = parseMatrix(value)
    if (matrix && matrix.cells.length <= matrixGridLimit && matrix.cells[0].length <= matrixGridLimit) return matrix
  }

  function showMode() {
    fieldPanel.hidden = mode !== 'fields'
    source.field.hidden = mode !== 'expression'
    visual.hidden = mode !== 'visual'
    preview.hidden = mode === 'visual'
    for (const [key, button] of modeButtons) button.setAttribute('aria-pressed', String(key === mode))
  }

  function render(): string | undefined {
    const latex = currentValue().trim()
    preview.replaceChildren()
    if (latex) {
      const formula = schema.nodes.math_inline.create({ value: latex })
      preview.append(serializer.serializeNode(formula))
    }
    const valid = latex && !preview.querySelector('.katex-error')
    const fieldsButton = modeButtons.get('fields')
    if (fieldsButton) fieldsButton.disabled = mode !== 'fields' && fields?.latex() !== latex && !gridFor(latex)
    find.hidden = !mathfield
    help.textContent = message || (mode === 'visual'
      ? loading ? '正在加载可视公式编辑器…'
        : valid ? '点击算式定位 · #M 找符号 · Enter 确认' : '请检查公式，或打开表达式继续编辑。'
      : valid ? '#M 找符号 · Tab 换字段 · Enter 确认' : '请补齐字段或检查公式输入。')
    return valid ? latex : undefined
  }

  function startSearch() {
    if (!mathfield || mode !== 'visual') return
    lookupSelection = structuredClone(mathfield.selection)
    lookup.input.value = '#M'
    lookup.field.hidden = false
    lookup.input.setSelectionRange(2, 2)
    lookup.input.focus()
  }

  function finishSearch(input: HTMLInputElement, latex?: string): boolean {
    if (input !== lookup.input || !mathfield || !lookupSelection) return false
    const selection = lookupSelection
    lookupSelection = undefined
    lookup.input.blur()
    lookup.field.hidden = true
    mathfield.focus()
    mathfield.selection = selection
    if (latex !== undefined) {
      if (mathfield.insert(latex, { format: 'latex', selectionMode: 'after' })) {
        loadedDraft = draft = mathfield.getValue()
      } else message = '这段内容暂时无法插入当前光标，可在表达式里编辑。'
    }
    render()
    return true
  }

  async function focusVisual() {
    if (loading) return
    if (!mathfield) {
      loading = true
      render()
      try {
        const { createMathLiveField } = await import('./math-live.ts')
        if (!form.isConnected || mode !== 'visual') return
        mathfield = createMathLiveField({
          change(value) {
            loadedDraft = draft = value
            message = ''
          },
          search: startSearch,
          cancel: () => cancel.click(),
          save: () => submit.click(),
        })
        visualSurface.append(mathfield)
      } catch {
        if (form.isConnected && mode === 'visual') openExpression('可视编辑器暂时无法打开，草稿在表达式里可继续编辑。')
        return
      } finally {
        loading = false
      }
    }
    if (loadedDraft !== draft) {
      try {
        mathfield.setValue(draft, { format: 'latex', silenceNotifications: true })
        if (mathfield.errors.length) throw new Error('MathLive could not parse the draft')
        loadedDraft = draft
        mathfield.position = mathfield.lastOffset
        mathfield.resetUndo()
      } catch {
        openExpression('可视编辑暂时无法读入该写法，草稿在表达式里可继续编辑。')
        return
      }
    }
    render()
    mathfield.focus()
  }

  function openExpression(hint = '') {
    mode = 'expression'
    message = hint
    source.input.value = draft
    showMode()
    render()
    source.input.focus()
    source.input.setSelectionRange(draft.length, draft.length)
  }

  function switchMode(next: Mode) {
    if (next === mode) { focus(); return }
    const value = currentValue()
    if (mode === 'fields' && !value) {
      message = '请填完当前字段，再切换编辑方式。'
      render()
      return
    }
    if (next === 'fields' && value.trim() !== fields?.latex()) {
      const matrix = gridFor(value)
      if (!matrix) return
      fields = matrixFields(doc, matrix)
      fieldPanel.replaceChildren(fields.element)
    }
    draft = value
    lookupSelection = undefined
    lookup.field.hidden = true
    message = ''
    if (next === 'expression') { openExpression(); return }
    mode = next
    showMode()
    focus()
    render()
  }

  function focus() {
    if (mode === 'fields') fields?.focus()
    else if (mode === 'expression') source.input.focus()
    else void focusVisual()
  }

  find.addEventListener('pointerdown', (event) => event.preventDefault())
  find.addEventListener('click', startSearch)
  form.addEventListener('input', () => { message = '' })
  showMode()
  return { element: form, focus, submit, cancel, render, finishSearch }
}
