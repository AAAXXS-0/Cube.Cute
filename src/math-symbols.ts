// The symbol table and keyword ranking are adapted from Baram v0.8.0 (Apache-2.0).
// Modified for Chinese search and combined with the editor's LaTeX templates.
export interface MathChoice {
  label: string
  glyph: string
  keywords: string
  latex?: string
}

const templates: MathChoice[] = [
  { label: '分数', glyph: 'a⁄b', keywords: '分式 frac fraction', latex: String.raw`\frac{a}{b}` },
  { label: '不定积分', glyph: '∫', keywords: '原函数 indefinite integral', latex: String.raw`\int f(x)\,\mathrm{d}x` },
  { label: '定积分', glyph: '∫', keywords: '积分 integral definite', latex: String.raw`\int_a^b f(x)\,\mathrm{d}x` },
  { label: '根号', glyph: '√', keywords: '平方根 sqrt root', latex: String.raw`\sqrt{x}` },
  { label: '求和', glyph: '∑', keywords: '累加 summation sum sigma', latex: String.raw`\sum_{k=1}^n a_k` },
  { label: '极限', glyph: 'lim', keywords: 'limit', latex: String.raw`\lim_{x\to a} f(x)` },
  { label: '矩阵', glyph: '▦', keywords: 'matrix pmatrix', latex: String.raw`\begin{pmatrix}a&b\\c&d\end{pmatrix}` },
]

const table = `
∞ | 无穷大 | 无穷 无限 infinity inf
≤ | 小于等于 | 小于等于号 不大于 le lte leq
≥ | 大于等于 | 大于等于号 不小于 ge gte geq
≠ | 不等于 | 不等号 ne neq not equal
± | 正负号 | 加减号 pm plus minus
× | 乘号 | 乘法 times multiply
÷ | 除号 | 除法 divide
≈ | 约等于 | 近似 approx almost equal
≡ | 恒等 | 等价 同余 equiv identical
√ | 平方根符号 | 根号 sqrt root
∑ | 求和符号 | 求和 累加 sum sigma summation
∏ | 连乘符号 | 连乘 prod product
Δ | 大写 Delta | 增量 三角 delta change
π | 圆周率 | 派 pi
° | 度 | 角度 degree deg
μ | 微 | 均值 mu micro
‰ | 千分号 | 千分率 permille
∈ | 属于 | 元素 element
∀ | 任意 | 全称 forall all
∃ | 存在 | exists some
∧ | 逻辑与 | 且 and wedge
∨ | 逻辑或 | 或 or vee
¬ | 逻辑非 | 非 neg not
∩ | 交集 | cap intersect
∪ | 并集 | cup union
⊂ | 真子集 | 子集 subset
→ | 右箭头 | 趋于 arrow to
⇒ | 推出 | 蕴含 implies then
⇔ | 当且仅当 | 等价 充要 iff equivalent
`

const symbols: MathChoice[] = table.trim().split('\n').map((row) => {
  const [glyph, label, keywords] = row.split('|').map((value) => value.trim())
  return { glyph, label, keywords }
})
const choices = [...templates, ...symbols]
const limit = 8

export function formulaForCue(prefix: string): string | undefined {
  if (!/[：:]$/u.test(prefix)) return
  const text = prefix.slice(0, -1)
  const match = templates.find(({ label, keywords }) =>
    [label, ...keywords.split(' ')].some((term) => /\p{Script=Han}/u.test(term) && text.endsWith(term)),
  )
  if (match?.latex) return `$${match.latex}$`
}

export function searchMathSymbols(query: string): MathChoice[] {
  const term = query.trim().normalize('NFC').toLowerCase()
  if (!term) return choices.slice(0, limit)
  return choices.map((choice) => {
    const words = [choice.label.toLowerCase(), choice.glyph.toLowerCase(), ...choice.keywords.split(' ')]
    const rank = words.includes(term) ? 0
      : words.some((word) => word.startsWith(term)) ? 1
      : words.some((word) => word.includes(term)) ? 2 : Infinity
    return { choice, rank }
  }).filter(({ rank }) => Number.isFinite(rank))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map(({ choice }) => choice)
}
