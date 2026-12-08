// Host half of dsh-tldr (lib/client.js draws the buttons, the TL;DR panel and Walk cards, records
// replies, and speaks with the browser's own voice, so speech costs nothing). The middleman lives
// here: it summarizes answers and turns the owner's spoken reply into a message for the agent.
//   POST /plugins/dsh-tldr/summarize   { answer, context, history, mode: 'tldr' | 'walk' }
//     tldr -> { lang, text }                       two spoken sentences
//     walk -> { lang, cards: [{ title, say, mood }] }    one small card per topic
//   POST /plugins/dsh-tldr/transcribe  16 kHz WAV in -> { text }   (Voxtral via OpenRouter)
//   POST /plugins/dsh-tldr/relay       { said, answer, history, cards, summary } -> { message }
//   POST /plugins/dsh-tldr/visual      { title, say } -> { kind: 'svg' | 'image' | 'none', src, credit }
//   POST /plugins/dsh-tldr/improve     { answer, cards, index } -> { card, bigger }   a better card; bigger = split suggestion
//   POST /plugins/dsh-tldr/expand      { answer, cards, index } -> { cards }          the card split into 2-4
//   POST /plugins/dsh-tldr/host        { mood } -> { src, credit }                    anime reaction GIF (nekos.best)
// The middleman is Sonnet with low effort through the local Meridian proxy (~3 s, on the Claude
// plan); when Meridian is slow or down, Gemini Flash Lite through OpenRouter (~1 s, ~$0.0001) answers.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-tldr'

const BASE = '/plugins/dsh-tldr'
const KEY_FILE = join(homedir(), '.config/transcribe/env')
const MERIDIAN = 'http://127.0.0.1:3456/v1/messages'
const SONNET = 'claude-sonnet-5-5'
const SONNET_TIMEOUT_MS = 15_000
const OPENROUTER = 'https://openrouter.ai/api/v1/chat/completions'
const FALLBACK = 'google/gemini-3.5-flash-lite'
const STT_URL = 'https://openrouter.ai/api/v1/audio/transcriptions'
const STT_MODEL = 'mistralai/voxtral-mini-transcribe-3-0'
const MAX_ANSWER = 12_000
const MAX_TURN = 3_000
const MAX_UPLOAD = 8 * 1024 * 1024
const KEEP = 50

// the anime host's reaction on each card: nekos.best categories (free, no key), friendly ones only
const MOODS = ['happy', 'thumbsup', 'clap', 'dance', 'nod', 'salute', 'think', 'sip', 'shrug', 'confused', 'shocked', 'facepalm', 'nope', 'smug', 'wave', 'bored', 'cry']
const MOOD_RULE = `Give each card a "mood" for an anime host reacting to it, one of: ${MOODS.join(', ')}. `
const SPOKEN = 'Plain spoken words only: no code, file paths, URLs, markdown or symbols; name things the way a person would say them. '
  + 'Report only what the reply says; never invent results or claim work the reply does not state as done. '
  + 'If the reply ends with a question for him, keep that question. '
const TLDR = 'You turn a coding agent\'s reply into a spoken TL;DR for its owner. ' + SPOKEN
  + 'At most two short sentences, under 35 words. Output only the words to speak.'
const WALK = 'You turn a coding agent\'s reply into a walk-through of small cards, one topic per card, for its owner to hear one by one. ' + SPOKEN
  + 'Make 2 to 7 cards in the reply\'s order. Each card: "title" of at most 5 words and "say" of one or two short sentences, under 30 words. '
  + 'If the reply asks him to decide something, the last card holds that question. '
  + MOOD_RULE
  + 'Output only JSON, no code fence: {"cards":[{"title":"...","say":"...","mood":"..."}]}'
