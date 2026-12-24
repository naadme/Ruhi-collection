import usePageTitle from '../hooks/usePageTitle'
import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { AlertTriangle, ChevronLeft, Heart, RotateCcw, Truck } from 'lucide-react'
import { useProducts } from '../context/ProductsContext'
import { useCategories } from '../context/CategoriesContext'
import { useCart } from '../context/CartContext'
import { useWishlist } from '../context/WishlistContext'
import Img from '../components/Img'
import { PRODUCT_PHOTO_SIZES } from '../lib/imageSrcSet'
import QtyControl from '../components/QtyControl'
import { imageFramingStyle } from '../lib/imageFraming'
import ProductCard from '../components/ProductCard'
import ReviewsSection from '../components/ReviewsSection'
import ReviewHighlight from '../components/ReviewHighlight'
import { RatingLine, RatingPill } from '../components/Stars'
import { useRatings } from '../context/RatingsContext'
import { inr } from '../lib/pricing'
import ExpressNote from '../components/ExpressNote'
import { MAX_QTY } from '../lib/checkout'
import { shownDescription, variantFor } from '../lib/productGrouping'
import { fetchPublishedReviews } from '../lib/reviewStore'
import { reviewSummary } from '../lib/reviews'
import { newEventId, trackEcommerce, trackSafely } from '../lib/tracking'
import { cartEvent, contactEvent, interactionEvent, productParams, viewedItem } from '../lib/trackingItems'
import { LISTS } from '../lib/itemLists'
import ItemList from '../components/ItemList'
import { site } from '../data/site'
import { cleanProductUrl, productWhatsAppLink } from '../lib/whatsapp'
import WhatsAppButton from '../components/WhatsAppButton'
import StickyBuyBar from '../components/StickyBuyBar'
import { SizeChartLink } from '../components/SizeChart'
import { prefetchCheckout } from '../lib/checkoutPage'
import useExpressOffer from '../hooks/useExpressOffer'
import { designRows, inStockSizes, isColourSoldOut, isDesignSoldOut, isSizeSoldOut, soldOutSizes } from '../lib/stock'
import { soldOutBlock } from '../lib/soldOutParts'
import { NoLongerAvailable, SoldOutBlock } from '../components/SoldOutParts'

// How long a colour and size must stay on screen before view_item goes out.
// Opening another colour briefly renders it with the previous colour's size
// before that choice resets; the wait keeps the in-between state out of GTM.
const VIEW_SETTLE_MS = 300

// "You may also like" is four more photos (~150 kB on a phone), far below the
// first screen. On a slow connection they were downloading at the same time
// as the main photo (Lighthouse, 13 Nov 2026), so the section now waits until
// the main photo has loaded — or this long after the product appears.
const RELATED_WAIT_MS = 3000

