import { describe, expect, it } from 'vitest'
import { askNotes, notesRequest, setNotesSaver } from '../src/main/askNotes'

describe('notesRequest', () => {
  it('finds a request to add to the notes', () => {
    expect(notesRequest('add the pricing discussion to my notes', 'm')).toBe('add')
    expect(notesRequest('Put the action items in my notes', 'm')).toBe('add')
    expect(notesRequest('can you jot down the launch date in the notes?', 'm')).toBe('add')
  })
  it('finds a request to change the notes', () => {
    expect(notesRequest('clean up my notes', 'm')).toBe('edit')
    expect(notesRequest('remove the part about hiring from my notes', 'm')).toBe('edit')
    expect(notesRequest('rewrite the notes as bullets', 'm')).toBe('edit')
  })
  it('leaves questions and everything else alone', () => {
    expect(notesRequest('what did I write in my notes?', 'm')).toBeNull()
    expect(notesRequest('did I add the date to my notes', 'm')).toBeNull()
    expect(notesRequest('summarize my notes', 'm')).toBeNull()
    expect(notesRequest('what did we decide about pricing?', 'm')).toBeNull()
    expect(notesRequest('draft an email to Adam', 'm')).toBeNull()
  })
  it('undo only after an edit it can undo', () => {
    expect(notesRequest('undo', 'never-edited')).toBeNull()
  })
})

describe('askNotes', () => {
  const setup = (mine: string, answer: string, result: 'saved' | 'busy' = 'saved') => {
    const saved: string[] = []
    let notes = mine
    setNotesSaver((_id, md) => { if (result === 'saved') { saved.push(md); notes = md } return result })
    const meeting = { id: 'm1', title: 'Pricing', attendees: [], state: 'done' }
    const d = {
      store: { meeting: () => meeting as never, notes: () => ({ mine: notes, enhanced: null, edited: false }) as never, segments: () => [], segmentHits: () => [] },
      queue: { enqueue: async (job: (s: AbortSignal) => Promise<void>) => job(new AbortController().signal) },
      model: { llm: async () => ({ contextSize: 16000, count: async (t: string[]) => t.map(() => 1), chat: async () => answer }) as never },
    }
    const run = async (q: string, history: Array<{ question: string; answer: string }> = []) => { let out = ''; for await (const t of askNotes(d, 'm1', q, history)) out += t; return out }
    return { saved, run, notes: () => notes }
  }
  it('adds to the end of the notes, and undo takes it out', async () => {
    const s = setup('- my point', '- Price is $40 a seat')
    expect(await s.run('add the price to my notes')).toContain('Added to your notes')
    expect(s.notes()).toBe('- my point\n\n- Price is $40 a seat')
    expect(notesRequest('undo', 'm1')).toBe('undo')
    expect(await s.run('undo')).toContain('back the way they were')
    expect(s.notes()).toBe('- my point')
  })
  it('writes the notes again for a change, without the code fence', async () => {
    const s = setup('messy notes', '```markdown\n- Tidy notes\n```')
    expect(await s.run('clean up my notes')).toContain('Updated your notes')
    expect(s.notes()).toBe('- Tidy notes')
  })
  it('copies the diagram just drawn exactly, without asking a model', async () => {
    const s = setup('- point', 'a model answer that must not be used')
    const answer = 'Here:\n\n```mermaid\nflowchart LR\n  A --> B\n```'
    expect(await s.run('add that diagram to my notes', [{ question: 'draw the flow', answer }])).toContain('Added the diagram')
    expect(s.notes()).toBe('- point\n\n```mermaid\nflowchart LR\n  A --> B\n```')
  })
  it("never writes over typing that isn't saved yet", async () => {
    const s = setup('typing…', '- new', 'busy')
    expect(await s.run('add this to my notes')).toContain("aren't saved yet")
    expect(s.saved).toEqual([])
  })
})
