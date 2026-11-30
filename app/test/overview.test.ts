import { describe, expect, it } from 'vitest'
import { folderFacts, folderSummaryPrompt, nameWords, overviewOf, tidySummary, type Places } from '../src/main/memories/overview'
import type { Fact, Source } from '../src/shared/memories'

let n = 0
const fact = (kind: Fact['kind'], subject: string, text: string, sources: Source[]): Fact => ({ id: ++n, kind, subject, text, sources, createdAt: 1, updatedAt: 1, edited: false })
const meeting = (id: string, at = 10): Source => ({ type: 'meeting', id, title: id, at })
const acme = { id: 'f-acme', name: 'Acme renewal' }, pricing = { id: 'f-pricing', name: 'Q1 pricing' }
const places: Places = new Map([
  ['meeting:kickoff', [acme]],
  ['meeting:sync', [acme, pricing]],
  ['note:log', [acme]],
])

describe('folder overview (fork: memories/overview.ts)', () => {
  it('takes a folder name’s meaningful words', () => {
    expect(nameWords('Acme renewal')).toEqual(['acme', 'renewal'])
    expect(nameWords('Q1 pricing')).toEqual(['pricing'])
    expect(nameWords('The Misc meetings')).toEqual([])
  })
  it('gives a fact to the folders of the meeting or note it came from', () => {
    const a = fact('decision', 'Acme', 'Two-year term.', [meeting('kickoff')])
    const b = fact('commitment', 'Dan', 'Send redlines by Friday.', [{ type: 'note', id: 'log', title: 'Log', at: 5 }])
    const c = fact('project', 'Hiring', 'Two roles open.', [meeting('elsewhere')])
    expect(folderFacts([a, b, c], acme, places)).toEqual([a, b])
    expect(folderFacts([a, b, c], pricing, places)).toEqual([])
  })
  it('sorts facts from a meeting in several folders by what they mention, or gives them to all', () => {
    const aboutAcme = fact('decision', 'Acme', 'Acme renewal is two years.', [meeting('sync')])
    const aboutPricing = fact('decision', 'Pricing', 'Pricing goes up 5% in Q1.', [meeting('sync')])
    const neither = fact('commitment', 'Dan', 'Dan sends the deck.', [meeting('sync')])
    expect(folderFacts([aboutAcme, aboutPricing, neither], acme, places)).toEqual([aboutAcme, neither])
    expect(folderFacts([aboutAcme, aboutPricing, neither], pricing, places)).toEqual([aboutPricing, neither])
  })
  it('takes facts told directly only when their subject is the folder’s thing', () => {
    const you: Source = { type: 'you', title: 'You', at: 3 }
    const yes = fact('project', 'Acme renewal', 'Legal review pending.', [you])
    const no = fact('person', 'Priya', 'Priya runs legal.', [you])
    const me = fact('me', '', 'I prefer mornings.', [you])
    expect(folderFacts([yes, no, me], acme, places)).toEqual([yes])
  })
  it('asks for a short, current summary and tidies the answer', () => {
    const { prompt: p, given } = folderSummaryPrompt('Acme renewal', [fact('decision', 'Acme', 'Two-year term.', [meeting('kickoff')])], () => 'Nov 21')
    expect(given).toHaveLength(1)
    expect(p).toContain('"Acme renewal"')
    expect(p).toContain('[1] (decision) Acme: Two-year term. (Nov 21)')
    expect(p).toContain('never write "a survey"'.replace('never', 'Never'))
    expect(p).toContain('End each sentence with the numbers of the facts it rests on')
    expect(p).not.toContain('<context>')
    // fork: the person's context for the folder steers it, and is never cited
    const withContext = folderSummaryPrompt('Acme renewal', given, () => 'Nov 21', 'Priya is our champion; focus on pricing.').prompt
    expect(withContext).toContain('<context>\nPriya is our champion; focus on pricing.\n</context>')
    expect(withContext).toContain('never cite it')
    expect(withContext.indexOf('</facts>')).toBeLessThan(withContext.indexOf('<context>'))
    expect(tidySummary('## Where it stands\nWhere it stands: "A two-year term\n is agreed."')).toBe('A two-year term is agreed.')
    expect(tidySummary('x '.repeat(500)).length).toBeLessThanOrEqual(701)
  })
  it('builds the overview: decisions and commitments newest first, and a timeline', () => {
    const old = fact('decision', 'Acme', 'Price is $40k.', [meeting('kickoff', 10)])
    const fresh = fact('decision', 'Acme', 'Price is $36k.', [meeting('sync', 20)])
    const todo = fact('commitment', 'Dan', 'Send redlines.', [meeting('sync', 20)])
    const o = overviewOf({ folderId: acme.id, facts: [old, fresh, todo], summary: null, writing: true,
      meetings: [{ id: 'kickoff', title: 'Kickoff', at: 10 }], notes: [{ id: 'log', title: 'Log', at: 30 }] })
    expect(o.decisions.map(f => f.text)).toEqual(['Price is $36k.', 'Price is $40k.'])
    expect(o.commitments.map(f => f.text)).toEqual(['Send redlines.'])
    expect(o.timeline.map(t => `${t.type}:${t.title}`)).toEqual(['note:Log', 'decision:Price is $36k.', 'meeting:Kickoff', 'decision:Price is $40k.'])
    expect(o).toMatchObject({ facts: 3, writing: true, summary: null })
  })
})

