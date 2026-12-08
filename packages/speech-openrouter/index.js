// Host half only: registers recognizers with ctx.speechToText (the experimental Voice Input bundle owns
// the microphone UI and the authenticated `speech` Remote). Each recording arrives as a validated
// 16 kHz mono PCM16 WAV and goes either to Handy on this Mac (local, default) or to Mistral's Voxtral
// transcription model on OpenRouter (cloud); nothing is stored.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-speech-openrouter'
export const inject = ['speechToText']

const KEY_FILE = join(homedir(), '.config/transcribe/env')
// OpenRouter serves Mistral's STT models only on this endpoint (chat/completions returns 400).
const MISTRAL_ENDPOINT = 'https://openrouter.ai/api/v1/audio/transcriptions'
// Small dedicated STT model: ~1s for a 4s clip, kept both halves of mixed Arabic/English speech.
const MISTRAL_MODEL = 'mistralai/voxtral-mini-transcribe-3-0'
const TIMEOUT_MS = 60_000
const BYTES_PER_SECOND = 16_000 * 2


// Key file only, never process.env: a stale OPENROUTER_API_KEY exported in a shell profile is
// inherited by the Desktop app and would silently bill another account.
async function apiKey(name = 'OPENROUTER_API_KEY') {
  const text = await readFile(KEY_FILE, 'utf8')
  const line = text.split('\n').find((l) => l.startsWith(`${name}=`))
  if (!line) throw new Error(`No ${name} in ${KEY_FILE}`)
  return line.slice(name.length + 1).trim()
}

async function transcribeMistral(model, { audio, language }, signal) {
  const started = Date.now()
  const form = new FormData()
  form.append('model', model)
  form.append('file', new Blob([audio], { type: 'audio/wav' }), 'speech.wav')
  // Pinning 'ar' would push English words into Arabic script; mixed speech stays on auto-detect.
  if (language === 'en') form.append('language', 'en')
  const res = await fetch(MISTRAL_ENDPOINT, {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    headers: { authorization: `Bearer ${await apiKey()}` },
    body: form,
  })
  if (!res.ok) throw new Error(`OpenRouter transcription HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`)
  const body = await res.json()
  if (typeof body.text !== 'string') throw new Error(`Mistral returned no transcript: ${JSON.stringify(body).slice(0, 300)}`)
  return {
    text: body.text.trim(),
    audioSeconds: Math.max(0, audio.length - 44) / BYTES_PER_SECOND,
    inferenceSeconds: (Date.now() - started) / 1000,
  }
}

// Handy (local): runs the model selected in the Handy app (or config.handyModel) headlessly on this
// Mac via `handy --transcribe-file x.wav --json`. Nothing leaves the laptop. Handy's own app can stay
// open; this is a separate short-lived process that memory-maps the same model file.
const HANDY = '/Applications/Handy.app/Contents/MacOS/handy'

async function transcribeHandy(handyModel, { audio }, signal) {
  const started = Date.now()
  const dir = await mkdtemp(join(tmpdir(), 'dsh-handy-'))
  const wav = join(dir, 'speech.wav')
  try {
    await writeFile(wav, audio)
    const args = ['--transcribe-file', wav, '--json']
    if (handyModel) args.push('--model', handyModel)
    const out = await new Promise((resolve, reject) => {
      const child = execFile(HANDY, args, { timeout: TIMEOUT_MS, maxBuffer: 4 << 20, signal }, (err, stdout) => (err ? reject(err) : resolve(stdout)))
      child.stdin?.end()
    })
    const line = out.split('\n').find((l) => l.trim().startsWith('{'))
    const body = line ? JSON.parse(line) : null
    if (typeof body?.text !== 'string') throw new Error(`Handy returned no transcript: ${out.slice(0, 300)}`)
    return {
      text: body.text.trim(),
      audioSeconds: body.audio_secs ?? Math.max(0, audio.length - 44) / BYTES_PER_SECOND,
      inferenceSeconds: (Date.now() - started) / 1000,
    }
  } finally {
    rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

export function apply(ctx, config) {
  const handyModel = config?.handyModel || ''
  const mistralModel = config?.mistralModel || MISTRAL_MODEL
  ctx.effect(() => ctx.speechToText.register({
    info: {
      id: 'mistral',
      name: `Mistral (${mistralModel})`,
      location: 'cloud',
      languages: ['auto', 'en', 'ar'],
    },
    transcribe: (input, signal) => transcribeMistral(mistralModel, input, signal),
  }), 'speech-openrouter: mistral provider')
  if (existsSync(HANDY)) ctx.effect(() => ctx.speechToText.register({
    info: {
      id: 'handy',
      name: 'Handy (on this Mac, model picked in Handy)',
      location: 'local',
      languages: ['auto', 'en', 'ar'],
    },
    transcribe: (input, signal) => transcribeHandy(handyModel, input, signal),
  }), 'speech-openrouter: handy provider')
}
