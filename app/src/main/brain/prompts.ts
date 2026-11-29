import { KINDS, asKind, type Fact, type Kind } from '../../shared/brain'

/**
 * Fork addition: what the brain asks a model to learn, and how it reads the answer. One fact per line, in a plain form
 * a small local model keeps to better than JSON:  KIND | SUBJECT | FACT   or   UPDATE F12 | FACT.
 */

export type Learned = { op: 'add'; kind: Kind; subject: string; text: string } | { op: 'update'; id: number; text: string }

const known = (facts: Fact[]) => facts.length
  ? ['What you already know (each with its number):', ...facts.map((f) => `F${f.id} [${f.kind}] ${f.subject ? f.subject + ': ' : ''}${f.text}`)]
  : ['You know nothing about this yet.']

const how = [
  'Write one fact per line, in this form:',
  'KIND | SUBJECT | FACT',
  `KIND is one of: ${KINDS.join(', ')} ("me" is the person themself). SUBJECT is a person's full name, a project's or company's name, or "me".`,
  'Each FACT is one short sentence that makes sense on its own later, with names and dates written out (never "he", "this", "next week").',
  'To correct or bring up to date something already known, write instead:',
  'UPDATE F12 | the fact as it is now',
  'Only what will still matter in a later meeting: who people are and what they do, projects and where they stand, decisions, who will do what by when, and what the person prefers or is working on. No small talk, nothing obvious, nothing already known unless it changed. Never make anything up.',
  'At most 15 lines, nothing else. If there is nothing worth keeping, write NONE.',
]

/** a finished meeting: its summary and the person's notes (the transcript's start when there is no summary) */
export function meetingPrompt(m: { title: string; date: string; people: string[]; summary: string; mine: string }, facts: Fact[], me: string): string {
  return [
    `You keep a memory of everything ${me || 'the person'} learns from their meetings, to help them in later ones.`, '',
    `Meeting: ${m.title || 'Untitled'} (${m.date})`,
    `People: ${m.people.length ? m.people.join(', ') : 'not known'}`,
    '<summary>', m.summary.trim() || '(none)', '</summary>',
    ...(m.mine.trim() ? ['Notes the person wrote themselves:', '<my_notes>', m.mine.trim(), '</my_notes>'] : []), '',
    ...known(facts), '',
    'Write what is worth remembering from this meeting.',
    ...how,
  ].join('\n')
}

/** new turns of an Ask conversation: what the person said there, not the answers drawn from their meetings */
export function conversationPrompt(turns: Array<{ question: string; answer: string }>, facts: Fact[], me: string): string {
  return [
    `You keep a memory of what ${me || 'the person'} tells you, to help them later.`, '',
    'Part of a chat they had with you about their meetings:',
    ...turns.flatMap((t) => ['<they_asked>', t.question, '</they_asked>', '<you_answered>', t.answer, '</you_answered>']), '',
    ...known(facts), '',
    'Write what the person told you or confirmed that is worth remembering: things about themselves, people, projects, decisions, what they prefer.',
    'Your own answers came from their meetings, which are remembered already: leave those out unless the person corrected or added to them.',
    ...how,
  ].join('\n')
}

/** a model's answer as facts: lines it can't read are left out */
export function parseLearned(answer: string, knownIds: Set<number>): Learned[] {
  const out: Learned[] = []
  for (const raw of answer.split('\n')) {
    const line = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()
    if (!line || /^none\.?$/i.test(line)) continue
    const up = /^UPDATE\s+F?(\d+)\s*\|\s*(.+)$/i.exec(line)
    if (up) { if (knownIds.has(Number(up[1])) && up[2].trim()) out.push({ op: 'update', id: Number(up[1]), text: up[2].trim() }); continue }
    const parts = line.split('|').map((p) => p.trim())
    if (parts.length < 3) continue
    const text = parts.slice(2).join(' | ').trim()
    if (!text) continue
    out.push({ op: 'add', kind: asKind(parts[0].toLowerCase().replace(/[^a-z]/g, '')) ?? 'other', subject: /^me$/i.test(parts[1]) ? '' : parts[1], text })
  }
  return out.slice(0, 20)
}

/** the brain's part of an Ask prompt: what it knows that bears on the question */
export function recallText(facts: Fact[], day: (ms: number) => string): string {
  if (!facts.length) return ''
  const line = (f: Fact) => {
    const from = f.sources.at(-1)
    return `- ${f.kind === 'me' ? 'About the person: ' : f.subject ? `${f.subject}: ` : ''}${f.text}${from ? ` (${from.type === 'you' ? 'they told you' : `from "${from.title}"`}, ${day(from.at)})` : ''}`
  }
  return ['What you know from their earlier meetings and conversations (it may be out of date: what the meeting itself says comes first):', ...facts.map(line)].join('\n')
}

const REMEMBER = /^\s*(?:please\s+)?(?:remember|keep in mind|don'?t forget|note that)(?:\s+that)?[\s:,-]+([\s\S]+)$/i
const FORGET = /^\s*(?:please\s+)?forget(?:\s+that|\s+about)?[\s:,-]+([\s\S]+)$/i
/** "remember that …" / "forget …" said to Ask: what to do, and about what; null for anything else */
export function brainCommand(text: string): { op: 'remember' | 'forget'; what: string } | null {
  const m = REMEMBER.exec(text) ?? FORGET.exec(text)
  return m ? { op: REMEMBER.test(text) ? 'remember' : 'forget', what: m[1].trim().replace(/[.!]+$/, '') } : null
}
