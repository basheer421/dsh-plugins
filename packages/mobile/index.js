// Host companion for dsh-mobile (lib/client.js): an install manifest in the page's current colors.
// The stock /manifest.webmanifest is always white, so the home-screen app splashes white under a dark
// theme. The client points <link rel="manifest"> here with ?bg=#rrggbb taken from the live theme.
// Public like the stock manifest: browsers fetch manifests without cookies, and it holds no secrets.
export const name = 'dsh-mobile'

const ROUTE = '/plugins/dsh-mobile/manifest.webmanifest'
const HEX = /^#[0-9a-f]{6}$/i

function manifest(bg) {
  return {
    id: '/',
    name: 'DeepSeek Harness',
    short_name: 'DSH',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: bg,
    theme_color: bg,
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
}

export function apply(ctx) {
  ctx.inject(['webServer'], (web) => {
    web.effect(() => web.webServer.register({
      kind: 'exact',
      path: ROUTE,
      handler: (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' })
          return res.end('GET only')
        }
        const bg = new URL(req.url ?? '/', 'http://local').searchParams.get('bg')
        res.writeHead(200, { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'no-cache' })
        res.end(JSON.stringify(manifest(bg && HEX.test(bg) ? bg.toLowerCase() : '#ffffff')))
      },
    }), 'dsh-mobile: manifest route')
  })
}
