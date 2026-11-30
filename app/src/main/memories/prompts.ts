import { KINDS, asKind, type Fact, type Kind } from '../../shared/memories'

/**
 * Fork addition: what a model is asked to learn for memories, and how its answer is read. One fact per line, in a plain form
 * a small local model keeps to better than JSON:  KIND | SUBJECT | FACT   or   UPDATE F12 | FACT.
 */

export type Learned = { op: 'add'; kind: Kind; subject: string; text: string } | { op: 'update'; id: number; text: string } | { op: 'supersede'; id: number; text: string }

const known = (facts: Fact[]) => facts.length
  ? ['What you already know (each with its number):', ...facts.map((f) => `F${f.id} [${f.kind}] ${f.subject ? f.subject + ': ' : ''}${f.text}`)]
  : ['You know nothing about this yet.']

const how = [
  'Write one fact per line, in this form:',
  'KIND | SUBJECT | FACT',
  `KIND is one of: ${KINDS.join(', ')} ("me" is the person themself). SUBJECT is a person's full name, a project's or company's name, or "me".`,
  'Each FACT is one short sentence that makes sense on its own later, with names and dates written out (never "he", "this", "next week"), and the thing itself named: which survey, study, client or product (never "a survey" or "the project" when the meeting says which).',
  'To correct or bring up to date something already known, write instead:',
  'UPDATE F12 | the fact as it is now',
  'When a new decision replaces an earlier one (a changed price, date, scope or plan), keep the old one as history by writing instead:',
  'SUPERSEDES F12 | the new decision',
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

/** fork: a note the person wrote in a folder (docs/), or their running log there */
export function notePrompt(n: { title: string; date: string; kind: 'note' | 'log'; folders: string[]; body: string }, facts: Fact[], me: string): string {
  return [
    `You keep a memory of everything ${me || 'the person'} learns, to help them in later meetings.`, '',
    `${n.kind === 'log' ? 'Their running log' : 'A note they wrote'}: ${n.title || 'Untitled'} (last changed ${n.date})`,
    ...(n.folders.length ? [`Filed in: ${n.folders.join(', ')}`] : []),
    '<note>', n.body.trim(), '</note>', '',
    ...known(facts), '',
    'Write what is worth remembering from this note. These are their own words: what they decided, plan, think or heard.',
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
    const sup = /^SUPERSEDES?\s+F?(\d+)\s*\|\s*(.+)$/i.exec(line)
    if (sup) { if (knownIds.has(Number(sup[1])) && sup[2].trim()) out.push({ op: 'supersede', id: Number(sup[1]), text: sup[2].trim() }); continue }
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

/** the memories part of an Ask prompt: the facts that bear on the question */
export function recallText(facts: Fact[], day: (ms: number) => string): string {
  if (!facts.length) return ''
  const line = (f: Fact) => {
    const from = f.sources.at(-1)
    return `- ${f.kind === 'me' ? 'About the person: ' : f.subject ? `${f.subject}: ` : ''}${f.text}${from ? ` (${from.type === 'you' ? 'they told you' : `from "${from.title}"`}, ${day(from.at)})` : ''}`
  }
  return ['What you know from their earlier meetings and conversations (it may be out of date: what the meeting itself says comes first):', ...facts.map(line)].join('\n')
}

/*
 * "remember that …" / "forget …" said to Ask, in the many ways people say it. Words only, no model: a lead-in
 * ("hey", "please", "can you", "I want you to") is passed over, then a command either opens the message ("keep in
 * mind that …", "save to memory: …"), wraps it ("save … to memory") or closes it ("…, remember that").
 */
const MEMORY = String.raw`(?:your\s+|my\s+|the\s+)?memor(?:y|ies)`
const INTO_MEMORY = String.raw`(?:to|in|into)\s+${MEMORY}`
const SAVE = String.raw`(?:save|store|add|put|keep|commit|write)`
/** what may end a message after the command: a full stop, a closing bracket */
const END = String.raw`[\s.!)]*$`
const SEP = String.raw`[\s:,;.!(—–-]+`
const LEADING_SEP = new RegExp(`^${SEP}`)
const FILLER = /^(?:(?:hey|hi|ok(?:ay)?|so|also|and|oh|btw|fyi|yogurt)\b[\s,!.:-]*)+/i
const ASKING = /^(?:can|could|would|will)\s+you\s+(?:please\s+)?/i
const POLITE = /^(?:(?:please|pls|i(?:\s+(?:want|need|would\s+like)|'d\s+like)\s+you\s+to|make\s+sure\s+(?:you|to)|be\s+sure\s+to|try\s+to)\s+)+/i
/** opening a message: the verb, then what to keep */
const REMEMBER_LEAD = new RegExp(String.raw`^(?:remember|retain|memori[sz]e|keep\s+in\s+mind|bear\s+in\s+mind|(?:don'?t|do\s+not|never)\s+forget|(?:take|make|keep)\s+(?:a\s+)?note(?:\s+of)?|note(?=\s+that\b|\s*:)|${SAVE}\s+(?:this\s+|that\s+|it\s+)?${INTO_MEMORY})((?:\s+(?:that|this|the\s+following))?${SEP}[\s\S]+)$`, 'i')
/** wrapping it: "save … to memory" */
const REMEMBER_WRAP = new RegExp(String.raw`^${SAVE}\s+([\s\S]+?)\s+${INTO_MEMORY}${END}`, 'i')
/**
 * closing it: "…, remember that" / "… (save this to memory)". What comes before ends on a letter or the like, so a
 * long run of dashes or dots is walked once, not from each of its characters.
 */
const REMEMBER_TAIL = new RegExp(String.raw`^([\s\S]*?[^\s,;.!(—–-])\s*[,;.!(—–-]+\s*(?:please\s+)?(?:(?:remember|note|save|store|memori[sz]e)\s+(?:that|this|it)(?:\s+(?:to|in)\s+${MEMORY})?|keep\s+(?:that|this|it)\s+in\s+mind|remember|(?:save|add)\s+(?:to|in)\s+${MEMORY})(?:,?\s*please)?${END}`, 'i')
const FORGET_LEAD = new RegExp(String.raw`^(?:forget|stop\s+remembering|unlearn|(?:remove|delete|erase)\s+from\s+${MEMORY})((?:\s+(?:that|about|this))?${SEP}[\s\S]+)$`, 'i')
const FORGET_WRAP = new RegExp(String.raw`^(?:remove|delete|erase|drop|clear)\s+([\s\S]+?)\s+from\s+${MEMORY}${END}`, 'i')
/** tried in this order: the first that finds something wins */
const RULES = [
  ['remember', REMEMBER_LEAD], ['remember', REMEMBER_WRAP], ['forget', FORGET_LEAD], ['forget', FORGET_WRAP], ['remember', REMEMBER_TAIL],
] as const
/** "remember what …" / "remember when …": asking what is remembered, not saying something to keep */
const QUESTION = /^(?:what|who|whom|whose|when|where|why|how|which|whether|if)\b/i

/** the text alone: no "that" or "this:" before it, no full stop or "please" after */
const tidy = (s: string) => s.replace(/^(?:(?:that|about)\s+|(?:this|the\s+following)\s*(?:[:,-]\s*|$))/i, '').replace(/(?:,?\s*please)?[\s.!?)]+$/i, '').trim()

/** "remember that …" / "forget …" said to Ask: what to do, and about what; null for anything else (a question) */
export function memoryCommand(text: string): { op: 'remember' | 'forget'; what: string } | null {
  let s = text.trim().replace(/[‘’]/g, "'").replace(FILLER, '')
  // "can you remember …?" asks a question unless it says what to keep ("that …", "…: …")
  const askedAsQuestion = ASKING.test(s) && /\?\s*$/.test(text)
  s = s.replace(ASKING, '').replace(POLITE, '')
  for (const [op, rule] of RULES) {
    const raw = rule.exec(s)?.[1]
    if (raw === undefined || (askedAsQuestion && !/^\s*(?:that\b|[:,-])/i.test(raw))) continue
    const body = raw.replace(LEADING_SEP, ''), what = tidy(body)
    if (what.length > 1 && !QUESTION.test(body)) return { op, what }
  }
  return null
}
