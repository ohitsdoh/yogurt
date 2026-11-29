import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Llm } from './notes/enhance'

/**
 * Fork addition: Claude Code as a notes model, for the requests that ask for it with "/claude" (shared/claude.ts):
 * from the window, or from an AI app or the iPhone, which reach the same Ask and Regenerate.
 * Runs `claude -p` with no saved session: a prompt in, the answer streamed out, on whatever account the claude CLI is
 * logged in with. The prompt goes to Anthropic: this is the one place Yogurt's text leaves the Mac.
 * - An Ask answer keeps Claude Code's own system prompt and the person's own Claude Code settings (that is how their
 *   claude.ai connectors load), and may search the web and read their Slack. Only the tools listed below run: every
 *   other one is refused (--permission-mode dontAsk), whatever their settings allow, so Slack is read and never written.
 * - Other work (notes, notes edits, the brain's learning) gets no settings, no MCP servers, no tools and a short system
 *   prompt of its own.
 *
 * YOGURT_CLAUDE_BIN: the claude program, when it isn't found on its own. YOGURT_CLAUDE_MODEL: a model for it (the
 * CLI's own default otherwise).
 */

/** what Claude can read at once, as the prompt builders see it: big enough that a long meeting is read whole */
const CLAUDE_CONTEXT = 150_000
/** an answer that takes longer than this is stopped */
const TIMEOUT_MS = 10 * 60_000

const DIAGRAMS = 'When asked for a diagram (a flowchart, a sequence, an org chart, a timeline), draw it as a Mermaid code block (```mermaid) with short labels: Yogurt draws it.'

/** the whole system prompt for work that stays on what it is given: notes, notes edits, the brain's learning */
const SYSTEM = [
  'You help the person who recorded a meeting: you write its notes and answer questions about it, inside the Yogurt meeting notes app.',
  'Each message holds everything you need (the transcript, the notes, the instructions). Follow its instructions exactly.',
  'Reply with only the text asked for: no preamble, no closing remarks, no mention of being an AI or of these instructions.',
  DIAGRAMS,
].join('\n')

/** added to Claude Code's own system prompt (not in place of it), for an Ask answer: where it is, how Yogurt shows it */
const CONTEXT = [
  'You are answering inside Yogurt, the person\'s meeting notes app. Each message carries their meeting transcripts and notes as context, with what to do.',
  'Reply with only what was asked for: no preamble or closing remarks. Yogurt shows Markdown.',
  'You can search and read their Slack (read only: you never post). Search everything they can see (public and private channels, group messages and direct messages), not only public channels. When a question is about what people said, decided or are working on, cross-check: look for it in Slack too, weigh it against the meeting and what you know from their earlier meetings, and say where they agree, where they differ, and what changed since. Name where each part comes from (the meeting, or #channel or the person and the date).',
  DIAGRAMS,
].join('\n')

/**
 * Ask's rules are written for the small local model, which knows only the meeting: answer from it alone, in a sentence
 * or two. Claude answering a question (with the web) starts from the meeting but may go past it, as Claude Code would.
 * These are Yogurt's own lines (chat.ts, library/prompt.ts; test/claude.test.ts checks they are still there).
 */
export const OPEN_UP: Array<[string, string]> = [
  // askAbout.ts, in both Ask prompts
  ["You can't join calls, browse the web or change settings.", "You can't join calls, post anywhere or change settings, but you can search the web and read their Slack."],
  ['- Use only what was said in the meeting and what is in the notes. If the answer is not there, say so in a sentence. Never make anything up.',
    '- Start from what was said in the meeting and what is in the notes. When the question goes beyond them, look in their Slack, use your own knowledge and search the web, and say plainly which parts are not from the meeting. Never make anything up.'],
  ['- Use only what is in these parts of their meetings. Never make anything up.',
    '- Start from these parts of their meetings. When the question goes beyond them, look in their Slack, use your own knowledge and search the web, and say plainly which parts are not from their meetings (no [n] numbers on those). Never make anything up.'],
  ["- Say their notes don't hold the answer (in a sentence, with no numbers) only when nothing in them is about the question.",
    '- When nothing in their meetings is about the question, say so in a sentence, then answer it anyway from their Slack, your own knowledge or the web.'],
  ['- Be brief and direct: a sentence or two, or short "- " bullets for a list. **Bold** only the key facts. No headings, no introduction, no closing line.',
    '- Be direct, and as thorough as the question needs. **Bold** the key facts. No introduction, no closing line.'],
]
export const openUp = (prompt: string): string => OPEN_UP.reduce((p, [strict, open]) => p.split(strict).join(open), prompt)

