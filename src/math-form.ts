import { DOMSerializer, type Schema } from '@milkdown/kit/prose/model'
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

function expressionFields(doc: Document, value: string): MathFormFields {
  const { field, input } = makeField(doc, '表达式', value, 6000)
  return {
    element: field,
    latex: () => input.value.trim() || undefined,
    focus() {
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    },
  }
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
  { editing, nested }: { editing: boolean; nested: boolean },
) {
  const fields = 'matrix' in content ? matrixFields(doc, content.matrix)
    : 'expression' in content ? expressionFields(doc, content.expression)
    : templateFields(doc, content.fields)
  const form = doc.createElement('form')
  form.className = 'study-math-template'
  form.setAttribute('aria-label', label)
  const title = doc.createElement('strong')
  title.textContent = label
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
  form.append(title, fields.element, preview, help, actions)
  form.addEventListener('submit', (event) => event.preventDefault())
  const serializer = DOMSerializer.fromSchema(schema)

  function render(): string | undefined {
    const latex = fields.latex()
    preview.replaceChildren()
    if (latex) {
      const formula = schema.nodes.math_inline.create({ value: latex })
      preview.append(serializer.serializeNode(formula))
    }
    const valid = latex && !preview.querySelector('.katex-error')
    help.textContent = valid ? '#M 找符号 · Tab 换字段 · Enter 确认'
      : '请补齐字段或检查公式输入。'
    return valid ? latex : undefined
  }

  return { element: form, focus: fields.focus, submit, cancel, render }
}
