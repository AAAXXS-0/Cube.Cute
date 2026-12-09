import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { formulaForCue } from '../src/math-symbols.ts'
import { localCompletion } from '../src/assistant.ts'
import { diagramSignatureFromCode } from '../src/mermaid-fold.ts'

test('formulaForCue handles local math templates independently of prose cues', () => {
  assert.equal(formulaForCue('分数：'), '$\\frac{a}{b}$')
  assert.equal(formulaForCue('矩阵：'), '$\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}$')
  assert.equal(formulaForCue('例如'), undefined)
  assert.equal(formulaForCue('复盘：'), undefined)
})

test('localCompletion handles prose cues only when prose completion is active', () => {
  const prose = localCompletion({ prefix: '例如', context: '先读取题目。再检查结果。' })
  assert.ok(prose && prose.includes('先读取题目'))
  const review = localCompletion({ prefix: '复盘：', context: '' })
  assert.ok(review && review.includes('卡住了'))
})

test('diagramSignatureFromCode produces stable FNV-1a hashes across line endings', () => {
  const lf = 'flowchart TD\n  A --> B'
  const crlf = 'flowchart TD\r\n  A --> B\r\n'
  assert.equal(diagramSignatureFromCode(lf), diagramSignatureFromCode(crlf))
})

test('package.json exports pure-frontend editor entry and stylesheet', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.exports['.'], './src/editor.ts')
  assert.equal(pkg.exports['./style.css'], './src/editor.css')
})
