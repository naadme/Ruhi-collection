// The page a link-preview reader (WhatsApp, Instagram, Facebook, …) gets for
// /product/<id>: the shop's own index.html with that product's name and photo
// in its tags. src/lib/linkPreview.js explains what and why; vercel.json
// decides who is sent here. Shoppers are not.
//
// It reads one row with the public key the storefront uses, holds no secret
// and writes nothing. Whatever goes wrong, it still answers with a page: the
// shop's general card, as before.
//
// Never cached by Vercel's edge: its cache does not tell a preview reader from
// a shopper, so a kept copy could be handed to a shopper.

import { previewCard, previewHtml } from '../src/lib/linkPreview.js'

const COLUMNS = 'id,title,type,colour,gender,image,hover,gallery,description,is_active'
// A preview reader gives up after a few seconds; answer before it does.
const WAIT_MS = 4000

// index.html never changes within a deployment, so a warm function keeps it.
const pages = new Map()

async function shopPage(site) {
  if (pages.has(site)) return pages.get(site)
  const response = await fetch(`${site}/index.html`, { signal: AbortSignal.timeout(WAIT_MS) })
  if (!response.ok) throw new Error(`index.html answered ${response.status}`)
  const html = await response.text()
  // A sign-in page (a protected test deployment) is not the shop's page.
  if (!html.includes('<div id="root">')) throw new Error('index.html is not the shop')
  pages.set(site, html)
  return html
}

async function productRow(id) {
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key) throw new Error('Supabase is not configured on this deployment')
  if (!id) return null
  const response = await fetch(
    `${url.replace(/\/$/, '')}/rest/v1/products?select=${COLUMNS}&is_active=eq.true&id=eq.${encodeURIComponent(id)}&limit=1`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(WAIT_MS) },
  )
  if (!response.ok) throw new Error(`Supabase answered ${response.status}`)
  return (await response.json())[0] || null
}

const orNull = (promise) => promise.catch((error) => {
  console.error('[product-preview]', String(error && error.message ? error.message : error))
  return null
})

export default async function handler(req, res) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim()
  const site = `https://${/^[a-z0-9.-]+$/i.test(host) ? host : 'www.ruhi-collections.com'}`
  const id = String([].concat(req.query.id ?? '')[0]).slice(0, 200)

  const [page, row] = await Promise.all([orNull(shopPage(site)), orNull(productRow(id))])
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.status(200).send(previewHtml(page, previewCard(row, { site })))
}
