// The card WhatsApp, Instagram and other apps show for a product link: that
// product's own name, colour and photo (24 Dec 2026).
//
// Those apps read a page's <meta> tags without running its scripts, and every
// address of this shop is the same index.html, so every link showed the same
// card. vercel.json sends only the apps' preview readers (PREVIEW_READERS) to
// api/product-preview.js, which answers with that same index.html and this
// product's tags in it. Shoppers never reach that function: their page stays
// the static file, with no database read to wait for.
//
// Pure, so tests/linkPreview.test.js can run it without a network.

import { isClientProduct } from './clientProducts.js'
import { imageCopy, resizedUpload } from './imageSrcSet.js'
import { absoluteUrl } from './productFeed.js'
import { partsOf } from './productGrouping.js'

const SHOP = 'Ruhi Womens Clothing'
export const DEFAULT_CARD = {
  title: `${SHOP} — Co-ord Sets, Dresses & Tops`,
  description: 'Shop co-ord sets, dresses, tops and shirts at Ruhi Womens Clothing. Free shipping for all products.',
  image: '/images/products/stripes-dress-blue.jpg',
}

/**
 * The user agents vercel.json sends to the preview, as the value of its `has`
 * condition (tests/linkPreview.test.js keeps the two the same).
 *
 * WhatsApp's reader starts with "WhatsApp/"; a shopper's browser starts with
 * "Mozilla/", so an in-app browser that mentions WhatsApp is not matched.
 * Google's and Bing's search crawlers are left out on purpose: they run the
 * page's scripts and keep getting exactly what shoppers get.
 */
export const PREVIEW_READERS =
  '^(WhatsApp/.*|.*(facebookexternalhit|Facebot|Twitterbot|TelegramBot|Slackbot|LinkedInBot|Discordbot|Pinterestbot|SkypeUriPreview).*)$'

// A product without a photo shows the logo, never another product's photo.
const LOGO = '/images/ruhi-logo-square.jpg'

const MAX_DESCRIPTION = 160
const oneLine = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()
/** The owner writes one fact per line: "Fabric - Georgette · Lining available". */
const joinLines = (value) => String(value ?? '').split(/[\r\n]+/).map(oneLine).filter(Boolean).join(' · ')

/** Cut at a word, so a long description never ends in half of one. */
function shorten(text, max) {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${cut.slice(0, space > max / 2 ? space : max - 1).trimEnd()}…`
}

/**
 * What the card says. `row` is the `products` row the link names, or null.
 *
 * Every colour is its own row with its own id, so a link to a colour shows
 * that colour. A link to an unknown or hidden product shows the shop's own
 * card, so a preview never tells anyone the name of a hidden product.
 */
export function previewCard(row, { site }) {
  const sold = row && row.id && row.is_active !== false && isClientProduct(row)
  const parts = sold ? partsOf(row) : null
  const name = sold ? oneLine(parts ? parts.name : row.title) : ''
  if (!name) return { ...DEFAULT_CARD, image: smallPhoto(DEFAULT_CARD.image, site), url: `${site}/` }
  const photo = (Array.isArray(row.gallery) ? row.gallery : []).concat([row.image, row.hover]).find(Boolean)
  return {
    title: parts ? `${name} – ${oneLine(parts.colour)}` : name,
    description: shorten(joinLines(row.description), MAX_DESCRIPTION) || DEFAULT_CARD.description,
    image: smallPhoto(photo || LOGO, site),
    url: `${site}/product/${encodeURIComponent(row.id)}`,
  }
}

// WhatsApp shows no photo over 600 KB. The 640 px copy the shop's lists use is
// at most 154 KB for a JPEG, but up to 1,041 KB for a PNG (all 163 photos
// checked, 24 Dec 2026), so a PNG is asked for narrower (at least 300 px is needed).
const PNG_WIDTH = 400

/** A small copy of the photo, as a full address. */
function smallPhoto(src, site) {
  const png = /\.png$/i.test(src) ? resizedUpload(src, PNG_WIDTH) : null
  return absoluteUrl(png || imageCopy(src)?.small || src, site).replace(/ /g, '%20')
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ESCAPES[c])

/** The tags for one card, every value escaped. */
export function previewTags(card) {
  const meta = (attr, key, value) => `<meta ${attr}="${key}" content="${escapeHtml(value)}" />`
  return [
    `<title>${escapeHtml(card.title)}</title>`,
    meta('name', 'description', card.description),
    meta('property', 'og:site_name', SHOP),
    meta('property', 'og:type', 'website'),
    meta('property', 'og:locale', 'en_IN'),
    meta('property', 'og:title', card.title),
    meta('property', 'og:description', card.description),
    meta('property', 'og:url', card.url),
    meta('property', 'og:image', card.image),
    meta('property', 'og:image:alt', card.title),
    meta('name', 'twitter:card', 'summary_large_image'),
    meta('name', 'twitter:title', card.title),
    meta('name', 'twitter:description', card.description),
    meta('name', 'twitter:image', card.image),
  ].join('\n')
}

const OLD_TAGS = /<title>[^<]*<\/title>\s*|<meta (?:name="(?:description|twitter:[^"]*)"|property="og:[^"]*")[^>]*>\s*/g

/**
 * The shop's page with this card's tags in place of the general ones. The
 * page itself stays whole, so anyone it reaches still gets a working shop.
 * Without a page to put them in (it could not be read), a bare one is made.
 */
export function previewHtml(page, card) {
  const tags = previewTags(card)
  if (!/<meta charset="UTF-8" \/>/.test(page || '')) {
    return `<!doctype html><html lang="en"><head><meta charset="UTF-8" />\n${tags}\n</head><body><a href="${escapeHtml(card.url)}">${escapeHtml(card.title)}</a></body></html>`
  }
  // A function, not a string: "$&" in a product's name must stay text.
  return page.replace(OLD_TAGS, '').replace('<meta charset="UTF-8" />', (charset) => `${charset}\n${tags}`)
}