// "Make it better" on one card: clearer and fuller, same facts. A topic too big for one card gets a
// suggestion to split, which he accepts or ignores; the split itself is a separate request.
const IMPROVE = 'You rewrite one card of a spoken walk-through of a coding agent\'s reply because its owner found it not enough. ' + SPOKEN
  + 'Use the agent\'s full reply to make the card clearer and more complete on the same topic: "title" of at most 6 words, "say" of up to three short sentences, under 55 words. '
  + 'If this card\'s own topic needs more than one card to be understood, set "bigger" to a short line for him like "This could be 3 cards: setup, the bug, the fix."; '
  + 'the parts must all come from this card\'s topic, never from other cards in the deck. Otherwise null. '
  + MOOD_RULE
  + 'Output only JSON, no code fence: {"title":"...","say":"...","mood":"...","bigger":null}'
const EXPAND = 'You split one topic of a coding agent\'s reply into a short run of spoken cards, because its owner asked to go deeper. ' + SPOKEN
  + 'Make 2 to 4 cards covering only this topic, using the agent\'s full reply. Each card: "title" of at most 5 words and "say" of one or two short sentences, under 35 words. '
  + MOOD_RULE
  + 'Output only JSON, no code fence: {"cards":[{"title":"...","say":"...","mood":"..."}]}'
const RELAY = 'You are the middleman between the user and their coding agent. They just heard a short spoken summary of the agent\'s last reply '
  + 'and answered by voice. Write the message they would type to the agent: first person, their intent exactly, short and precise. '
  + 'Resolve references against what they heard ("the second one", "that", "yes") into the concrete topic, using the summary and the '
  + 'agent\'s full reply. Keep every decision, question and constraint they gave; add no requests, opinions or details of your own. '
  + 'Drop filler and false starts. If they sound unsure, keep it as a question. Write in English unless they spoke only Arabic. '
  + 'Output only the message.'
// mostly-Arabic replies are spoken in dialect; a summarizer left alone drifts between languages
const arabic = (text) => (text.match(/[؀-ۿ]/g)?.length ?? 0) > text.replace(/\s/g, '').length * 0.3
const languageRule = (lang) => (lang === 'ar'
  ? ' Write Levantine Arabic dialect in Arabic script; keep technical names in English.'
  : ' Write English.')

async function openRouterKey() {
  const line = (await readFile(KEY_FILE, 'utf8')).split('\n').find((l) => l.startsWith('OPENROUTER_API_KEY='))
  if (!line) throw new Error(`No OPENROUTER_API_KEY in ${KEY_FILE}`)
  return line.slice('OPENROUTER_API_KEY='.length).trim()
}

