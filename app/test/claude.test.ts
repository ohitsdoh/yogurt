import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { viaClaude } from '../src/shared/claude'
import { OPEN_UP, claudeLlm, openUp } from '../src/main/claude'
import { chatPrompt } from '../src/main/chat'
import { libraryHead } from '../src/main/library/prompt'

describe('viaClaude', () => {
  it('finds the prefix and takes it off', () => {
    expect(viaClaude('/claude what did we decide?')).toEqual({ claude: true, text: 'what did we decide?' })
    expect(viaClaude('  /Claude: shorter')).toEqual({ claude: true, text: 'shorter' })
    expect(viaClaude('/claude')).toEqual({ claude: true, text: '' })
  })
  it('leaves everything else alone', () => {
    expect(viaClaude('what did /claude say?')).toEqual({ claude: false, text: 'what did /claude say?' })
    expect(viaClaude('/claudette')).toEqual({ claude: false, text: '/claudette' })
    expect(viaClaude('')).toEqual({ claude: false, text: '' })
  })
})

describe('claudeLlm', () => {
  let dir: string
  const fake = (name: string, body: string) => { const p = join(dir, name); writeFileSync(p, `#!/bin/sh\n${body}\n`); chmodSync(p, 0o755); return p }
  const delta = (t: string) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } })
  const use = (bin: string) => { process.env.YOGURT_CLAUDE_BIN = bin }
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'yogurt-claude-')) })
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); delete process.env.YOGURT_CLAUDE_BIN })

  it('streams the answer and reads the prompt from stdin', async () => {
    const bin = fake('ok', `cat > "${dir}/prompt.txt"\necho '${delta('Hel')}'\necho '${delta('lo')}'\necho '{"type":"result","subtype":"success","is_error":false,"result":"Hello"}'`)
    use(bin)
    const tokens: string[] = []
    const answer = await claudeLlm().chat('the prompt', (t) => tokens.push(t))
    expect(answer).toBe('Hello')
    expect(tokens).toEqual(['Hel', 'lo'])
    expect(readFileSync(join(dir, 'prompt.txt'), 'utf8')).toBe('the prompt')
  })

  it('fails with what Claude Code said', async () => {
    const bin = fake('err', `cat > /dev/null\necho '{"type":"result","subtype":"error","is_error":true,"result":"Not logged in"}'\nexit 1`)
    use(bin)
    await expect(claudeLlm().chat('x', () => {})).rejects.toThrow('Not logged in')
  })

  it('an Ask answer keeps Claude Code\'s own system prompt and may search the web; other work gets no tools', async () => {
    const bin = fake('args', `printf '%s\\n' "$@" > "${dir}/args.txt"\ncat > /dev/null\necho '{"type":"result","is_error":false,"result":"ok"}'`)
    use(bin)
    await claudeLlm(undefined, { web: true }).chat('q', () => {})
    const web = readFileSync(join(dir, 'args.txt'), 'utf8').split('\n')
    expect(web).toContain('--append-system-prompt')
    expect(web).not.toContain('--system-prompt')
    expect(web[web.indexOf('--tools') + 1]).toBe('WebSearch,WebFetch')
    // their settings load (for the claude.ai connectors), but only the listed tools run: never one that writes to Slack
    expect(web[web.indexOf('--permission-mode') + 1]).toBe('dontAsk')
    expect(web).not.toContain('--setting-sources')
    const allowed = web[web.indexOf('--allowedTools') + 1].split(',')
    expect(allowed).toEqual(expect.arrayContaining(['WebSearch', 'WebFetch', 'mcp__claude_ai_Slack__slack_search_public_and_private', 'mcp__claude_ai_Slack__slack_read_thread']))
    expect(allowed.filter((t) => /send|schedule|create|update|add_|upload|reaction$/.test(t) && !/get_reactions/.test(t))).toEqual([])
    await claudeLlm().chat('q', () => {})
    const plain = readFileSync(join(dir, 'args.txt'), 'utf8').split('\n')
    expect(plain[plain.indexOf('--tools') + 1]).toBe('')
    expect(plain).not.toContain('--allowedTools')
    // and none of their settings or MCP servers
    expect(plain[plain.indexOf('--setting-sources') + 1]).toBe('')
    expect(plain).toContain('--strict-mcp-config')
    // other work keeps its own short system prompt, not Claude Code's
    expect(plain).toContain('--system-prompt')
    expect(plain).not.toContain('--append-system-prompt')
  })

  it('a web answer shows only the answer, not the turns that search first', async () => {
    const ev = (event: unknown) => `printf '%s\\n' '${JSON.stringify({ type: 'stream_event', event })}'`
    const bin = fake('tools', ['cat > /dev/null',
      ev({ type: 'message_start' }), ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Let me search for that.' } }),
      ev({ type: 'content_block_start', content_block: { type: 'tool_use' } }), ev({ type: 'message_stop' }),
      ev({ type: 'message_start' }), ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'The median is ' } }),
      ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: '30%.' } }), ev({ type: 'message_stop' }),
      `echo '{"type":"result","is_error":false,"result":"The median is 30%."}'`].join('\n'))
    use(bin)
    const tokens: string[] = []
    expect(await claudeLlm(undefined, { web: true }).chat('q', (t) => tokens.push(t))).toBe('The median is 30%.')
    expect(tokens.join('')).toBe('The median is 30%.')
  })

  it('a stop returns what was written so far', async () => {
    const bin = fake('slow', `cat > /dev/null\necho '${delta('partial')}'\nsleep 5`)
    use(bin)
    const ac = new AbortController()
    const answer = claudeLlm(ac.signal).chat('x', () => ac.abort())
    await expect(answer).resolves.toBe('partial')
  })
})

describe('openUp', () => {
  // Yogurt's own Ask rules for the local model: if upstream rewords them, openUp stops matching, and this says so
  const chat = chatPrompt({ context: 'ctx', question: 'q', history: [], recording: false })
  it('finds every rule it opens up in the Ask prompts', () => {
    for (const [strict] of OPEN_UP) expect(chat + '\n' + libraryHead).toContain(strict)
  })
  it('lets Claude go past the meeting', () => {
    for (const prompt of [chat, libraryHead]) {
      const open = openUp(prompt)
      for (const [strict] of OPEN_UP) expect(open).not.toContain(strict)
      expect(open).toContain('search the web')
    }
  })
})
