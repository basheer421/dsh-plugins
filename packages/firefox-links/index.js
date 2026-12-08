// Host half: an authenticated POST route that hands one http(s) URL to Firefox.
// The Client half (lib/client.js) redirects external link clicks here.
// Optional ~/.dsh/firefox-links.json {'profile': '<absolute profile dir>'} pins a Firefox profile
// (about:profiles shows the path); without it links open in Firefox's default profile.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-firefox-links'

const ROUTE = '/plugins/firefox-links/open'
const CONFIG_FILE = join(homedir(), '.dsh/firefox-links.json')
const FIREFOX = '/Applications/Firefox.app/Contents/MacOS/firefox'

function profile() {
  try {
    return JSON.parse(readFileSync(CONFIG_FILE, 'utf8')).profile || undefined
  } catch {
    return undefined
  }
}

// read per click so editing the file needs no restart
function command(url) {
  const dir = profile()
  return dir
    ? [FIREFOX, ['--profile', dir, '--new-tab', url]]
    : ['/usr/bin/open', ['-a', 'Firefox', url]]
}

function reply(res, status, text) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
  res.end(text)
}

async function readUrl(req) {
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 16384) throw new Error('body too large')
  }
  const url = new URL(JSON.parse(body).url)
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) throw new Error('not an http(s) link')
  return url.href
}

export function apply(ctx) {
  ctx.inject(['webServer', 'connection'], (web) => {
    web.effect(() => web.webServer.register({
      kind: 'exact',
      path: ROUTE,
      handler: async (req, res) => {
        const rejection = web.connection.requestRejection(req)
        if (rejection) return reply(res, rejection, 'unauthorized')
        if (req.method !== 'POST') return reply(res, 405, 'POST only')
        let url
        try {
          url = await readUrl(req)
        } catch (error) {
          return reply(res, 400, String(error.message ?? error))
        }
        const [cmd, args] = command(url)
        const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
        child.on('error', (error) => ctx.logger?.warn?.('firefox-links: spawn failed', error))
        child.unref()
        reply(res, 204, '')
      },
    }), 'firefox-links: open route')
  })
}