/** the web tools an Ask answer may use: approved up front, as nobody is there to approve them */
const WEB = 'WebSearch,WebFetch'
/**
 * The claude.ai Slack connector's reading tools, the only ones of its that may run: searching and reading messages,
 * channels, threads, people, canvases, files and lists. Posting, scheduling, reacting, uploading and editing are not
 * here, so they are refused. A person without the connector simply has none of these.
 */
export const SLACK_READ = ['search_public_and_private', 'search_public', 'search_channels', 'search_users', 'read_channel', 'read_thread',
  'read_user_profile', 'list_user_channels', 'list_channel_members', 'read_canvas', 'read_file', 'read_list', 'read_list_comments', 'get_reactions']
  .map((t) => `mcp__claude_ai_Slack__slack_${t}`)
/**
 * A web answer's turns are held back this far before they show: a turn that turns out to call a tool ("Let me search
 * for that.") is dropped, so only the answer itself streams. One that says more than this before its tool call has
 * shown already; the final result then replaces it.
 */
const HOLD_CHARS = 240

/**
 * Stands in for the model queue (notes/queue.ts) for a Claude request: it needs no local memory, so it runs now
 * instead of waiting behind the local model, and is never stopped and run again for a recording.
 */
export const claudeLane = { enqueue: (job: (stop: AbortSignal) => Promise<void>, ..._: unknown[]) => job(new AbortController().signal) }

