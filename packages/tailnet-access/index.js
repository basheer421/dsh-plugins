// Host-only plugin: serves the Desktop GUI (which the app pins to 127.0.0.1:<random>) on the
// tailnet so the phone sees the same live sessions.
//
// Auth is the proxy's own: a password page at /login (hash in ~/.dsh/tailnet-pass, set with
// set-password.mjs) issues a long-lived signed cookie. For requests carrying it, the proxy logs in
// to DSH itself (current process token -> DSH auth cookie, cached) and attaches that cookie
// upstream. DSH rotates its token on every app start; the phone never sees it.
// DSH's Host/Origin fence (trustedHosts, set in cordis.patch.yml) still applies.
import crypto from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'

export const name = 'dsh-tailnet-access'

const PORT = 7137
const DIR = path.join(os.homedir(), '.dsh')
// Optional ~/.dsh/tailnet-access.json {"allowed": ["100.x.y.z", ...]} limits which tailnet peers may
// connect (e.g. your phone and this Mac). Without it any tailnet peer reaches the password page.
const CONFIG_FILE = path.join(DIR, 'tailnet-access.json')
function allowedPeers() {
  try {
    const list = JSON.parse(readFileSync(CONFIG_FILE, 'utf8')).allowed
    if (Array.isArray(list) && list.length) return new Set(list)
  } catch {}
  return undefined
}
const ALLOWED = allowedPeers()
const isTailnet = (ip) => {
  const [a, b] = String(ip).replace(/^::ffff:/, '').split('.').map(Number)
  return a === 100 && b >= 64 && b < 128
}
const peerAllowed = (ip) => (ALLOWED ? ALLOWED.has(ip) : isTailnet(ip))
const URL_FILE = path.join(DIR, 'tailnet-url.txt')
const SECRET_FILE = path.join(DIR, 'tailnet-session-secret')
export const PASS_FILE = path.join(DIR, 'tailnet-pass')
const COOKIE = 'dsh-tailnet'
const SESSION_DAYS = 180
const RETRY_MS = 30_000
const MAX_BODY = 8 * 1024
const LOCK_AFTER = 5
const LOCK_MS = 10 * 60_000

function tailnetAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const nic of list ?? []) {
      if (nic.family !== 'IPv4') continue
      const [a, b] = nic.address.split('.').map(Number)
      if (a === 100 && b >= 64 && b < 128) return nic.address
    }
  }
  return undefined
}

// Persisted so proxy sessions survive app restarts. Delete the file to sign every device out.
async function sessionSecret() {
  try {
    const s = Buffer.from((await readFile(SECRET_FILE, 'utf8')).trim(), 'base64url')
    if (s.length >= 32) return s
  } catch {}
  const s = crypto.randomBytes(32)
  await writeFile(SECRET_FILE, s.toString('base64url') + '\n', { mode: 0o600 })
  return s
}

function sameBytes(a, b) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(password, salt, 32)
  return `scrypt:${salt.toString('base64')}:${hash.toString('base64')}`
}

// Read per attempt, so set-password.mjs takes effect without an app restart.
async function checkPassword(password) {
  let stored
  try {
    stored = (await readFile(PASS_FILE, 'utf8')).trim()
  } catch {
    return false
  }
  const [kind, salt, hash] = stored.split(':')
  if (kind !== 'scrypt' || !salt || !hash) return false
  const got = await new Promise((res, rej) =>
    crypto.scrypt(password, Buffer.from(salt, 'base64'), 32, (e, k) => (e ? rej(e) : res(k))),
  )
  return sameBytes(got, Buffer.from(hash, 'base64'))
}

function parseCookies(header = '') {
  const out = []
  for (const part of header.split(';')) {
    const i = part.indexOf('=')
    if (i > 0) out.push([part.slice(0, i).trim(), part.slice(i + 1).trim()])
  }
  return out
}

