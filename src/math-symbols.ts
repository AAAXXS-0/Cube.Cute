// The symbol table and keyword ranking are adapted from Baram v0.8.0 (Apache-2.0).
// Modified for Chinese search and combined with the editor's LaTeX templates.
export interface MathFields {
  fields: readonly { label: string; value: string }[]
  latex(values: string[]): string
}

export interface MathChoice {
  label: string
  glyph: string
  keywords: string
  latex?: string
  template?: MathFields | 'matrix'
}

function differential(value: string): string {
  const object = /^(?:\p{L}|\\[a-z]+)$/iu.test(value) ? value : `(${value})`
  return String.raw`\mathrm{d}${object}`
}

const templates: MathChoice[] = [
  {
    label: '分数', glyph: 'a⁄b', keywords: '分式 frac fraction', latex: String.raw`\frac{a}{b}`,
    template: {
      fields: [{ label: '分子', value: 'a' }, { label: '分母', value: 'b' }],
      latex: ([numerator, denominator]) => String.raw`\frac{${numerator}}{${denominator}}`,
    },
  },
  {
    label: '不定积分', glyph: '∫', keywords: '原函数 indefinite integral int', latex: String.raw`\int f(x)\,\mathrm{d}x`,
    template: {
      fields: [{ label: '被积函数', value: 'f(x)' }, { label: '微分对象', value: 'x' }],
      latex: ([integrand, variable]) => String.raw`\int ${integrand}\,${differential(variable)}`,
    },
  },
  {
    label: '定积分', glyph: '∫', keywords: '积分 integral definite int', latex: String.raw`\int_a^b f(x)\,\mathrm{d}x`,
    template: {
      fields: [
        { label: '下限', value: 'a' }, { label: '上限', value: 'b' },
        { label: '被积函数', value: 'f(x)' }, { label: '微分对象', value: 'x' },
      ],
      latex: ([lower, upper, integrand, variable]) => String.raw`\int_{${lower}}^{${upper}} ${integrand}\,${differential(variable)}`,
    },
  },
  {
    label: '根号', glyph: '√', keywords: '平方根 sqrt root', latex: String.raw`\sqrt{x}`,
    template: {
      fields: [{ label: '根号内', value: 'x' }],
      latex: ([radicand]) => String.raw`\sqrt{${radicand}}`,
    },
  },
  {
    label: '求和', glyph: '∑', keywords: '累加 summation sum sigma', latex: String.raw`\sum_{k=1}^n a_k`,
    template: {
      fields: [
        { label: '下标变量', value: 'k' }, { label: '起始值', value: '1' },
        { label: '上限', value: 'n' }, { label: '通项', value: 'a_k' },
      ],
      latex: ([variable, start, end, term]) => String.raw`\sum_{${variable}=${start}}^{${end}} ${term}`,
    },
  },
  {
    label: '极限', glyph: 'lim', keywords: 'lim limit', latex: String.raw`\lim_{x\to a} f(x)`,
    template: {
      fields: [{ label: '变量', value: 'x' }, { label: '趋近值', value: 'a' }, { label: '表达式', value: 'f(x)' }],
      latex: ([variable, to, expression]) => String.raw`\lim_{${variable}\to ${to}} ${expression}`,
    },
  },
  { label: '矩阵', glyph: '▦', keywords: 'matrix pmatrix', latex: String.raw`\begin{pmatrix}a&b\\c&d\end{pmatrix}`, template: 'matrix' },
  {
    label: '下标', glyph: 'xₙ', keywords: '角标 下角标 sub subscript index', latex: 'x_{n}',
    template: {
      fields: [{ label: '底字', value: 'x' }, { label: '下标', value: 'n' }],
      latex: ([base, subscript]) => `{${base}}_{${subscript}}`,
    },
  },
  {
    label: '上标', glyph: 'xⁿ', keywords: '角标 上角标 sup superscript power', latex: 'x^{n}',
    template: {
      fields: [{ label: '底字', value: 'x' }, { label: '上标', value: 'n' }],
      latex: ([base, superscript]) => `{${base}}^{${superscript}}`,
    },
  },
  {
    label: '对数', glyph: 'log', keywords: '常用对数 log logarithm', latex: String.raw`\log_b x`,
    template: {
      fields: [{ label: '底数', value: 'b' }, { label: '真数', value: 'x' }],
      latex: ([base, argument]) => String.raw`\log_{${base}} ${argument}`,
    },
  },
]

const operators: MathChoice[] = [
  { label: '积分符', glyph: '∫', keywords: '积分 积分号 int integral', latex: String.raw`\int` },
  { label: '拉普拉斯算子 ∇²', glyph: '∇²', keywords: '拉普拉斯 laplace laplacian nabla', latex: String.raw`\nabla^2` },
  { label: '拉普拉斯算子 Δ', glyph: 'Δ', keywords: '拉普拉斯 laplace laplacian delta', latex: String.raw`\Delta` },
  { label: '达朗贝尔算子', glyph: '□', keywords: '达朗贝尔 达朗伯尔 波算子 dalembert d-alembert box', latex: String.raw`\Box` },
  { label: '自然对数符', glyph: 'ln', keywords: '对数 自然对数 ln logarithm', latex: String.raw`\ln` },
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
const choices = [...templates, ...operators, ...symbols]

export function formulaForCue(prefix: string): string | undefined {
  if (!/[：:]$/u.test(prefix)) return
  const text = prefix.slice(0, -1)
  const match = templates.find(({ label, keywords }) =>
    [label, ...keywords.split(' ')].some((term) => /\p{Script=Han}/u.test(term) && text.endsWith(term)),
  )
  if (match?.latex) return `$${match.latex}$`
}

export function searchMathSymbols(query: string): MathChoice[] {
  const term = query.trim().normalize('NFKC').replace(/^\\/u, '').toLowerCase()
  if (!term) return choices.slice()
  return choices.map((choice) => {
    const words = [choice.label, choice.glyph, ...choice.keywords.split(' ')].map((word) => word.normalize('NFKC').toLowerCase())
    const rank = words.includes(term) ? 0
      : words.some((word) => word.startsWith(term)) ? 1
      : words.some((word) => word.includes(term)) ? 2 : Infinity
    return { choice, rank }
  }).filter(({ rank }) => Number.isFinite(rank))
    .sort((a, b) => a.rank - b.rank)
    .map(({ choice }) => choice)
}