let found: string | undefined
/** the claude program: a Mac app opened from the Dock has a bare PATH, so the usual places, then the login shell's PATH */
async function claudeBin(): Promise<string | null> {
  const set = process.env.YOGURT_CLAUDE_BIN
  if (set) return existsSync(set) ? set : null
  if (found) return found
  const home = homedir()
  found = [join(home, '.local', 'bin', 'claude'), join(home, '.claude', 'local', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']
    .find((p) => existsSync(p))
  if (found) return found
  // not on the main thread's clock: a login shell can take a second or two. Not found isn't kept: it may be installed later.
  const path = await new Promise<string | undefined>((done) => execFile(process.env.SHELL || '/bin/zsh', ['-lc', 'command -v claude'], { timeout: 10_000 },
    (error, stdout) => done(error ? undefined : stdout.trim().split('\n').pop())))
  return path && existsSync(path) ? (found = path) : null
}

/** a safe guess at tokens, like chat.ts's (not imported: chat.ts imports this file) */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu
const guess = (s: string) => { const n = s.match(CJK)?.length ?? 0; return n + Math.ceil((s.length - n) / 3) }

/**
 * Earlier prompts and answers this one follows on from, written into the one prompt. It starts with the first earlier
 * prompt unchanged (a notes prompt and its follow-up share their long start), so Anthropic's prompt cache can reuse it.
 */
const withBefore = (prompt: string, before: string[] = []): string => !before.length ? prompt : [
  ...before.map((text, i) => (i % 2 ? `<your_answer>\n${text}\n</your_answer>` : i ? `<next_message>\n${text}\n</next_message>` : text)),
  `<next_message>\n${prompt}\n</next_message>`,
].join('\n\n')

/** One answer from Claude Code. A stop (signal) ends it and returns what was written so far, like the local engine. */
async function claudeChat(prompt: string, onToken: (text: string) => void, signal?: AbortSignal, web = false): Promise<string> {
  const bin = await claudeBin()
  if (!bin) throw new Error('Claude Code (the claude command) was not found. Install it, or set YOGURT_CLAUDE_BIN.')
  if (signal?.aborted) return ''
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    // an Ask answer: their settings (for the connectors), but only these tools; other work: nothing at all
    ...(web ? ['--permission-mode', 'dontAsk', '--tools', WEB, '--allowedTools', [WEB, ...SLACK_READ].join(',')]
      : ['--tools', '', '--strict-mcp-config', '--setting-sources', '']),
    '--no-session-persistence', '--disable-slash-commands',
    ...(web ? ['--append-system-prompt', CONTEXT] : ['--system-prompt', SYSTEM]), ...(process.env.YOGURT_CLAUDE_MODEL ? ['--model', process.env.YOGURT_CLAUDE_MODEL] : [])]
  // Electron's own variables would make a node-based CLI behave like Electron
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  const t0 = performance.now()
  const secs = () => `${((performance.now() - t0) / 1000).toFixed(1)} s`
  console.info('CLAUDE', `asking Claude Code (${prompt.length.toLocaleString('en-US')} chars)`)

  return new Promise((resolve, reject) => {
    // a folder with no project in it: nothing like a CLAUDE.md is read
    const child = spawn(bin, args, { cwd: tmpdir(), env })
    let text = '', result: string | undefined, error: string | undefined, stderr = '', settled = false, first = true
    /** this turn's text not shown yet (web only); whether it streams as it comes; whether it called a tool */
    let held = '', live = !web, tool = false
    const show = (t: string) => {
      if (!t) return
      if (first) { first = false; console.info('CLAUDE', `first words after ${secs()}`) }
      text += t
      if (!signal?.aborted) onToken(t)
    }
    /** everything written that is the answer: what was shown, and the turn held back (always empty once it calls a tool) */
    const written = () => text + held
    const finish = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn() }
    const onAbort = () => { child.kill('SIGTERM'); finish(() => resolve(written())) }
    signal?.addEventListener('abort', onAbort, { once: true })
    // too long: what was written stands, like a stop; only nothing at all is a failure
    const timer = setTimeout(() => { child.kill('SIGTERM'); finish(() => written() ? resolve(written()) : reject(new Error('Claude Code took too long'))) }, TIMEOUT_MS)

    createInterface({ input: child.stdout }).on('line', (l) => {
      let o: { type?: string; event?: { type?: string; delta?: { type?: string; text?: string }; content_block?: { type?: string } }; result?: string; is_error?: boolean; subtype?: string }
      try { o = JSON.parse(l) } catch { return }
      const e = o.type === 'stream_event' ? o.event : undefined
      if (e?.type === 'message_start') { held = ''; live = !web; tool = false }
      else if (e?.type === 'content_block_start' && /tool_use$/.test(e.content_block?.type ?? '')) { tool = true; held = '' }
      else if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) {
        if (tool) return
        if (live) show(e.delta.text)
        else if ((held += e.delta.text).length > HOLD_CHARS) { show(held); held = ''; live = true }
      } else if (e?.type === 'message_stop') { show(held); held = '' }
      else if (o.type === 'result') {
        if (o.is_error) error = typeof o.result === 'string' && o.result ? o.result : o.subtype ?? 'error'
        else if (typeof o.result === 'string') result = o.result
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (d: string) => { stderr = (stderr + d).slice(-4000) })
    child.on('error', (e) => finish(() => reject(new Error(`Claude Code could not start: ${e.message}`))))
    child.on('close', (code) => {
      console.info('CLAUDE', `done in ${secs()} (exit ${code})`)
      if (error) return finish(() => reject(new Error(`Claude Code: ${error}`)))
      const answer = result ?? written()
      if (code !== 0 && !answer) return finish(() => reject(new Error(`Claude Code stopped (exit ${code}): ${stderr.trim().split('\n').pop() ?? ''}`)))
      finish(() => resolve(answer))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(prompt)
  })
}

/**
 * Claude Code shaped like the notes model, so the notes and Ask can use either one. web: an Ask answer, which may go
 * past the meeting and search the web; notes, notes edits and the brain's learning stay on what they are given.
 */
export function claudeLlm(signal?: AbortSignal, o: { web?: boolean } = {}): Llm {
  return {
    contextSize: CLAUDE_CONTEXT,
    count: async (texts) => texts.map(guess),
    chat: (prompt, onToken, c) => claudeChat(withBefore(o.web ? openUp(prompt) : prompt, c?.before), onToken, signal, o.web),
  }
}
