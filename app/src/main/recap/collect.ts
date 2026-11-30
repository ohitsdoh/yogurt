/**
 * Fork addition: the program the daily recap runs on the work machine (over ssh, `python3 - <since ms>`), which reads
 * its Claude Code sessions since then out of ~/.claude/projects and prints them, condensed, as Markdown: for each
 * session its project, branch, title, what the person asked (the first few and last several prompts), the files
 * changed, pull requests opened, and Claude's last words. Subagents' logs are left out (their session covers them),
 * and so are lines Claude Code writes itself (slash commands, reminders, notifications).
 * Python because every Linux and Mac has it; it is sent on each run, so nothing is installed there.
 */
export const COLLECT_PY = String.raw`
import glob, json, os, sys
from datetime import datetime

since = int(sys.argv[1]) / 1000
BUDGET = int(sys.argv[2]) if len(sys.argv) > 2 else 120000
home = os.path.expanduser('~')
NOISE = ('<command-', '<local-command', '<system-reminder', '<task-notification', '<user-prompt-submit-hook', 'Caveat:', '[Request interrupted')
EDITS = {'Edit', 'Write', 'MultiEdit', 'NotebookEdit'}

def when(o):
    t = o.get('timestamp')
    if not isinstance(t, str): return None
    try: return datetime.fromisoformat(t.replace('Z', '+00:00')).timestamp()
    except ValueError: return None

def texts(content):
    if isinstance(content, str): return [content]
    if isinstance(content, list): return [b.get('text', '') for b in content if isinstance(b, dict) and b.get('type') == 'text']
    return []

def clip(s, n):
    s = ' '.join(s.split())
    return s if len(s) <= n else s[:n - 1] + '…'

def short(path, cwd):
    if cwd and path.startswith(cwd + '/'): return path[len(cwd) + 1:]
    return path.replace(home, '~', 1)

sessions = []
for f in glob.glob(os.path.join(home, '.claude', 'projects', '*', '*.jsonl')):
    try:
        if os.path.getmtime(f) < since: continue
    except OSError: continue
    s = {'cwd': None, 'branches': [], 'title': None, 'prompts': [], 'files': [], 'prs': [], 'last': None, 'start': None, 'end': None}
    try:
        with open(f, encoding='utf-8', errors='replace') as fh:
            for line in fh:
                try: o = json.loads(line)
                except ValueError: continue
                if not isinstance(o, dict): continue
                t = o.get('type')
                if t == 'ai-title' and o.get('aiTitle'): s['title'] = o['aiTitle']; continue
                if t == 'pr-link' and o.get('prUrl'):
                    if o['prUrl'] not in s['prs']: s['prs'].append(o['prUrl'])
                    continue
                if t not in ('user', 'assistant') or o.get('isSidechain'): continue
                at = when(o)
                if at is None or at < since: continue
                s['cwd'] = s['cwd'] or o.get('cwd')
                b = o.get('gitBranch')
                if b and b != 'HEAD' and b not in s['branches']: s['branches'].append(b)
                s['start'] = s['start'] or at; s['end'] = at
                content = (o.get('message') or {}).get('content')
                if t == 'user':
                    if o.get('isMeta'): continue
                    for x in texts(content):
                        x = x.strip()
                        if x and not x.startswith(NOISE): s['prompts'].append(clip(x, 500))
                else:
                    said = '\n'.join(x for x in texts(content) if x.strip())
                    if said.strip(): s['last'] = said
                    for b2 in content if isinstance(content, list) else []:
                        if isinstance(b2, dict) and b2.get('type') == 'tool_use' and b2.get('name') in EDITS:
                            p = (b2.get('input') or {}).get('file_path') or (b2.get('input') or {}).get('notebook_path')
                            if p:
                                p = short(p, s['cwd'])
                                if p not in s['files']: s['files'].append(p)
    except OSError: continue
    if s['prompts']: sessions.append(s)

sessions.sort(key=lambda s: s['start'])
hm = lambda at: datetime.fromtimestamp(at).strftime('%a %H:%M')
out = []
share = max(1500, BUDGET // max(1, len(sessions)))
for s in sessions:
    p = s['prompts']
    asked = p if len(p) <= 14 else p[:4] + ['… ({} more) …'.format(len(p) - 14)] + p[-10:]
    lines = ['## ' + (s['title'] or 'Untitled session'),
             '- Project: ' + (s['cwd'] or '?').replace(home, '~', 1) + ((' (branch ' + ', '.join(s['branches']) + ')') if s['branches'] else ''),
             '- When: {} to {} ({} prompts)'.format(hm(s['start']), hm(s['end']), len(p))]
    if s['prs']: lines.append('- Pull requests: ' + ', '.join(s['prs']))
    if s['files']: lines.append('- Files changed: ' + ', '.join(s['files'][:20]) + (' and {} more'.format(len(s['files']) - 20) if len(s['files']) > 20 else ''))
    lines.append('- They asked:')
    lines += ['  - ' + x for x in asked]
    if s['last']: lines.append("- Claude's last words: " + clip(s['last'], 1200))
    block = '\n'.join(lines)
    out.append(block if len(block) <= share else block[:share - 1] + '…')
print('\n\n'.join(out) if out else '(no Claude Code sessions in this time)')
`
