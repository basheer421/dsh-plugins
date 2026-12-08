#!/usr/bin/env node
// Wraps a stdio MCP server that never answers the 2025-11-25 `server/discover` probe (mcp-remote 0.1.x).
// dsh-mcp-client's SDK sends that probe first and waits its 60 s request timeout before falling back to
// `initialize`, so such a server stalls dsh boot by a minute. The shim answers the probe with
// -32601 Method not found (the SDK's immediate fallback signal) and passes every other byte through.
// Usage (as the MCP command): node mcp-discover-shim.mjs <server-cmd> [args...]
import { spawn } from 'node:child_process'

const [cmd, ...args] = process.argv.slice(2)
if (!cmd) {
  process.stderr.write('usage: mcp-discover-shim.mjs <server-cmd> [args...]\n')
  process.exit(2)
}
const child = spawn(cmd, args, { stdio: ['pipe', 'inherit', 'inherit'] })

let buf = ''
process.stdin.on('data', (chunk) => {
  buf += chunk
  for (let i; (i = buf.indexOf('\n')) >= 0;) {
    const line = buf.slice(0, i + 1)
    buf = buf.slice(i + 1)
    let msg
    try { msg = JSON.parse(line) } catch {}
    if (msg?.method === 'server/discover' && msg.id !== undefined) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id,
        error: { code: -32601, message: 'Method not found' } }) + '\n')
      continue
    }
    child.stdin.write(line)
  }
})
process.stdin.on('end', () => {
  if (buf) child.stdin.write(buf)
  child.stdin.end()
})
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => child.kill(sig))
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