function page(error) {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>DSH login</title>
<style>body{font:16px system-ui;background:#111;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0}
form{display:grid;gap:12px;width:min(320px,90vw)}input,button{font:inherit;padding:12px;border-radius:8px;border:1px solid #444;background:#1c1c1c;color:#eee}
button{background:#2b6cff;border:0}p{color:#ff7b7b;margin:0}</style></head>
<body><form method="post" action="/login"><h2>DeepSeek Harness</h2>
<input type="text" name="username" value="bachir" autocomplete="username" hidden>
<input type="password" name="password" placeholder="Password" autocomplete="current-password" autofocus required>
${error ? `<p>${error}</p>` : ''}<button>Sign in</button></form></body></html>`
}

const NO_STORE = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' }

export function apply(ctx) {
  ctx.inject(['webServer', 'connection'], (web) => {
    web.effect(() => {
      const target = Number(new URL(web.webServer.getOrigin()).port)
      const sockets = new Set()
      const dshCookies = new Map() // authority -> "name=value" DSH auth cookie for this process
      let server
      let timer
      let disposed = false
      let secret
      let failures = []
      let lockedUntil = 0

      const sign = (exp) => crypto.createHmac('sha256', secret).update(`v1.${exp}`).digest('base64url')
      const issueSession = () => {
        const exp = Date.now() + SESSION_DAYS * 86_400_000
        return `${COOKIE}=v1.${exp}.${sign(exp)}; Max-Age=${SESSION_DAYS * 86_400}; Path=/; HttpOnly; SameSite=Lax`
      }
      const hasSession = (req) =>
        parseCookies(req.headers.cookie).some(([k, v]) => {
          if (k !== COOKIE) return false
          const [ver, exp, mac] = v.split('.')
          return ver === 'v1' && Number(exp) > Date.now() && mac !== undefined && sameBytes(mac, sign(exp))
        })

      // Log in to DSH with the current process token, the way a browser would, and keep the cookie.
      const dshCookie = async (authority) => {
        const cached = dshCookies.get(authority)
        if (cached) return cached
        const login = new URL(web.connection.authenticatedUrl(`http://${authority}/`))
        const cookie = await new Promise((resolve, reject) => {
          const r = http.get(
            { host: '127.0.0.1', port: target, path: login.pathname + login.search, headers: { host: authority } },
            (res) => {
              res.resume()
              const set = [res.headers['set-cookie'] ?? []].flat().find((c) => c.startsWith('dsh-auth-'))
              set ? resolve(set.split(';')[0]) : reject(new Error(`DSH login gave ${res.statusCode}, no cookie`))
            },
          )
          r.on('error', reject)
        })
        dshCookies.set(authority, cookie)
        return cookie
      }

      // Forward the browser's cookies minus ours and any stale DSH ones, plus the live DSH cookie.
      const upstreamHeaders = async (req) => {
        const headers = { ...req.headers }
        const kept = parseCookies(req.headers.cookie).filter(([k]) => k !== COOKIE && !k.startsWith('dsh-auth-'))
        const cookies = kept.map(([k, v]) => `${k}=${v}`)
        cookies.push(await dshCookie(req.headers.host ?? ''))
        headers.cookie = cookies.join('; ')
        return headers
      }

      const isNavigation = (req) =>
        req.method === 'GET' && (req.headers['sec-fetch-mode'] === 'navigate' || /text\/html/.test(req.headers.accept ?? ''))

      const login = async (req, res) => {
        const html = (status, error) =>
          res.writeHead(status, { ...NO_STORE, 'content-type': 'text/html; charset=utf-8' }).end(page(error))
        if (req.method !== 'POST') return html(200)
        let body = ''
        for await (const chunk of req) {
          body += chunk
          if (body.length > MAX_BODY) return req.destroy()
        }
        const now = Date.now()
        if (now < lockedUntil) return html(429, `Locked, try again in ${Math.ceil((lockedUntil - now) / 60_000)} min.`)
        const password = new URLSearchParams(body).get('password') ?? ''
        if (password && (await checkPassword(password))) {
          failures = []
          return res.writeHead(303, { ...NO_STORE, 'set-cookie': issueSession(), location: '/' }).end()
        }
        failures = failures.filter((t) => now - t < LOCK_MS).concat(now)
        if (failures.length >= LOCK_AFTER) {
          lockedUntil = now + LOCK_MS
          failures = []
          ctx.logger?.warn?.('tailnet-access: login locked after repeated wrong passwords')
        }
        await new Promise((r) => setTimeout(r, 1000))
        html(401, 'Wrong password.')
      }

      const proxy = async (req, res) => {
        const headers = await upstreamHeaders(req)
        const up = http.request({ host: '127.0.0.1', port: target, method: req.method, path: req.url, headers }, (ur) => {
          if (ur.statusCode === 401) dshCookies.delete(req.headers.host ?? '') // stale: re-login next time
          res.writeHead(ur.statusCode ?? 502, ur.rawHeaders)
          ur.pipe(res)
        })
        up.on('error', () => res.headersSent ? res.destroy() : res.writeHead(502).end())
        req.pipe(up)
      }

      const handle = (req, res) => {
        const pathname = (req.url ?? '/').split(/[?#]/)[0]
        if (pathname === '/login') return void login(req, res).catch(() => res.destroy())
        if (!hasSession(req)) {
          if (isNavigation(req)) return res.writeHead(303, { ...NO_STORE, location: '/login' }).end()
          return res.writeHead(401, NO_STORE).end()
        }
        proxy(req, res).catch(() => (res.headersSent ? res.destroy() : res.writeHead(502).end()))
      }

      // WebSocket and other upgrades: same session check, then a raw pipe with the DSH cookie attached.
      const upgrade = async (req, socket, head) => {
        socket.on('error', () => socket.destroy())
        if (!hasSession(req)) return socket.end('HTTP/1.1 401 Unauthorized\r\nconnection: close\r\n\r\n')
        const headers = await upstreamHeaders(req)
        const upstream = net.connect(target, '127.0.0.1')
        sockets.add(upstream)
        upstream.on('close', () => sockets.delete(upstream))
        upstream.on('error', () => socket.destroy())
        socket.on('close', () => upstream.destroy())
        const lines = [`${req.method} ${req.url} HTTP/1.1`]
        for (const [k, v] of Object.entries(headers)) for (const one of [v].flat()) lines.push(`${k}: ${one}`)
        upstream.write(lines.join('\r\n') + '\r\n\r\n')
        if (head?.length) upstream.write(head)
        socket.pipe(upstream).pipe(socket)
      }

      const listen = async () => {
        timer = undefined
        if (disposed) return
        const host = tailnetAddress()
        if (host === undefined) return void (timer = setTimeout(listen, RETRY_MS))
        secret ??= await sessionSecret()
        server = http.createServer(handle)
        server.on('upgrade', (req, socket, head) => void upgrade(req, socket, head).catch(() => socket.destroy()))
        server.on('connection', (s) => {
          if (!peerAllowed(s.remoteAddress)) return s.destroy()
          sockets.add(s)
          s.on('close', () => sockets.delete(s))
        })
        server.once('error', (error) => {
          ctx.logger?.warn?.(`tailnet-access: listen ${host}:${PORT} failed, retrying`, error)
          server = undefined
          timer = setTimeout(listen, RETRY_MS)
        })
        server.listen(PORT, host, async () => {
          await writeFile(URL_FILE, `http://${host}:${PORT}/\n`, { mode: 0o600 })
          ctx.logger?.info?.(`tailnet-access: serving ${host}:${PORT} -> 127.0.0.1:${target} behind password login`)
        })
      }
      listen().catch((error) => ctx.logger?.warn?.('tailnet-access: start failed', error))

      return () =>
        new Promise((resolve) => {
          disposed = true
          clearTimeout(timer)
          for (const s of sockets) s.destroy()
          if (server?.listening) server.close(() => resolve())
          else resolve()
        })
    }, 'tailnet-access: relay')
  })
}
