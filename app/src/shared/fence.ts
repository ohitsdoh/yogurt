/**
 * Fork addition: fenced code blocks (```lang … ```) in notes and answers. markdown.ts has no code blocks of its own, so
 * code read as prose came out with lists, headings and emphasis made of it, and backslashes added once edited. Each
 * fence becomes a `fence` node instead, kept exactly; a ```mermaid one is a diagram (renderer/src/components/Diagram.tsx).
 */

export type Part = { text: string } | { language: string; source: string; pending: boolean }

/** an opening fence: three or more ` or ~, and a language (CommonMark allows up to three spaces before it) */
const OPEN = /^ {0,3}(`{3,}|~{3,})[\t ]*([\w+#.-]*)[\t ]*$/

/**
 * The Markdown in order: text, and the fenced blocks between it. A block still being written (no closing fence yet) is
 * pending while streaming; otherwise an unclosed fence stays text, as it was.
 */
export function splitFences(md: string, streaming = false): Part[] {
  const parts: Part[] = []
  let text: string[] = []
  let open: { fence: string; language: string; line: string; body: string[] } | undefined
  for (const line of md.replace(/\r\n?/g, '\n').split('\n')) {
    if (open) {
      const close = line.trim()
      if (close.length >= open.fence.length && close === close[0].repeat(close.length) && close[0] === open.fence[0]) {
        parts.push({ language: open.language, source: open.body.join('\n'), pending: false })
        open = undefined
      } else open.body.push(line)
      continue
    }
    const m = OPEN.exec(line)
    if (!m) { text.push(line); continue }
    if (text.length) parts.push({ text: text.join('\n') })
    text = []
    open = { fence: m[1], language: m[2].toLowerCase(), line, body: [] }
  }
  if (open) {
    if (streaming) parts.push({ language: open.language, source: open.body.join('\n'), pending: true })
    else text.push(open.line, ...open.body)
  }
  if (text.length) parts.push({ text: text.join('\n') })
  return parts
}

/** a block as Markdown again: a fence longer than any run of backticks inside it */
export function fenceMd(language: string, source: string): string {
  const fence = '`'.repeat(Math.max(3, ...[...source.matchAll(/^ {0,3}(`{3,})/gm)].map((m) => m[1].length + 1)))
  return `${fence}${language}\n${source}\n${fence}`
}

/** the language that is drawn as a diagram */
export const isDiagram = (language: string): boolean => language === 'mermaid'
