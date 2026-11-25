// Adapted from Baram v0.8.0's ai-diff.ts (Apache-2.0).
// Modified to render a Markdown preview outside the editor without applying individual changes.
import diff from 'fast-diff'

interface TextChange {
  from: number
  to: number
  replacement: string
}

function computeHunks(before: string, after: string): TextChange[] {
  const changes: TextChange[] = []
  let offset = 0
  let change: TextChange | undefined
  for (const [operation, text] of diff(before, after)) {
    if (operation === diff.EQUAL) {
      offset += text.length
      change = undefined
      continue
    }
    if (!change) {
      change = { from: offset, to: offset, replacement: '' }
      changes.push(change)
    }
    if (operation === diff.DELETE) {
      offset += text.length
      change.to = offset
    } else {
      change.replacement += text
    }
  }
  return changes
}

export function showFormatDiff(preview: HTMLElement, before: string, after: string) {
  const fragment = document.createDocumentFragment()
  let offset = 0
  for (const change of computeHunks(before, after)) {
    fragment.append(before.slice(offset, change.from))
    if (change.from < change.to) {
      const removed = document.createElement('del')
      removed.textContent = before.slice(change.from, change.to)
      fragment.append(removed)
    }
    if (change.replacement) {
      const added = document.createElement('ins')
      added.textContent = change.replacement
      fragment.append(added)
    }
    offset = change.to
  }
  fragment.append(before.slice(offset))
  preview.replaceChildren(fragment)
}
