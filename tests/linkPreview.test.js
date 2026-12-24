// Link previews of /product/<id> (24 Dec 2026): WhatsApp, Instagram and other
// preview readers get the product's own name and photo; shoppers get the same
// static page as before.

import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { DEFAULT_CARD, PREVIEW_READERS, previewCard, previewHtml, previewTags } from '../src/lib/linkPreview.js'
import handler from '../api/product-preview.js'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const page = read('index.html')
const site = 'https://www.ruhi-collections.com'
const upload = 'https://xhsjwhzutalckeektluj.supabase.co/storage/v1/object/public/product-images/navy.jpg'
const navy = {
  id: 'solid-combo-navy', title: 'Solid Combo - Dark navy', colour: 'Dark navy', type: 'coord-set', gender: 'women',
  image: upload, gallery: [upload], hover: null, description: 'Soft  cotton\r\n\r\nTwo pockets', is_active: true,
}
const contents = (html, key) =>
  [...html.matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]*)"/g)].filter((m) => m[1] === key).map((m) => m[2])

// ---- who is sent to the preview ---------------------------------------------

const { rewrites } = JSON.parse(read('vercel.json'))

test('vercel.json sends only preview readers of product pages to the function, ahead of the catch-all', () => {
  assert.deepEqual(rewrites, [
    {
      source: '/product/:id',
      has: [{ type: 'header', key: 'user-agent', value: PREVIEW_READERS }],
      destination: '/api/product-preview?id=:id',
    },
    { source: '/(.*)', destination: '/index.html' },
  ])
})

test('preview readers match', () => {
  for (const ua of [
    'WhatsApp/2.23.20.0 A', 'WhatsApp/2.24.1.78 I', 'WhatsApp/2.2412.54 N',
    'facebookexternalhit/1.1', 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0',
    'TelegramBot (like TwitterBot)', 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)', 'Twitterbot/1.0',
  ]) assert.match(ua, new RegExp(PREVIEW_READERS), ua)
})

test('shoppers never match, in-app browsers included; nor do search crawlers', () => {
  for (const ua of [
    'Mozilla/5.0 (Linux; Android 14; SM-A145F; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36 Instagram 361.0.0.46.88 Android',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 360.0.0.30.84',
    'Mozilla/5.0 (Linux; Android 13; wv) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/490.0.0.63.82;]',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 WhatsApp/2.24',
    'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36 Telegram-Android/11.4',
    'Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36 [Pinterest/Android]',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  ]) assert.doesNotMatch(ua, new RegExp(PREVIEW_READERS), ua)
})

// ---- what the card says -----------------------------------------------------

test('a link to a colour shows that colour, with a small photo at a full address', () => {
  assert.deepEqual(previewCard(navy, { site }), {
    title: 'Solid Combo – Dark navy',
    description: 'Soft cotton · Two pockets',
    image: 'https://xhsjwhzutalckeektluj.supabase.co/storage/v1/render/image/public/product-images/navy.jpg?width=640&resize=contain&quality=70',
    url: `${site}/product/solid-combo-navy`,
  })
  const own = previewCard({ ...navy, gallery: null, image: '/images/products/stripes-dress-pink.jpg' }, { site })
  assert.equal(own.image, `${site}/images/products/stripes-dress-pink-640.jpg`)
})

test('a PNG is asked for narrower, to stay under WhatsApp’s 600 KB', () => {
  assert.match(previewCard({ ...navy, gallery: [upload.replace('.jpg', '.png')] }, { site }).image, /navy\.png\?width=400&resize=contain/)
})

test('a product without a photo, colour or description still gets a full card', () => {
  const card = previewCard({ ...navy, title: 'Plain Top', colour: null, image: null, gallery: [], description: ' ' }, { site })
  assert.equal(card.title, 'Plain Top')
  assert.equal(card.description, DEFAULT_CARD.description)
  assert.equal(card.image, `${site}/images/ruhi-logo-square.jpg`, 'the logo, not another product')
})

