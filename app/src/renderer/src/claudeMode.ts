import { CLAUDE_PREFIX, viaClaude } from '../../shared/claude'
import './fork.css'

/**
 * Fork addition: Ask's Claude switch. Questions go to Claude with the "/claude" prefix, which is also how they are
 * saved. A thread keeps the switch as it was last set in it; never set, the way its last question went; with no
 * question yet, the way the switch was last left on this Mac.
 */
const KEY = 'yogurt.askWithClaude'
const read = (key: string): string | null => { try { return localStorage.getItem(key) } catch { return null } }
const write = (key: string, value: string): void => { try { localStorage.setItem(key, value) } catch { /* private window: not kept */ } }

/** the switch as last set in this thread, when it was */
export const pickedFor = (id: string): boolean | undefined => { const v = id ? read(`${KEY}:${id}`) : null; return v === null ? undefined : v === '1' }

/** remembers the switch for this thread, and as the start for new ones */
export const rememberClaude = (id: string, on: boolean): void => { if (id) write(`${KEY}:${id}`, on ? '1' : '0'); write(KEY, on ? '1' : '0') }

/** a thread never switched: the way its last question went, or the remembered start for one with none */
export const threadOnClaude = (turns: Array<{ question: string }>): boolean => turns.length ? viaClaude(turns.at(-1)!.question).claude : read(KEY) === '1'

/** the question as sent: with the prefix when the switch is on (once) */
export const sendAs = (question: string, claude: boolean): string => claude && !viaClaude(question).claude ? `${CLAUDE_PREFIX} ${question}` : question
