// clef-watch: unified live monitor mod for Claude Code (Codex + Antigravity + Claude workers, 0-token).
// Automatically skips itself when Claude is running as a controlled worker (`AGENT_BRIDGE_ROLE=worker`).

import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

const PORT = 43917
const POLL_MS = 5000
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

const running = atom({ plugin: 'clef-watch', key: 'running' } as const, 0, { shape: 'running-1' })
const waitingHigh = atom({ plugin: 'clef-watch', key: 'waitingHigh' } as const, 0, { shape: 'waiting-high-1' })
const totalCount = atom({ plugin: 'clef-watch', key: 'totalCount' } as const, 0, { shape: 'total-1' })
const latestSessionId = atom({ plugin: 'clef-watch', key: 'latestSessionId' } as const, '', { shape: 'latest-id-1' })
const latestTitle = atom({ plugin: 'clef-watch', key: 'latestTitle' } as const, '', { shape: 'latest-title-1' })

let env: { node: string; appRoot: string; dataRoot: string } | null = null
let poller: { cancel: () => void } | null = null
let polling = false
let disabledWorker = false

async function checkIsWorker($: any): Promise<boolean> {
  try {
    const r = await $.process.run(['/usr/bin/printenv', 'AGENT_BRIDGE_ROLE'], { timeoutMs: 2000 })
    return r.stdout.trim() === 'worker'
  } catch {
    return false
  }
}

async function findEnv($: any): Promise<{ node: string; appRoot: string; dataRoot: string } | null> {
  if (env) return env
  const home = (await $.process.run(['/usr/bin/printenv', 'HOME'])).stdout.trim()
  let customApp = ''
  try { customApp = (await $.process.run(['/usr/bin/printenv', 'CLEF_PROJECT_ROOT'], { timeoutMs: 1000 })).stdout.trim() } catch {}
  let customData = ''
  try { customData = (await $.process.run(['/usr/bin/printenv', 'CLEF_HOME'], { timeoutMs: 1000 })).stdout.trim() } catch {}
  const dataRoot = customData || `${home}/.clef`
  let moduleAppRoot = ''
  try {
    moduleAppRoot = decodeURIComponent(new URL('../../..', import.meta.url).pathname).replace(/\/+$/, '')
  } catch {}
  const appRootCandidates = [customApp, moduleAppRoot, '/Applications/Clef.app/Contents/Resources/clef'].filter(Boolean)
  let appRoot = ''
  for (const cand of appRootCandidates) {
    if (await $.fs.exists(`${cand}/monitor/launch.mjs`)) {
      appRoot = cand
      break
    }
  }
  if (!appRoot) return null

  const candidates: string[] = [`${dataRoot}/runtime/current/bin/node`]
  try {
    const versions = await $.fs.list(`${home}/.nvm/versions/node`)
    const parts = (v: any) => {
      const values = v.name.replace(/^v/, '').split('.')
      return [0, 1, 2].map((i) => Number(values[i]) || 0)
    }
    for (const v of [...versions].sort((a: any, b: any) => {
      const x = parts(a), y = parts(b)
      return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]
    })) {
      candidates.push(`${home}/.nvm/versions/node/${v.name}/bin/node`)
    }
  } catch {}
  candidates.push('/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node')
  for (const node of candidates) {
    if (await $.fs.exists(node)) {
      env = { node, appRoot, dataRoot }
      return env
    }
  }
  return null
}

function isBridgeCall(e: any): boolean {
  const tool = String(e.tool || '')
  if (tool.startsWith('mcp__clef__') || tool.startsWith('mcp__agent-bridge__')) {
    return !tool.endsWith('__agent_view') && !tool.endsWith('__agent_list_sessions')
  }
  const cmd = typeof e.command === 'string' ? e.command : ''
  return /clef\/cli\.mjs\s+(start|reply|batch)\b/i.test(cmd)
}

function extractIds(val: unknown): string[] {
  const text = typeof val === 'string' ? val : JSON.stringify(val ?? '')
  const out = new Set<string>()
  for (const m of text.matchAll(new RegExp(`session(?:[_ ]id)?["']?\\s*[:=]\\s*["']?(${UUID})`, 'gi'))) {
    if (m[1]) out.add(m[1])
  }
  return [...out]
}

function extractBatches(val: unknown): string[] {
  const text = typeof val === 'string' ? val : JSON.stringify(val ?? '')
  const out = new Set<string>()
  for (const m of text.matchAll(/Agent batch ([\w-]{1,40}):|--batch\s+([\w-]{1,40})/g)) {
    const id = m[1] || m[2]
    if (id) out.add(id)
  }
  return [...out]
}

async function track($: any, opts: { sessionId?: string; batchId?: string; cwd?: string }) {
  const e = await findEnv($)
  if (!e) return
  const sid = String(await $.session.id())
  const args = [e.node, `${e.appRoot}/cli.mjs`, 'track', sid]
  if (opts.sessionId) args.push('--session', opts.sessionId)
  if (opts.batchId) args.push('--batch', opts.batchId)
  if (opts.cwd) args.push('--cwd', opts.cwd)
  await $.process.run(args, { timeoutMs: 8000 })
}

async function openInBrowserPane($: any, url: string): Promise<boolean> {
  for (const server of ['Claude_Browser', 'Claude Browser']) {
    try {
      const r = await $.mcp.call(server, 'preview_start', { url })
      if (r && !r.isError) {
        try {
          await $.mcp.call('ccd_view', 'show_pane', { pane: 'preview' })
        } catch {}
        return true
      }
    } catch {}
  }
  return false
}

