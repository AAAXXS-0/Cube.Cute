export interface MathMatrix {
  environment: string
  cells: string[][]
}

export const matrixGridLimit = 10

export function matrixLatex({ environment, cells }: MathMatrix): string {
  const body = cells.map((row) => row.join('&')).join('\\\\')
  return String.raw`\begin{${environment}}${body}\end{${environment}}`
}

export function parseMatrix(latex: string): MathMatrix | undefined {
  const match = latex.trim().match(/^\\begin\{(matrix|[pbBvV]matrix)\}([\s\S]*)\\end\{\1\}$/u)
  if (!match) return
  const [, environment, body] = match
  const cells: string[][] = [[]]
  const nested: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < body.length; index++) {
    const character = body[index]
    if (character === '\\') {
      const command = body.slice(index).match(/^\\(begin|end)\{([a-z*]+)\}/iu)
      if (command) {
        if (command[1] === 'begin') nested.push(command[2])
        else if (nested.pop() !== command[2]) return
        index += command[0].length - 1
        continue
      }
      if (depth === 0 && nested.length === 0 && body[index + 1] === '\\') {
        if (/^\s*\[/u.test(body.slice(index + 2))) return
        cells.at(-1)!.push(body.slice(start, index).trim())
        cells.push([])
        start = index + 2
      }
      index++
    } else if (character === '{') depth++
    else if (character === '}') {
      if (--depth < 0) return
    } else if (character === '%') return
    else if (character === '&' && depth === 0 && nested.length === 0) {
      cells.at(-1)!.push(body.slice(start, index).trim())
      start = index + 1
    }
  }
  if (depth || nested.length) return
  cells.at(-1)!.push(body.slice(start).trim())
  if (cells.some((row) => row.length !== cells[0].length)) return
  return { environment, cells }
}