function Gallery({ product, rating, onRating, onPhotoLoad, soldOutLabel }) {
  const shots = [...new Set(
    (product.gallery?.length ? product.gallery : [product.image, product.hover]).filter(Boolean)
  )]
  const [active, setActive] = useState(0)
  if (!shots.length) {
    return <div className="w-full aspect-[3/4] bg-neutral-100 rounded-sm" role="img" aria-label={product.title} />
  }
  const src = shots[Math.min(active, shots.length - 1)]
  return (
    <div>
      <div className="relative w-full aspect-[3/4] bg-neutral-100 overflow-hidden">
        {/* The photo a shopper from an ad waits for: first in the browser's queue.
            Its sizes are the ones the page's early preload uses
            (src/boot/earlyStart.js), so the two share one download. */}
        <Img src={src} style={imageFramingStyle(product.image_framing, src)} alt={`${product.title} — view ${active + 1}`} loading="eager" fetchpriority={active === 0 ? 'high' : undefined} onLoad={onPhotoLoad} sizes={PRODUCT_PHOTO_SIZES} className="w-full h-full object-cover" />
        {product.badge && (
          <span className="absolute top-3 left-3 bg-brand-badge text-white text-[11px] font-bold px-2 py-1 rounded-sm font-ui">{product.badge}</span>
        )}
        {/* "Sold out" / "Sold out in this colour" on the photo itself: what a
            shopper arriving from an ad sees first. */}
        {soldOutLabel && (
          <span className="absolute top-3 right-3 bg-black/80 text-white text-[12px] font-bold px-2 py-1 rounded-sm font-ui">{soldOutLabel}</span>
        )}
        {/* The rating on the photo itself: on a phone the photo fills the
            first screen, so this is where a shopper arriving from an ad first
            sees what customers thought. Tapping it opens the reviews. */}
        {rating && <RatingPill rating={rating} onClick={onRating} large className="absolute bottom-3 left-3" />}
      </div>
      {shots.length > 1 && (
        <div className="flex flex-wrap gap-2 mt-3">
          {shots.map((s, i) => (
            <button
              key={s}
              onClick={() => setActive(i)}
              aria-label={`Show image ${i + 1} of ${shots.length}`}
              aria-current={active === i}
              className={`w-20 h-24 overflow-hidden border-2 rounded-lg transition ${active === i ? 'border-black' : 'border-transparent opacity-60 hover:opacity-100'}`}
            >
              <Img src={s} style={imageFramingStyle(product.image_framing, s)} alt="" sizes="80px" className="w-full h-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export default function Product() {
  const { id } = useParams()
  const { getProduct, listable, loading, answered, error, source, reload } = useProducts()
  // The category name on the breadcrumb, the product page and the back link is
  // the client's own label — renamed in the dashboard whenever they like.
  const { typeLabel } = useCategories()
  const p = getProduct(id)
  const navigate = useNavigate()
  const { add } = useCart()
  const { has, toggle } = useWishlist()

  const [size, setSize] = useState(null)
  const [qty, setQty] = useState(1)
  const [problem, setProblem] = useState('')

  // A design with any sold-out size: fetch the block's code now, so it is
  // here before she taps a sold-out size or scrolls to it.
  const anySoldOut = useMemo(() => designRows(p).some((r) => soldOutSizes(r).length > 0), [p])
  useEffect(() => { if (anySoldOut) soldOutBlock.prefetch() }, [anySoldOut])

  // The phone buy bar stands in for the page's own buttons while they are off
  // screen, and steps aside when they are in view so the two never show at once.
  // A callback ref, so the observer follows the buttons whenever they are
  // actually rendered — including after a "Try again" brings the page back.
  const [ctaEl, setCtaEl] = useState(null)
  const [ctaInView, setCtaInView] = useState(false)
  useEffect(() => {
    if (!ctaEl || typeof IntersectionObserver === 'undefined') return undefined
    const watch = new IntersectionObserver(([entry]) => setCtaInView(entry.isIntersecting))
    watch.observe(ctaEl)
    return () => watch.disconnect()
  }, [ctaEl])

  // The main photo first (RELATED_WAIT_MS). Once shown, the section stays.
  const [relatedReady, setRelatedReady] = useState(false)
  useEffect(() => {
    if (relatedReady || !answered) return undefined
    const timer = setTimeout(() => setRelatedReady(true), RELATED_WAIT_MS)
    return () => clearTimeout(timer)
  }, [relatedReady, answered])

  // On a phone the colours are one swipeable row: bring the chosen colour into
  // it (a link can open on the twelfth colour), without moving the page.
  const colourRow = useRef(null)
  useEffect(() => {
    const row = colourRow.current
    const pill = row?.querySelector('[aria-current="true"]')
    if (!row || !pill || row.scrollWidth <= row.clientWidth) return
    row.scrollLeft = pill.offsetLeft - (row.clientWidth - pill.offsetWidth) / 2
  }, [id, answered])

  // The page waits for the real catalogue: the bundled seed would show a
  // placeholder price (₹900) to a shopper arriving from an ad, then change it.
  // If the database could not be read at all, the seed is not shown either.
  const unreadable = answered && Boolean(error) && source === 'seed'
  // The name is safe to show while waiting (analytics reads the title on
  // arrival); only the seed's price is not.
  usePageTitle(unreadable ? 'Product' : p ? p.title : answered ? 'No longer available' : 'Product')

  // Reset the selections whenever the shopper opens a different product.
  useEffect(() => {
    setSize(null); setQty(1); setProblem('')
  }, [id])

  // A link that names a size — every link in the product feed does, one per
  // size (tracking brief, Section 5) — opens with that size chosen, as long
  // as this colour stocks it.
  const [params] = useSearchParams()
  const linkedSize = params.get('size') || ''
  const linkedVariant = p ? variantFor(p.colors?.length > 1 ? p.colors : [], id) || p : null
  const stocked = linkedVariant ? (linkedVariant.sizes?.length ? linkedVariant.sizes : p.sizes || []) : []
  const linkedOk = Boolean(linkedSize) && stocked.includes(linkedSize)
  useEffect(() => {
    if (linkedOk) setSize(linkedSize)
  }, [id, linkedSize, linkedOk])

  // The published reviews of this design — every colour row it has — read once
  // and used twice: in the headline rating above the price, and in the list
  // below the description. Only `status = 'approved'` ever comes back, because
  // that is all the table's policy lets this page see; a review waiting for
  // moderation cannot reach here by any route.
  const reviewIds = useMemo(() => {
    const rows = p?.colors?.length ? p.colors : p ? [p] : []
    return [...new Set(rows.map((r) => r?.id).filter(Boolean))]
  }, [p])
  const [reviews, setReviews] = useState([])
  useEffect(() => {
    let alive = true
    setReviews([])
    if (!reviewIds.length) return () => { alive = false }
    fetchPublishedReviews(reviewIds)
      .then((rows) => { if (alive) setReviews(rows) })
      .catch(() => { /* the page is not the reviews */ })
    return () => { alive = false }
  }, [reviewIds])
  // The rating every touchpoint on this page shows — the photo, the title, the
  // quote beside the buttons, the phone buy bar: this design's published
  // reviews. Until its own list has loaded, the shop-wide ratings already read
  // for the cards (the same reviews) stand in, so the stars do not pop in
  // late for a shopper who came from a listing. The numbers typed into the
  // product editor are never shown.
  const summary = useMemo(() => reviewSummary(reviews), [reviews])
  const { ratingFor } = useRatings()
  const listed = p ? ratingFor(p) : null
  const rating = summary.count > 0 ? { average: summary.average, count: summary.count } : listed

  // GTM's view_item (tracking brief, Annexure A3): the colour and size on
  // screen — the first size until the shopper picks one — and again each time
  // either changes. Nothing goes out until the real catalogue has given the
  // product its Product ID.
  //
  // A send for a new size on the same colour page is marked size_change: Meta
  // gets every one, as the brief asks, while GA4 counts one product view per
  // page and learns about the size from select_size instead.
  const viewed = viewedItem(p, id, size, { category: p ? typeLabel(p.type) : '' })
  const viewedId = viewed?.item_id || ''
  // Express by air, and the A/B test of it (src/hooks/useExpressOffer.js): a
  // visitor counts once the real product is on screen, the moment view_item
  // goes out, in both versions.
  const expressOffered = useExpressOffer(Boolean(viewedId))
  const viewedPage = useRef(null)
  useEffect(() => {
    if (!viewedId) return undefined
    const timer = setTimeout(() => {
      const sizeChange = viewedPage.current === id
      viewedPage.current = id
      const message = cartEvent('view_item', [viewed], {
        eventId: newEventId(),
        params: sizeChange ? { size_change: true } : undefined,
      })
      if (message) trackEcommerce(message)
    }, VIEW_SETTLE_MS)
    return () => clearTimeout(timer)
    // Keyed on the variant: a price edited in the dashboard while the page is
    // open is the same product view.
  }, [viewedId])

  if (unreadable) {
    return (
      <section className="text-center py-32 px-4">
        <h1 className="text-[34px] md:text-[42px]">We couldn't load this product</h1>
        <p className="text-black/60 mt-3 text-[17px]">Please check your connection and try again.</p>
        <button type="button" onClick={() => reload()} className="btn-outline mt-8">Try again</button>
      </section>
    )
  }

  if (!answered) {
    return (
      // Laid out like the page below, so nothing moves when the product arrives:
      // the same padding, and a line held where the breadcrumb goes.
      <section className="max-w-[1300px] mx-auto px-4 md:px-7 py-8 md:py-12 min-h-screen" aria-busy="true" aria-label="Loading product">
        {/* The watchdog has given up waiting but the request is still going:
            say so in that line, rather than leave a silent skeleton on a slow
            connection. */}
        {loading
          ? <p aria-hidden="true" className="mb-6 text-[14px] w-3/4 bg-neutral-200 rounded animate-pulse">&nbsp;</p>
          : <p className="mb-6 text-[14px] text-black/60">Still loading — your connection seems slow.</p>}
        <div className="grid md:grid-cols-2 gap-10 lg:gap-16 animate-pulse">
          <div className="w-full aspect-[3/4] bg-neutral-200 rounded" />
          {/* Beside the photo only. On a phone the text sits under it, and how
              far under depends on whether this colour has more than one photo
              (a row of thumbnails), which is not known yet: bars drawn there
              jumped 108px on the ad's page (24 Dec 2026). */}
          <div className="hidden md:block space-y-4 pt-4">
            <div className="h-4 bg-neutral-200 rounded w-1/3" />
            <div className="h-9 bg-neutral-200 rounded w-3/4" />
            <div className="h-6 bg-neutral-200 rounded w-1/4" />
            <div className="h-14 bg-neutral-200 rounded w-full mt-8" />
          </div>
        </div>
      </section>
    )
  }

  if (!p) {
    // A link to a style we stopped selling (hidden) or a mistyped one: never a
    // dead end (src/components/NoLongerAvailable.jsx, fetched on demand).
    return (
      <Suspense fallback={<section className="py-32" aria-busy="true" />}>
        <NoLongerAvailable id={id} />
      </Suspense>
    )
  }

  // Colourways are one catalogue row per colour, already collected onto the
  // product by ProductsContext — nothing is invented here, the selector can
  // only offer colours the catalogue actually shoots. The route id may be the
  // card's id or any of those rows, so a shared link or an old bookmark opens
  // on the colour it names.
  const colors = p.colors && p.colors.length > 1 ? p.colors : []
  const chosen = variantFor(colors, id)
  // Everything the shopper looks at follows the chosen colour: its photo set,
  // its own row id — so the cart and the order keep the colour, while the
  // title stays the base product name. Its price and compare-at come from that
  // row too: they are the numbers the cart, the checkout and `create_order()`
  // will all charge, so showing any other row's price would be a lie.
  const shown = chosen
    ? {
        ...p,
        id: chosen.id,
        price: chosen.price,
        compare: chosen.compare,
        image: chosen.image,
        hover: chosen.hover,
        gallery: chosen.gallery,
        // Sizes belong to the colour row, not to the design. The catalogue
        // carries them per row and `create_order()` checks the chosen size
        // against the row it is actually ordering, so showing the lead colour's
        // list would advertise sizes the chosen colour does not stock — or hide
        // ones it does. The selector follows the colour, like everything else.
        sizes: chosen.sizes && chosen.sizes.length ? chosen.sizes : p.sizes,
        // Sold-out sizes belong to the colour row too (src/lib/stock.js).
        sold_out_sizes: chosen.sold_out_sizes || [],
      }
    : p
  // A heart saved before the catalogue was grouped still names its own colour
  // row, so follow whichever id actually holds the save.
  const savedId = [p.id, ...colors.map((c) => c.id)].find((x) => has(x)) || p.id

  const fav = has(savedId)
  const off = shown.compare ? Math.round((1 - shown.price / shown.compare) * 100) : 0
  const needsSize = shown.sizes.length > 1 && !size

  // Sold out (20 Nov 2026, src/lib/stock.js): every size of the colour on
  // screen, the size she tapped, or every colour of the design. The buy
  // buttons then give way to what she can buy instead.
  const designOut = isDesignSoldOut(p)
  const colourOut = isColourSoldOut(shown)
  const sizeOut = !colourOut && isSizeSoldOut(shown, size)
  const blockOn = colourOut || sizeOut
  // Other colours of this set she could buy (in her size, once she has one).
  const othersInStock = colors.filter((c) => c.id !== shown.id && (size ? inStockSizes(c).includes(size) : inStockSizes(c).length > 0)).length
  const toBlock = () => {
    const el = document.getElementById('sold-out-block')
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    el?.focus({ preventScroll: true })
  }
  // Sold-out colours stay choosable, struck through, at the end of the row.
  const colourList = [...colors.filter((c) => !isColourSoldOut(c)), ...colors.filter(isColourSoldOut)]

  // The colour on screen, as the cart and the order name it.
  const shownColour = (colors.length ? chosen?.color : '') || p.colour
  const choose = (s) => {
    // A chosen size is the clearest sign of buying: fetch the checkout's code
    // now, so "Buy it now" opens it without a wait (src/lib/checkoutPage.js).
    if (!isSizeSoldOut(shown, s)) prefetchCheckout()
    // GA4's select_size: the size a shopper picks, also when it is the first
    // size the page already assumed — which sizes people weigh up, per design.
    if (s !== size) {
      trackSafely(() => interactionEvent('select_size', {
        size: s,
        color: shownColour,
        ...productParams(viewedItem(p, id, s, { category: typeLabel(p.type) })),
      }, { eventId: newEventId() }))
    }
    setSize(s); setProblem('')
  }
  // The bar's "Choose size": bring the sizes into view and say why.
  const chooseSizeFromBar = () => {
    const el = document.getElementById('size-options')
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el?.focus({ preventScroll: true })
    setProblem('Choose a size before adding this item.')
  }

  // Every rating on the page opens the reviews: scrolled to, and focus moved to
  // their heading so a keyboard or screen reader lands there too.
  const toReviews = () => {
    const el = document.getElementById('reviews')
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    document.getElementById('reviews-heading')?.focus({ preventScroll: true })
  }

  // `method` is the button used, which GA4 receives with add_to_cart:
  // add_to_cart, buy_now or sticky_bar.
  const place = (goToCheckout, method) => {
    if (needsSize) {
      setProblem('Choose a size before adding this item.')
      document.getElementById('size-options')?.focus()
      return
    }
    if (qty < 1 || qty > MAX_QTY) {
      setProblem(`Quantity must be between 1 and ${MAX_QTY}.`)
      return
    }
    // Nothing sold out can be added: show what she can buy instead.
    if (isSizeSoldOut(shown, size || shown.sizes[0])) {
      toBlock()
      return
    }
    add(shown.id, qty, size || shown.sizes[0], chosen && chosen.color, { openDrawer: !goToCheckout, method })
    if (goToCheckout) navigate('/checkout')
  }

  const whatsAppHref = productWhatsAppLink({
    number: site.whatsappNumber,
    title: p.title,
    color: chosen && chosen.color,
    size,
    price: shown.price > 0 ? inr(shown.price) : '',
    url: cleanProductUrl(window.location.origin, shown.id),
  })

  // Recommendations never include a sold-out item (`listable`, src/lib/stock.js),
  // nor this design in any of its colours.
  const ownIds = new Set([p.id, ...colors.map((c) => c.id)])
  const notOwn = (x) => !ownIds.has(x.id) && !(x.colors || []).some((c) => ownIds.has(c.id))
  const rel = listable.filter((x) => x.type === p.type && notOwn(x)).slice(0, 4)
  const fallback = listable.filter(notOwn).slice(0, 4)
  const related = rel.length ? rel : fallback

  return (
    <section className="max-w-[1300px] mx-auto px-4 md:px-7 py-8 md:py-12">
      <nav aria-label="Breadcrumb" className="mb-6 text-[14px] text-black/55">
        <Link to="/" className="hover:text-black">Home</Link>
        <span aria-hidden="true" className="mx-2">/</span>
        <Link to={`/shop?type=${p.type}`} className="hover:text-black">{typeLabel(p.type)}</Link>
        <span aria-hidden="true" className="mx-2">/</span>
        <span className="text-black/80">{p.title}</span>
      </nav>

      <div className="grid md:grid-cols-2 gap-10 lg:gap-16">
        <Gallery key={shown.id} product={shown} rating={rating} onRating={toReviews} onPhotoLoad={() => setRelatedReady(true)} soldOutLabel={designOut ? 'Sold out' : colourOut ? 'Sold out in this colour' : ''} />

        {/* `min-w-0`: a grid item is never narrower than its content by
            default, and the colour row is wider than a phone on purpose. */}
        <div className="min-w-0">
          <p className="text-sm text-black/60 uppercase tracking-widest">{typeLabel(p.type)}</p>
          <div className="flex items-start justify-between gap-4 mt-2">
            <h1 className="text-[32px] md:text-[42px] leading-tight">{p.title}</h1>
            <button
              onClick={() => {
                // GA4's add_to_wishlist for a save (not for taking one back),
                // with the colour and size on screen.
                if (!fav) trackSafely(() => cartEvent('add_to_wishlist', [viewed], { eventId: newEventId() }))
                toggle(savedId)
              }}
              aria-label={fav ? 'Remove from wishlist' : 'Add to wishlist'}
              aria-pressed={fav}
              className="shrink-0 w-11 h-11 rounded-full border border-black/20 grid place-items-center hover:border-black transition"
            >
              <Heart size={19} strokeWidth={1.6} fill={fav ? '#C08576' : 'none'} stroke={fav ? '#C08576' : '#4A2C23'} />
            </button>
          </div>

          {/* Stars, the average and the count, under the title where a shopper
              looks before the price; the count opens the reviews. Nothing is
              drawn until the design has a published review: "0.0 (0 reviews)"
              would read as broken rather than new. */}
          <RatingLine rating={rating} onClick={toReviews} className="mt-3" />

          {shown.price > 0 && (
            <>
              <p className="font-ui font-bold text-[26px] mt-4 flex gap-4 items-baseline">
                <span className="text-red-600">{inr(shown.price)}</span>
                {shown.compare && <>
                  <s className="text-gray-400 font-normal text-lg">{inr(shown.compare)}</s>
                  <span className="text-green-700 text-[17px]">{off}% off</span>
                </>}
              </p>
              <p className="text-black/60 text-sm mt-1">Taxes included.</p>
            </>
          )}

          {/* A sold-out colour says so by the price, with the way to what is
              in stock right under it. */}
          {colourOut && (
            <p className="mt-2 text-[15px] text-black/70">
              <b className="font-semibold text-black">{designOut ? 'Sold out' : `${shownColour || 'This colour'} is sold out`}</b>
              {' · '}
              <button type="button" onClick={toBlock} className="underline underline-offset-2">
                {!designOut && othersInStock > 0 ? `See ${othersInStock} ${othersInStock === 1 ? 'colour' : 'colours'} in stock` : 'See similar styles'}
              </button>
            </p>
          )}

          {/* No Product ID here (26 Nov 2026): shoppers mistook the code for
              something they had to note or quote. The page's own address
              already names this exact colour, and the order shows the product
              link and the colour. The code stays for the team (admin, owner
              email, Orders sheet). */}

          {/* A colour change swaps the URL to the colour's own row so the
              link stays shareable, but it replaces the current history entry
              instead of pushing one — otherwise the Back button would walk
              backwards through every colour the shopper tried rather than
              returning to the page they came from. */}
          {colors.length > 1 && (
            // `min-w-0`: a fieldset is never narrower than its content by
            // default, so the one-row colour list would widen the whole page.
            <fieldset className="mt-7 min-w-0">
              <legend className="text-sm mb-2">Colour <span className="text-black/55">— {chosen.color}</span></legend>
              {/* One swipeable row on a phone: a design with a dozen colours
                  would otherwise push the size and the buttons down by several
                  rows. They wrap as before on larger screens. */}
              <div ref={colourRow} className="relative flex gap-3 overflow-x-auto -mx-4 px-4 py-1 -my-1 md:m-0 md:p-0 md:flex-wrap md:overflow-visible">
                {colourList.map((c) => {
                  const out = isColourSoldOut(c)
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => navigate(`/product/${c.id}`, { replace: true })}
                      aria-label={`View ${p.title} in ${c.color}${out ? ' (sold out)' : ''}`}
                      aria-current={c.id === shown.id}
                      className={`shrink-0 whitespace-nowrap h-11 min-w-[52px] px-4 rounded-full font-ui transition ${c.id === shown.id ? 'bg-black text-white border-black' : out ? 'border border-black/20 text-black/45' : 'border border-black/40 hover:border-black'}${out ? ' line-through' : ''}`}
                    >
                      {c.color}
                    </button>
                  )
                })}
              </div>
            </fieldset>
          )}

          <fieldset className="mt-7 relative" id="size-options" tabIndex={-1}>
            <legend className="text-sm mb-2">Size {needsSize && !colourOut && <span className="text-red-600">*</span>}</legend>
            {/* The chart for this category, opened from a link so the page
                itself does not grow (src/components/SizeChart.jsx). */}
            <div className="absolute right-0 top-0 -translate-y-0.5">
              <SizeChartLink
                type={p.type} sizes={shown.sizes} selected={size}
                onOpen={() => trackSafely(() => interactionEvent('view_size_chart', productParams(viewed), { eventId: newEventId() }))}
              />
            </div>
            <div className="flex flex-wrap gap-3">
              {shown.sizes.map((s) => {
                // A sold-out size stays on screen, struck through: hidden, it
                // reads as "doesn't come in my size". Tapping it shows what is
                // in stock in that size instead.
                const out = isSizeSoldOut(shown, s)
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => choose(s)}
                    aria-pressed={size === s}
                    aria-label={out ? `${s}, sold out` : undefined}
                    className={`h-11 min-w-[52px] px-4 rounded-full font-ui transition ${size === s ? 'bg-black text-white border-black' : out ? 'border border-black/20 text-black/45' : 'border border-black/40 hover:border-black'}${out ? ' line-through' : ''}`}
                  >
                    {s}
                  </button>
                )
              })}
            </div>
          </fieldset>

          {blockOn ? (
            // What she can buy instead takes the buy buttons' place
            // (src/components/SoldOutBlock.jsx): never a dead end.
            <div id="sold-out-block" ref={setCtaEl} tabIndex={-1} className="outline-none scroll-mt-24">
              <Suspense fallback={<div className="mt-7 min-h-[16rem]" aria-hidden="true" />}>
                <SoldOutBlock
                  design={p} shown={shown} colour={shownColour} size={size || ''}
                  colourOut={colourOut} designOut={designOut}
                  onPick={(c) => navigate(`/product/${c.id}${size ? `?size=${encodeURIComponent(size)}` : ''}`, { replace: true })}
                />
              </Suspense>
            </div>
          ) : (
            <>
              <p className="mt-6 mb-2 text-sm">Quantity</p>
              <QtyControl qty={qty} onChange={(v) => { setQty(Math.min(MAX_QTY, Math.max(1, v))); setProblem('') }} />

              {problem && (
                <p role="alert" className="mt-4 flex items-center gap-2 text-[15px] text-red-700">
                  <AlertTriangle size={16} className="shrink-0" /> {problem}
                </p>
              )}

              <div ref={setCtaEl}>
                <button
                  onClick={() => place(false, 'add_to_cart')}
                  className="block w-full mt-7 h-14 border-2 border-black text-lg rounded-lg hover:bg-black hover:text-white transition"
                >
                  Add to cart
                </button>
                {/* The press starts the checkout's code on its way before the
                    tap completes, for designs with no size to choose. */}
                <button onPointerDown={() => prefetchCheckout()} onClick={() => place(true, 'buy_now')} className="block w-full mt-3 h-14 bg-brand-cta text-white text-lg font-medium rounded-lg hover:bg-brand-cta-hover transition">
                  Buy it now
                </button>
              </div>
            </>
          )}

          {/* One customer's words where the decision is made, with a way to
              every review (src/components/ReviewHighlight.jsx). */}
          <ReviewHighlight reviews={reviews} count={summary.count} onSeeAll={toReviews} />

          <p className="mt-6 flex items-start gap-2 text-[14px] text-black/60">
            <Truck size={16} className="mt-[1px] shrink-0 text-brand-green" />
            <span>
              Free shipping for all products · Delivery in 7-10 working days
              {/* Express by air (19 Nov 2026), while the owner has it on. */}
              <ExpressNote on={expressOffered} className="block mt-1" />
            </span>
          </p>
          <p className="mt-2 flex items-start gap-2 text-[14px] text-black/60">
            <RotateCcw size={16} className="mt-[1px] shrink-0 text-brand-green" />
            <span>
              5-day returns if your item arrives damaged or wrong (unboxing video required).{' '}
              <Link to="/policies/refund-policy" className="underline underline-offset-2 hover:text-black">Details</Link>
            </span>
          </p>

          {/* The block itself is unconditional: the heading always marks where
              the description lives, even for a product whose description is
              still empty (the catalogue ships with none filled in), so the
              section never appears and disappears between products or
              colourways. Only the copy inside it is conditional. */}
          <div className="mt-7 border-t border-black/10 pt-6">
            <h2 className="text-[18px] font-bold mb-2">Description</h2>
            {/* `whitespace-pre-line` is what keeps the paragraph and line
                breaks an admin typed in the description textarea: without it a
               browser collapses every newline and the text renders as one
                run-on block. It renders plain text only — no HTML is involved.
                `shownDescription` trims only what a textarea leaves at the two
                ends, so a description of nothing but spaces reads as none at
                all rather than as an empty paragraph. */}
            {shownDescription(p.desc) && (
              <p className="text-[18px] leading-8 text-black/70 whitespace-pre-line">{shownDescription(p.desc)}</p>
            )}
          </div>

          {/* Approved customer reviews, and an open "Write a review" form.
              What gets published, and which reviews say "Verified purchase",
              is the owner's decision in the admin panel. */}
          <ReviewsSection product={p} reviews={reviews} />
        </div>
      </div>

      {/* While the block is showing, it already offers similar sets. */}
      {relatedReady && !blockOn && related.length > 0 && (
        <>
          <h2 className="text-[30px] mt-20 mb-6">You may also like</h2>
          <ItemList list={LISTS.related} products={related}>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-x-1 gap-y-6">
              {related.map((x) => <ProductCard key={x.id} product={x} />)}
            </div>
          </ItemList>
        </>
      )}

      <Link to={`/shop?type=${p.type}`} className="inline-flex items-center gap-1.5 mt-12 text-[15px] text-black/60 hover:text-black">
        <ChevronLeft size={16} /> Back to {typeLabel(p.type)}
      </Link>

      <StickyBuyBar
        enabled={shown.price > 0}
        visible={!ctaInView}
        price={shown.price}
        compare={shown.compare}
        rating={rating}
        onRating={toReviews}
        needsSize={needsSize}
        onChooseSize={chooseSizeFromBar}
        onAdd={() => place(false, 'sticky_bar')}
        soldOut={blockOn ? (!designOut && othersInStock > 0 ? 'Other colours' : 'Similar styles') : ''}
        onSoldOut={toBlock}
      />

      <WhatsAppButton
        lifted={shown.price > 0 && !ctaInView}
        href={whatsAppHref}
        onClick={() => trackSafely(() => contactEvent(whatsAppHref, { location: 'product_whatsapp_button', product: viewed, eventId: newEventId() }))}
      />
    </section>
  )
}
