import { describe, expect, it } from 'vitest'
import { folderSuggestionPrompt, parseFolderSuggestions, shouldSuggestFolder } from '../src/shared/folderSuggestion'

const folders = [{ id: 'a', name: 'Customers', examples: ['Fourth', 'Third', 'Second', 'First', 'Too old'] }]
describe('folder suggestion', () => {
  it('includes four newest examples and bounds the meeting details', () => {
    const prompt = folderSuggestionPrompt(folders, { title: 'Kickoff', attendees: [{ name: 'Alex' }], summary: 'x'.repeat(3000) })
    expect(prompt).toContain('Fourth')
    expect(prompt).toContain('First')
    expect(prompt).not.toContain('Too old')
    expect(prompt).toContain('Alex')
    expect(prompt).not.toContain('x'.repeat(1601))
  })
  it('asks for several folders, or none', () => {
    const prompt = folderSuggestionPrompt(folders, { title: 'Kickoff', attendees: [], summary: '' })
    expect(prompt).toContain('up to 3')
    expect(prompt).toContain('"folders"')
  })
  it('keeps exact, unambiguous names at confidence 0.6 or more, most confident first, at most three', () => {
    const many = [...folders, { id: 'b', name: 'Pricing', examples: [] }, { id: 'c', name: 'Hiring', examples: [] }, { id: 'd', name: 'Legal', examples: [] }]
    expect(parseFolderSuggestions('{"folders":[{"folder":"Customers","confidence":0.6}]}', folders)).toEqual([{ folderId: 'a', confidence: 0.6 }])
    // what a local model actually writes: the JSON inside a code fence
    expect(parseFolderSuggestions('```json\n{\n  "folders": [{"folder": "Pricing", "confidence": 0.7}, {"folder": "Customers", "confidence": 0.9}]\n}\n```', many))
      .toEqual([{ folderId: 'a', confidence: 0.9 }, { folderId: 'b', confidence: 0.7 }])
    expect(parseFolderSuggestions(JSON.stringify({ folders: many.map((f, i) => ({ folder: f.name, confidence: 0.9 - i / 100 })) }), many).map(p => p.folderId)).toEqual(['a', 'b', 'c'])
    // a bare list, and the older one-folder answer, still count
    expect(parseFolderSuggestions('Here you go: [{"folder":"Pricing","confidence":0.7},{"folder":"Customers","confidence":0.8}]', many).map(p => p.folderId)).toEqual(['a', 'b'])
    expect(parseFolderSuggestions('{"folder":"Customers","confidence":0.8}', folders)).toEqual([{ folderId: 'a', confidence: 0.8 }])
    expect(parseFolderSuggestions('{"folders":[{"folder":"Customers","confidence":0.9},{"folder":"Customers","confidence":0.8}]}', folders)).toHaveLength(1)
    for (const raw of ['junk', '```json\n{}\n```', '{"folders":[]}', '{"folders":[{"folder":"customers","confidence":1}]}', '{"folders":[{"folder":null,"confidence":1}]}',
      '{"folders":[{"folder":"Customers","confidence":0.59}]}', '{"folders":[{"folder":"Customers","confidence":"1"}]}', '{"folders":[{"folder":"Customers","confidence":2}]}'])
      expect(parseFolderSuggestions(raw, folders)).toEqual([])
    expect(parseFolderSuggestions('{"folders":[{"folder":"Customers","confidence":1}]}', [...folders, { ...folders[0], id: 'b' }])).toEqual([])
  })
  it('asks while some folder is still open to suggest, and only retries when the folder set changes', () => {
    const input = { candidates: 2, trashed: false, summary: true, recording: false, attempted: null, fingerprint: 'v1' } as const
    expect(shouldSuggestFolder(input)).toBe(true)
    for (const patch of [{ candidates: 0 }, { trashed: true }, { summary: false }, { recording: true }, { attempted: 'v1' }]) expect(shouldSuggestFolder({ ...input, ...patch })).toBe(false)
    expect(shouldSuggestFolder({ ...input, attempted: 'v0' })).toBe(true)
  })
})