async function openMonitor($: any, preferredSessionId?: string): Promise<string> {
  const e = await findEnv($)
  if (!e) return '找不到 Clef monitor 或 node。'
  const sid = String(await $.session.id())
  const targetSession = preferredSessionId ?? (await read($, latestSessionId))
  const args = [e.node, `${e.appRoot}/monitor/launch.mjs`, sid]
  if (targetSession) args.push('--session', targetSession)
  const r = await $.process.run(args, { timeoutMs: 15000 })
  const url = (r.stdout || '').trim().split('\n').pop() || ''
  if (r.exitCode !== 0 || !url.startsWith('http')) {
    return `Clef 监听页未启动：${(r.stderr || r.stdout || '').slice(0, 300)}`
  }
  if (await openInBrowserPane($, url)) return 'Clef 监听页已在右侧浏览器面板打开。'
  return `请在浏览器面板中打开：${url}`
}

async function pollStatus($: any) {
  if (polling || disabledWorker) return
  polling = true
  try {
    const sid = encodeURIComponent(String(await $.session.id()))
    const r = await $.http.fetch(`http://127.0.0.1:${PORT}/api/status?masterSessionId=${sid}`, { timeoutMs: 3000 })
    if (r.ok) {
      const data = JSON.parse(r.text)
      const nextRunning = Number(data.running) || 0
      const nextWaiting = Number(data.waitingHigh) || 0
      const nextTotal = Number(data.total) || 0
      const nextLatestId = typeof data.latestSessionId === 'string' ? data.latestSessionId : ''
      const nextLatestTitle = typeof data.latestTitle === 'string' ? data.latestTitle : ''
      if ((await read($, running)) !== nextRunning) await update($, running, () => nextRunning)
      if ((await read($, waitingHigh)) !== nextWaiting) await update($, waitingHigh, () => nextWaiting)
      if ((await read($, totalCount)) !== nextTotal) await update($, totalCount, () => nextTotal)
      if ((await read($, latestSessionId)) !== nextLatestId) await update($, latestSessionId, () => nextLatestId)
      if ((await read($, latestTitle)) !== nextLatestTitle) await update($, latestTitle, () => nextLatestTitle)
    }
  } catch {
  } finally {
    polling = false
  }
}

async function startPolling($: any) {
  if (poller || disabledWorker) return
  const e = await findEnv($)
  if (e) void $.process.run([e.node, `${e.appRoot}/monitor/launch.mjs`], { timeoutMs: 15000 }).then(() => pollStatus($))
  poller = $.clock.every(POLL_MS, () => void pollStatus($))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // Hard skip inside worker subprocesses so they never register UI or pollute counts.
    if (await checkIsWorker($)) {
      disabledWorker = true
      return next(e)
    }

    await $.command.register({
      name: 'clef-watch',
      description: '在右侧浏览器面板打开 Clef 多 CLI（Codex / Antigravity / Claude）实时监听页（0 token）',
    })

    const eInfo = await findEnv($)
    if (eInfo) {
      const sid = String(await $.session.id()).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120)
      if (await $.fs.exists(`${eInfo.dataRoot}/state/masters/${sid}.json`)) {
        await startPolling($)
      }
    }
    return next(e)
  })

  on('command.run', { command: 'clef-watch' }, async $ => ({
    text: disabledWorker ? 'Worker 子会话不支持打开监听页。' : await openMonitor($),
  }))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (disabledWorker || e.props.hasSurvey) return next(e)
    const n = await read($, running)
    const w = await read($, waitingHigh)
    const tot = await read($, totalCount)
    if (n <= 0 && w <= 0 && tot <= 0) return next(e)
    const rawTitle = (await read($, latestTitle)) || ''
    const shortTitle = rawTitle.length > 26 ? `${rawTitle.slice(0, 26)}…` : rawTitle
    const { Button, Text } = $.ui.resolve(e)
    let label = ''
    let dotColor: 'error' | 'success' | undefined = undefined
    if (w > 0) {
      dotColor = 'error'
      label = shortTitle ? `待确认 · ${shortTitle}${w > 1 ? ` (+${w - 1})` : ''}` : `Clef 待确认 ${w}`
    } else if (n > 0) {
      dotColor = 'success'
      label = shortTitle ? `运行中 · ${shortTitle}${n > 1 ? ` (+${n - 1})` : ''}` : `Clef 运行中 ${n}`
    } else {
      label = shortTitle ? `Clef · ${shortTitle}${tot > 1 ? ` (${tot})` : ''}` : `Clef · ${tot} 个子会话`
    }
    return (
      <Button key="clef-watch-open" plain onPress={() => openMonitor($)}>
        <Text size="caption" color={dotColor} dimColor={!dotColor}>
          ●
        </Text>
        <Text size="caption" dimColor>
          {` ${label}`}
        </Text>
      </Button>
    )
  })

  on('ui.render', { component: 'ContextMenu' }, ($, e, next) => {
    if (disabledWorker) return next(e)
    const { Button } = $.ui.resolve(e)
    return (
      <Button key="clef-watch-open" onPress={() => openMonitor($)}>
        打开 Clef 会话监听
      </Button>
    )
  })

  on('tool.call', async ($, e, next) => {
    if (disabledWorker || !isBridgeCall(e)) return next(e)
    await startPolling($)
    const beforeIds = extractIds(e)
    for (const id of beforeIds) await track($, { sessionId: id, cwd: typeof e.cwd === 'string' ? e.cwd : '' })
    const r = await next(e)
    for (const bid of extractBatches(r)) await track($, { batchId: bid })
    for (const id of extractIds(r)) {
      if (!beforeIds.includes(id)) await track($, { sessionId: id })
    }
    void pollStatus($)
    return r
  })
}
