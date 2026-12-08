#!/usr/bin/env node
// Set the tailnet login password (scrypt hash in ~/.dsh/tailnet-pass). Takes effect immediately.
//   node set-password.mjs             prompt (hidden)
//   node set-password.mjs --generate  random password, printed once and copied to the clipboard
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import readline from 'node:readline'
import { PASS_FILE, hashPassword } from './index.js'

async function prompt(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
  rl._writeToOutput = (s) => rl.output.write(s.startsWith(question) ? s : '')
  const answer = await new Promise((res) => rl.question(question, res))
  rl.close()
  process.stdout.write('\n')
  return answer
}

let password
if (process.argv.includes('--generate')) {
  password = crypto.randomBytes(15).toString('base64url')
  try {
    execFileSync('pbcopy', { input: password })
    console.log('copied to clipboard')
  } catch {}
  console.log(`password: ${password}`)
} else {
  password = await prompt('New password: ')
  if (password !== (await prompt('Again: '))) throw new Error('passwords differ')
  if (password.length < 10) throw new Error('use at least 10 characters')
}
writeFileSync(PASS_FILE, hashPassword(password) + '\n', { mode: 0o600 })
console.log(`saved hash to ${PASS_FILE}`)