async function sonnet(system, user) {
  const res = await fetch(MERIDIAN, {
    method: 'POST',
    signal: AbortSignal.timeout(SONNET_TIMEOUT_MS),
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'meridian' },
    body: JSON.stringify({
      model: SONNET,
      max_tokens: 1500,
      // low effort: as fast as no thinking (~2.8 s), a fixed 1024-token budget measured ~4 s
      output_config: { effort: 'low' },
      system,
      messages: [{ role: 'user', content: user }],
    }),
  })
  if (!res.ok) throw new Error(`Meridian HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const text = ((await res.json()).content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim()
  if (!text) throw new Error('Meridian returned no text')
  return text
}

async function flashLite(system, user) {
  const res = await fetch(OPENROUTER, {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: { authorization: `Bearer ${await openRouterKey()}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: FALLBACK,
      max_tokens: 900,
      reasoning: { effort: 'minimal' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
  })
  if (!res.ok) throw new Error(`OpenRouter HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return String((await res.json()).choices?.[0]?.message?.content ?? '').trim()
}

async function complete(system, user) {
  try {
    return await sonnet(system, user)
  } catch {
    return flashLite(system, user)
  }
}

function parseJson(raw) {
  const body = raw.replace(/^```(?:json)?\s*|\s*```$/g, '')
  return JSON.parse(body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1))
}
const toCard = (c) => ({
  title: String(c?.title ?? '').trim(),
  say: String(c?.say ?? '').trim(),
  mood: MOODS.includes(c?.mood) ? c.mood : 'happy',
})
function parseCards(raw) {
  const { cards } = parseJson(raw)
  if (!Array.isArray(cards)) throw new Error('summarizer returned no cards')
  return cards.map(toCard).filter((c) => c.say).slice(0, 8)
}

// what one card is about, for improve/expand: the whole deck for context, the reply for facts
function cardContext({ answer, cards, index }) {
  const deck = (Array.isArray(cards) ? cards : []).map((c, i) => `${i === index ? '>> ' : ''}${i + 1}. ${c.title}: ${c.say}`).join('\n')
  return `The agent's full reply:\n${String(answer ?? '').slice(0, MAX_ANSWER)}\n\nThe cards (>> marks the one to work on):\n${deck}`
}
async function improve(body) {
  const lang = arabic(String(body.answer ?? '')) ? 'ar' : 'en'
  const out = parseJson(await sonnet(IMPROVE + languageRule(lang), cardContext(body)))
  const card = toCard(out)
  if (!card.say) throw new Error('no better card came back')
  return { card, bigger: typeof out.bigger === 'string' && out.bigger.trim() ? out.bigger.trim() : null }
}
async function expand(body) {
  const lang = arabic(String(body.answer ?? '')) ? 'ar' : 'en'
  const cards = parseCards(await sonnet(EXPAND + languageRule(lang), cardContext(body))).slice(0, 4)
  if (!cards.length) throw new Error('no cards came back')
  return { cards }
}
async function animeHost(mood) {
  const res = await fetch(`https://nekos.best/api/v2/${MOODS.includes(mood) ? mood : 'happy'}`, { signal: AbortSignal.timeout(8_000) })
  if (!res.ok) throw new Error(`nekos.best HTTP ${res.status}`)
  const hit = (await res.json()).results?.[0]
  if (!hit?.url) throw new Error('no reaction found')
  // proxied: Chrome's opaque-response blocking rejects these GIFs when the page loads them directly
  const gif = await fetch(hit.url, { signal: AbortSignal.timeout(10_000) })
  if (!gif.ok) throw new Error(`nekos.best HTTP ${gif.status}`)
  const bytes = Buffer.from(await gif.arrayBuffer())
  if (bytes.length > 4 * 1024 * 1024) throw new Error('reaction too large')
  return { src: `data:image/gif;base64,${bytes.toString('base64')}`, credit: hit.anime_name ?? '' }
}

// earlier exchanges, oldest first: [{ role: 'user' | 'agent', text }]
function historyText(history) {
  const turns = (Array.isArray(history) ? history : []).slice(-6)
    .map((t) => `${t.role === 'user' ? 'User' : 'Agent'}: ${String(t.text ?? '').slice(0, MAX_TURN)}`)
  return turns.length ? `Earlier conversation, oldest first:\n${turns.join('\n\n')}\n\n` : ''
}

async function summarize({ answer, context, history, mode }) {
  const lang = arabic(answer) ? 'ar' : 'en'
  const user = historyText(history)
    + (context ? `Earlier in the same turn:\n${context.slice(-MAX_TURN)}\n\n` : '')
    + `The agent's final reply:\n${answer.slice(0, MAX_ANSWER)}`
  if (mode !== 'walk') return { lang, text: await complete(TLDR + languageRule(lang), user) }
  try {
    return { lang, cards: parseCards(await complete(WALK + languageRule(lang), user)) }
  } catch {
    // malformed JSON from one model: the other usually gets it right
    return { lang, cards: parseCards(await flashLite(WALK + languageRule(lang), user)) }
  }
}

async function relay({ said, answer, history, cards, summary }) {
  const heard = Array.isArray(cards) && cards.length
    ? cards.map((c, i) => `${i + 1}. ${c.title}: ${c.say}`).join('\n')
    : String(summary ?? '')
  const user = historyText(history)
    + `The agent's last reply:\n${String(answer ?? '').slice(0, MAX_ANSWER)}\n\n`
    + `What he heard (summary):\n${heard}\n\n`
    + `What he said back (speech transcript):\n${said}`
  return { message: await complete(RELAY, user) }
}