describe('folder ideas (fork: memories/overview.ts)', () => {
  const m = (id: string): Source => ({ type: 'meeting', id, title: id, at: 1 })
  it('suggests a project heard in three meetings, not a person, not one a folder covers, not one turned down', async () => {
    const { folderIdeas } = await import('../src/main/memories/overview')
    const facts = [
      fact('project', 'Acme renewal', 'In legal.', [m('a'), m('b')]),
      fact('decision', 'acme renewal', 'Two years.', [m('c')]),
      fact('project', 'Sponsor portal', 'SSO later.', [m('a'), m('b'), m('c'), m('d')]),
      fact('person', 'Priya Shah', 'Runs legal.', [m('a')]),
      fact('commitment', 'Priya Shah', 'Sends redlines.', [m('a'), m('b'), m('c')]),
      fact('project', 'Hiring', 'Two roles.', [m('a'), m('b')]),
      fact('project', 'Gone', 'Trashed meetings.', [m('x'), m('y'), m('z')]),
    ]
    const live = (id: string) => !['x', 'y', 'z'].includes(id)
    expect(folderIdeas(facts, [], new Set(), live)).toEqual([{ name: 'Sponsor portal', meetingIds: ['a', 'b', 'c', 'd'] }, { name: 'Acme renewal', meetingIds: ['a', 'b', 'c'] }])
    expect(folderIdeas(facts, [{ name: 'Portal work' }], new Set(['acme renewal']), live)).toEqual([])
  })
})

describe('decision log and Ask (fork: memories/overview.ts)', () => {
  it('lists every decision newest first, with its folders and who was in its meetings', async () => {
    const { decisionLog } = await import('../src/main/memories/overview')
    const a = fact('decision', 'Acme', 'Acme renewal is two years.', [meeting('sync', 20)])
    const b = fact('decision', 'Hiring', 'Hire two engineers.', [meeting('elsewhere', 30)])
    const c = fact('project', 'Acme', 'In legal.', [meeting('kickoff', 40)])
    const log = decisionLog([a, b, c], [acme, pricing], places, (id) => id === 'sync' ? ['Priya', 'Dan'] : [])
    expect(log.map(e => e.fact.text)).toEqual(['Hire two engineers.', 'Acme renewal is two years.'])
    expect(log[1]).toMatchObject({ folders: [{ id: acme.id }], people: ['Dan', 'Priya'] })
    expect(log[0]).toMatchObject({ folders: [], people: [] })
  })
  it('finds the folders a question names, and writes their overview for Ask', async () => {
    const { namedFolders, folderRecallText } = await import('../src/main/memories/overview')
    expect(namedFolders('Where are we on the Acme renewal?', [acme, pricing, { id: 'x', name: 'Misc' }])).toEqual([acme])
    expect(namedFolders('what about pricing for q1', [acme, pricing])).toEqual([pricing])
    expect(namedFolders('acme', [acme])).toEqual([])
    const text = folderRecallText('Acme renewal', 'Two years agreed.', [fact('decision', 'Acme', 'Two years.', [meeting('sync', 20)])], () => 'Nov 21')
    expect(text).toContain('About the folder "Acme renewal"')
    expect(text).toContain('Where it stands: Two years agreed.')
    expect(text).toContain('- Two years. (Nov 21)')
  })
})

describe('waiting on others (fork: overviewOf mine)', () => {
  it("leaves out the person's own commitments, which are their to-dos", () => {
    const own = fact('commitment', '', 'Send redlines.', [meeting('sync', 20)])
    const named = fact('commitment', 'Daniel Oh', 'Book the room.', [meeting('sync', 20)])
    const theirs = fact('commitment', 'Bo Park', 'Draft the deck.', [meeting('sync', 20)])
    const base = { folderId: acme.id, facts: [own, named, theirs], summary: null, writing: false, meetings: [], notes: [] }
    expect(overviewOf(base).commitments).toHaveLength(3)
    expect(overviewOf({ ...base, mine: (s: string) => s === 'Daniel Oh' }).commitments.map(f => f.text)).toEqual(['Draft the deck.'])
  })
})

describe('summary citations (fork: memories/overview.ts)', () => {
  it('renumbers the marks in order of first use, keeps the facts behind them, and drops marks naming nothing', async () => {
    const { citeSummary } = await import('../src/main/memories/overview')
    const { uncited } = await import('../src/shared/citations')
    const a = fact('decision', 'Brand survey', 'The Q1 brand survey is re-fielded in January.', [meeting('sync', 20)])
    const b = fact('project', 'Brand survey', 'Results looked implausible.', [meeting('kickoff', 10)])
    const c = fact('commitment', 'Dan', 'Dan updates the brand list.', [meeting('sync', 20)])
    const out = citeSummary('The survey is re-fielded in January [3][1]. Results were implausible [2] [9]. Dan owns the list [3, 3].', [a, b, c])
    expect(out.text).toBe('The survey is re-fielded in January[1, 2]. Results were implausible[3]. Dan owns the list[1].')
    expect(out.cites).toEqual([c.id, a.id, b.id])
    expect(uncited(out.text)).toBe('The survey is re-fielded in January. Results were implausible. Dan owns the list.')
    expect(citeSummary('No marks at all.', [a])).toEqual({ text: 'No marks at all.', cites: [] })
    expect(citeSummary('Only made up [7].', [a])).toEqual({ text: 'Only made up.', cites: [] })
  })
  it('files a fact added in a folder there and nowhere else, whatever its subject', () => {
    const added = fact('decision', 'Q1 pricing', 'Procurement handles the paperwork.', [{ type: 'folder', id: acme.id, title: 'Acme renewal', at: 5 }])
    expect(folderFacts([added], acme, places)).toEqual([added])
    expect(folderFacts([added], pricing, places)).toEqual([])
  })
})
