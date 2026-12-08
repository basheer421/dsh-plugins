// Host half of the Task Manager: samples every process in the DSH tree (app, window, GPU, agent
// runtime and everything agents started: shells, MCP servers, subagents) with `ps` every 5 s and
// keeps 10 minutes of history, so a heat spike can be read after the fact.
//   GET  /plugins/dsh-taskman/procs  -> { at, cores, now: [...], history: [{ at, groups }] }
//   POST /plugins/dsh-taskman/end    body = pid; SIGTERM, only for processes agents started
import { execFile } from 'node:child_process'
import { cpus } from 'node:os'

export const name = 'dsh-taskman'

const PROCS = '/plugins/dsh-taskman/procs'
const END = '/plugins/dsh-taskman/end'
const EVERY = 5000
const KEEP = 120 // 10 min

const prev = new Map() // pid -> cpu seconds at last sample
let lastAt = 0
let now = []
const history = []

function reply(res, status, body) {
  const json = typeof body !== 'string'
  res.writeHead(status, { 'content-type': json ? 'application/json' : 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  res.end(json ? JSON.stringify(body) : body)
}

// "1:02:03.45", "02:03.45", "00:00:12" -> seconds
const secs = (t) => t.replace(/^(\d+)-/, (_, d) => `${d * 24}:`).split(':').reduce((a, v) => a * 60 + Number(v), 0)

// Never show secrets that some CLIs take as arguments.
const redact = (s) => s
  .replace(/\b(sk-[A-Za-z0-9_-]{8})[A-Za-z0-9_-]+/g, '$1…')
  .replace(/((?:token|secret|password|passwd|api[-_]?key|auth)[=: ]+)\S+/gi, '$1***')

function ps() {
  return new Promise((resolve) => {
    execFile('ps', ['-axo', 'pid=,ppid=,time=,rss=,args='], { maxBuffer: 16 << 20 }, (err, out) => {
      if (err) return resolve([])
      resolve(out.split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/)).filter(Boolean)
        .map(([, pid, ppid, time, rss, args]) => ({ pid: +pid, ppid: +ppid, cpuSec: secs(time), rss: +rss, args })))
    })
  })
}

const isApp = (a) => /\.app\/Contents\/MacOS\/[^/]*$/.test(a.split(' --')[0]) && !/Helper/.test(a.split(' --')[0])

function label(p, runtimePid) {
  const a = p.args
  if (p.pid === runtimePid) return ['core', 'Agent runtime']
  if (/--type=renderer/.test(a)) return ['core', 'Window (page)']
  if (/--type=gpu-process/.test(a)) return ['core', 'Graphics (GPU)']
  if (/network\.mojom/.test(a)) return ['core', 'Network']
  if (/audio\.mojom/.test(a)) return ['core', 'Audio']
  if (/--type=utility/.test(a)) return ['core', 'Helper']
  if (isApp(a)) return ['core', 'App']
  const exe = a.split(' ')[0].split('/').pop()
  const rest = a.slice(a.indexOf(' ') + 1)
  // name an MCP server / script by its most telling argument
  const script = rest.split(' ').find((x) => /\.(m?js|ts|py)$|mcp|server/i.test(x))
  const nice = script ? `${exe} ${script.split('/').slice(-2).join('/')}` : exe
  return ['agent', nice]
}

async function sample() {
  const all = await ps()
  if (!all.length) return
  const by = new Map(all.map((p) => [p.pid, p]))
  // root = the app process above this runtime; fall back to the runtime itself (dsh web)
  let root = process.pid
  for (let p = by.get(process.pid); p && p.ppid > 1; p = by.get(p.ppid)) {
    root = p.ppid
    if (isApp(by.get(p.ppid)?.args || '')) break
  }
  if (!isApp(by.get(root)?.args || '')) root = process.pid
  const kids = new Map()
  for (const p of all) (kids.get(p.ppid) ?? kids.set(p.ppid, []).get(p.ppid)).push(p)
  const tree = []
  const walk = (pid, depth) => {
    const p = by.get(pid)
    if (!p || depth > 12) return
    tree.push(p)
    for (const k of kids.get(pid) || []) walk(k.pid, depth + 1)
  }
  walk(root, 0)
  const t = Date.now()
  const dt = lastAt ? (t - lastAt) / 1000 : 0
  const seen = new Set()
  now = tree.map((p) => {
    const [kind, name] = label(p, process.pid)
    const before = prev.get(p.pid)
    const cpu = dt && before !== undefined ? Math.max(0, ((p.cpuSec - before) / dt) * 100) : 0
    prev.set(p.pid, p.cpuSec)
    seen.add(p.pid)
    return { pid: p.pid, ppid: p.ppid, kind, name, cpu: Math.round(cpu * 10) / 10, memMB: Math.round(p.rss / 1024), cmd: redact(p.args).slice(0, 240) }
  }).filter((p) => !/\bps -axo pid=/.test(p.cmd))
  for (const pid of prev.keys()) if (!seen.has(pid)) prev.delete(pid)
  lastAt = t
  if (dt) {
    const groups = {}
    for (const p of now) groups[p.kind === 'core' ? p.name : 'Started by agents'] = Math.round(((groups[p.kind === 'core' ? p.name : 'Started by agents'] || 0) + p.cpu) * 10) / 10
    history.push({ at: t, groups })
    if (history.length > KEEP) history.shift()
  }
}

export function apply(ctx) {
  ctx.effect(() => {
    sample()
    const timer = setInterval(sample, EVERY)
    timer.unref?.()
    return () => clearInterval(timer)
  }, 'dsh-taskman: sampler')

  ctx.inject(['webServer', 'connection'], (web) => {
    web.effect(() => web.webServer.register({
      kind: 'exact',
      path: PROCS,
      handler: (req, res) => {
        const rejection = web.connection.requestRejection(req)
        if (rejection) return reply(res, rejection, 'unauthorized')
        reply(res, 200, { at: lastAt, every: EVERY, cores: cpus().length, now, history })
      },
    }), 'dsh-taskman: procs route')

    web.effect(() => web.webServer.register({
      kind: 'exact',
      path: END,
      handler: async (req, res) => {
        const rejection = web.connection.requestRejection(req)
        if (rejection) return reply(res, rejection, 'unauthorized')
        if (req.method !== 'POST') return reply(res, 405, 'POST only')
        let body = ''
        for await (const c of req) { body += c; if (body.length > 16) return reply(res, 400, 'bad pid') }
        const pid = Number(body.trim())
        const p = now.find((x) => x.pid === pid)
        if (!p || p.kind !== 'agent') return reply(res, 403, 'only processes started by agents can be ended')
        try { process.kill(pid, 'SIGTERM') } catch (e) { return reply(res, 500, e.message) }
        reply(res, 200, 'ended')
      },
    }), 'dsh-taskman: end route')
  })
}