// One card's figure. Sonnet either draws it (SVG) or names a real thing worth a photo, which is
// fetched from Wikimedia Commons (free, no key). Both come back as data URLs shown in an <img>,
// so a drawn SVG can never run script.
const VISUAL = 'You pick the figure for one small card in a spoken walk-through of a coding agent\'s reply, shown on a phone above the card text. '
  + 'Answer with exactly one of:\n'
  + '1. An SVG you draw: a simple diagram (flow, before/after, steps, structure, numbers) or a minimal flat illustration of the idea. '
  + 'viewBox="0 0 320 180", transparent background, it sits on a dark card: lines and text #e8e4dc, accent #4c8df6, good #3ba55d, bad #e5484d, warn #e0a52c. '
  + 'Text font-family system-ui, font-size 13 or more, at most 6 short labels, all inside the viewBox, no overlap. No script, no external links or images. Output only the <svg>…</svg>.\n'
  + '2. SEARCH: <2-5 English words> when the card is mainly about a specific named real thing (a company, product, logo, place, building, person, animal, object): a real photo beats a drawing there. Prefer this whenever such a name is the subject.\n'
  + '3. NONE when the card is a plain question or nothing visual would help.'
const WIKI_UA = 'dsh-tldr/0.3 (personal use)'
const MAX_SVG = 20_000
function cleanSvg(raw) {
  const svg = raw.slice(raw.indexOf('<svg'), raw.lastIndexOf('</svg>') + 6)
  if (!svg.startsWith('<svg') || svg.length > MAX_SVG || /<script|\bon\w+\s*=|href\s*=\s*["']?(?!#)/i.test(svg)) return null
  return svg.includes('xmlns=') ? svg : svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"')
}
async function commonsSearch(query) {
  const api = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=10'
    + `&prop=imageinfo&iiprop=url|mime|extmetadata&iiurlwidth=640&gsrsearch=${encodeURIComponent(query)}`
  const res = await fetch(api, { signal: AbortSignal.timeout(8_000), headers: { 'user-agent': WIKI_UA } })
  if (!res.ok) return null
  const pages = Object.values((await res.json()).query?.pages ?? {}).sort((a, b) => a.index - b.index)
  // search hits PDFs and scans too; only photos and drawings will do
  return pages.find((p) => /^image\/(jpeg|png|webp|svg)/.test(p.imageinfo?.[0]?.mime ?? '') && p.imageinfo[0].thumburl) ?? null
}
async function wikimedia(query) {
  // long queries often match nothing useful: drop words from the end until something fits
  const words = query.split(/\s+/).filter(Boolean)
  let page = null
  for (let n = words.length; n > 0 && !page; n = n > 2 ? 2 : n - 1) page = await commonsSearch(words.slice(0, n).join(' '))
  if (!page) return null
  const info = page.imageinfo[0]
  const img = await fetch(info.thumburl, { signal: AbortSignal.timeout(8_000), headers: { 'user-agent': WIKI_UA } })
  if (!img.ok) return null
  const type = img.headers.get('content-type') ?? 'image/jpeg'
  const credit = String(info.extmetadata?.Artist?.value ?? '').replace(/<[^>]+>/g, '').trim().slice(0, 60)
  return {
    kind: 'image',
    src: `data:${type};base64,${Buffer.from(await img.arrayBuffer()).toString('base64')}`,
    credit: ['Wikimedia Commons', credit].filter(Boolean).join(' · '),
  }
}
async function visual({ title, say }) {
  // Sonnet only: Flash Lite draws poorly, and a missing figure is fine
  const out = await sonnet(VISUAL, `Card title: ${title}\nCard text: ${say}`)
  if (/^NONE\b/i.test(out.trim())) return { kind: 'none' }
  const search = out.match(/SEARCH:\s*(.+)/i)
  if (search) return (await wikimedia(search[1].trim().slice(0, 60))) ?? { kind: 'none' }
  const svg = cleanSvg(out)
  return svg ? { kind: 'svg', src: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` } : { kind: 'none' }
}

// The owner speaks only English and Arabic. Voxtral auto-detects and sometimes writes a short
// English word in another script ("hello" came back as Devanagari); pinned to English it still
// keeps Arabic in Arabic script.
const FOREIGN = /[^\p{Script=Latin}\p{Script=Arabic}\p{N}\p{P}\p{S}\s]/u
async function voxtral(wav, language) {
  const form = new FormData()
  form.append('model', STT_MODEL)
  if (language) form.append('language', language)
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav')
  const res = await fetch(STT_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(60_000),
    headers: { authorization: `Bearer ${await openRouterKey()}` },
    body: form,
  })
  if (!res.ok) throw new Error(`transcription HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return String((await res.json()).text ?? '').trim()
}
async function transcribe(wav) {
  const text = await voxtral(wav)
  if (!FOREIGN.test(text)) return text
  const english = await voxtral(wav, 'en')
  return FOREIGN.test(english) ? '' : english
}

async function readBody(req, limit) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error('body too large'), { status: 413 })
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
const readJson = async (req) => JSON.parse((await readBody(req, 512 * 1024)).toString('utf8') || '{}')

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

export function apply(ctx) {
  const cache = new Map()
  ctx.inject(['webServer', 'connection'], (web) => {
    const route = (path, handler) => web.effect(() => web.webServer.register({
      kind: 'exact',
      path: `${BASE}/${path}`,
      handler: async (req, res) => {
        const rejection = web.connection.requestRejection(req)
        if (rejection) return reply(res, rejection, { error: 'unauthorized' })
        if (req.method !== 'POST') return reply(res, 405, { error: 'POST only' })
        try {
          reply(res, 200, await handler(req))
        } catch (error) {
          reply(res, error.status ?? 500, { error: String(error?.message ?? error) })
        }
      },
    }), `dsh-tldr: ${path} route`)

    route('summarize', async (req) => {
      const { answer = '', context = '', history = [], mode = 'tldr' } = await readJson(req)
      if (!String(answer).trim()) throw Object.assign(new Error('nothing to summarize'), { status: 400 })
      const key = createHash('sha1').update(`${mode}\0${answer}`).digest('hex')
      let result = cache.get(key)
      if (!result) {
        result = await summarize({ answer: String(answer), context: String(context), history, mode })
        cache.set(key, result)
        for (const k of cache.keys()) if (cache.size > KEEP) cache.delete(k)
      }
      return result
    })

    route('transcribe', async (req) => ({ text: await transcribe(await readBody(req, MAX_UPLOAD)) }))

    route('relay', async (req) => {
      const body = await readJson(req)
      if (!String(body.said ?? '').trim()) throw Object.assign(new Error('nothing was said'), { status: 400 })
      return relay(body)
    })

    route('improve', async (req) => improve(await readJson(req)))
    route('expand', async (req) => expand(await readJson(req)))
    route('host', async (req) => animeHost(String((await readJson(req)).mood ?? '')))

    const figures = new Map()
    route('visual', async (req) => {
      const { title = '', say = '' } = await readJson(req)
      if (!String(say).trim()) throw Object.assign(new Error('no card'), { status: 400 })
      const key = createHash('sha1').update(`${title}\0${say}`).digest('hex')
      let result = figures.get(key)
      if (!result) {
        result = await visual({ title: String(title).slice(0, 200), say: String(say).slice(0, 600) })
        figures.set(key, result)
        for (const k of figures.keys()) if (figures.size > KEEP) figures.delete(k)
      }
      return result
    })
  })
}
