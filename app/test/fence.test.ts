import { describe, expect, it } from 'vitest'
import { fenceMd, splitFences } from '../src/shared/fence'
import { docToMd, mdToDoc } from '../src/shared/markdown'
import { toPlainText } from '../src/shared/exportNotes'

const flow = 'flowchart LR\n  A[Sales] --> B[Onboarding]'
const types = (md: string, o = {}) => mdToDoc(md, o).content!.map((n) => n.type)

describe('fenced blocks in Markdown', () => {
  it('reads a ```mermaid block as a fence and writes it back the same', () => {
    const md = `Handoff:\n\n\`\`\`mermaid\n${flow}\n\`\`\`\n\n- next step`
    const doc = mdToDoc(md)
    expect(types(md)).toEqual(['paragraph', 'paragraph', 'fence', 'paragraph', 'bulletList'])
    expect(doc.content![2].attrs).toEqual({ language: 'mermaid', source: flow, pending: false })
    expect(docToMd(doc)).toBe(md)
  })
  it('keeps code exactly: no lists, headings, emphasis or backslashes made of it', () => {
    const code = '# not a heading\n- not a bullet\nconst a = b * c_d[0]'
    const md = '```js\n' + code + '\n```'
    expect(mdToDoc(md).content).toEqual([{ type: 'fence', attrs: { language: 'js', source: code, pending: false } }])
    expect(docToMd(mdToDoc(md))).toBe(md)
  })
  it('reads ~~~ and longer fences, closed only by a fence as long', () => {
    expect(splitFences('~~~\nx\n~~~')).toEqual([{ language: '', source: 'x', pending: false }])
    expect(splitFences('````md\n```\ninner\n```\n````')).toEqual([{ language: 'md', source: '```\ninner\n```', pending: false }])
  })
  it('writes a fence longer than the backticks inside it', () => {
    expect(fenceMd('md', '```\ninner\n```')).toBe('````md\n```\ninner\n```\n````')
  })
  it('leaves an unclosed fence as text, and text without fences as before', () => {
    expect(types('```mermaid\nflowchart LR')).not.toContain('fence')
    const md = '# Title\n\n- one\n  - two\n\n**bold** text'
    expect(docToMd(mdToDoc(md))).toBe(md)
  })
  it('while streaming, a block still being written is pending, and only the end is tidied as streaming', () => {
    expect(splitFences('Here:\n```mermaid\nflowchart LR\n  A -->', true)).toEqual([{ text: 'Here:' }, { language: 'mermaid', source: 'flowchart LR\n  A -->', pending: true }])
    // the blank line before a finished block stays while what follows it streams
    expect(types('Intro\n\n```js\nx\n```\nmore', { streaming: true })).toEqual(['paragraph', 'paragraph', 'fence', 'paragraph'])
  })
  it('copies a block as plain text with the note', () => {
    expect(toPlainText('Flow:\n```mermaid\n' + flow + '\n```')).toBe('Flow:\n' + flow)
  })
})