test('unknown, hidden and foreign products show the shop’s card and never their own name', () => {
  for (const row of [null, undefined, {}, { ...navy, is_active: false }, { ...navy, gender: 'men' }]) {
    const card = previewCard(row, { site })
    assert.equal(card.title, DEFAULT_CARD.title)
    assert.equal(card.url, `${site}/`)
    assert.match(card.image, /^https:\/\//)
  }
})

test('a long description is cut at a word', () => {
  const { description } = previewCard({ ...navy, description: 'lovely cotton '.repeat(40) }, { site })
  assert.ok(description.length <= 160)
  assert.match(description, /(lovely|cotton)…$/)
})

// ---- the page ---------------------------------------------------------------

test('the page keeps everything but its tags, and has each tag once', () => {
  const html = previewHtml(page, previewCard(navy, { site }))
  for (const key of ['description', 'og:title', 'og:image', 'og:url', 'twitter:title', 'twitter:image']) {
    assert.equal(contents(html, key).length, 1, key)
  }
  assert.equal(html.match(/<title>/g).length, 1)
  assert.equal(contents(html, 'og:image:width').length, 0, 'the general photo’s size is not this photo’s')
  for (const kept of ['GTM-K6SNCLPC', '<div id="root"></div>', 'name="viewport"', 'name="theme-color"', 'rel="icon"', '/src/main.jsx']) {
    assert.ok(html.includes(kept), kept)
  }
})

test('names and descriptions are escaped and never read as a pattern', () => {
  const nasty = { ...navy, colour: null, title: `"><script>alert('x')</script> $& & Co`, description: `a "quoted" <b> & $1` }
  const html = previewHtml(page, previewCard(nasty, { site }))
  assert.ok(!html.includes('<script>alert'))
  assert.deepEqual(contents(html, 'og:title'), ['&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; $&amp; &amp; Co'])
  assert.deepEqual(contents(html, 'og:description'), ['a &quot;quoted&quot; &lt;b&gt; &amp; $1'])
})

test('without the shop’s page a bare one still carries the tags', () => {
  const card = previewCard(navy, { site })
  for (const nothing of [null, '', '<html>Sign in</html>']) assert.ok(previewHtml(nothing, card).includes(previewTags(card)))
})

// ---- the function -----------------------------------------------------------

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

async function ask({ id = navy.id, host = 'www.ruhi-collections.com', rows = [navy], shop = page, dbStatus = 200 } = {}) {
  process.env.VITE_SUPABASE_URL = 'https://db.example'
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'public-key'
  const asked = []
  globalThis.fetch = async (url) => {
    asked.push(String(url))
    if (String(url).startsWith('https://db.example')) return new Response(JSON.stringify(rows), { status: dbStatus })
    if (shop === null) throw new Error('unreachable')
    return new Response(shop)
  }
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, status(c) { this.code = c; return this }, send(b) { this.body = b } }
  await handler({ headers: { 'x-forwarded-host': host }, query: { id } }, res)
  return { ...res, asked }
}

test('the function answers with the product’s card and is never cached', async () => {
  const res = await ask()
  assert.equal(res.code, 200)
  assert.equal(res.headers['Cache-Control'], 'no-store')
  assert.deepEqual(contents(res.body, 'og:title'), ['Solid Combo – Dark navy'])
  const db = res.asked.find((u) => u.startsWith('https://db.example'))
  assert.match(db, /is_active=eq\.true&id=eq\.solid-combo-navy&limit=1$/)
})

test('an id cannot change the database question, nor a strange host the links', async () => {
  const res = await ask({ id: 'x&is_active=eq.false', host: 'evil"><script>', rows: [] })
  assert.ok(res.asked.some((u) => u.includes('id=eq.x%26is_active%3Deq.false&limit=1')))
  assert.deepEqual(contents(res.body, 'og:url'), [`${site}/`])
})

test('an unknown product, a database error or a missing page still gets a card', async () => {
  const quiet = console.error
  console.error = () => {}
  try {
    assert.deepEqual(contents((await ask({ rows: [] })).body, 'og:url'), [`${site}/`])
    assert.deepEqual(contents((await ask({ dbStatus: 500 })).body, 'og:url'), [`${site}/`])
    const bare = await ask({ host: 'other.example', shop: null })
    assert.equal(bare.code, 200)
    assert.deepEqual(contents(bare.body, 'og:title'), ['Solid Combo – Dark navy'])
  } finally { console.error = quiet }
})
