// After 99, a category's product numbers go on with a letter
// (supabase/migrations/20261209130000_product_numbers_after_99.sql).
//
// Co-ord Sets used all 99 two-digit numbers, so a new co-ord design could not
// be given a Product ID. The sequence now goes 01 … 99, then A0 … Z9 without I
// and O. The behaviour is proven on a database by scripts/test-product-ids.mjs;
// these tests pin what must never drift: nothing existing is renumbered, the
// alphabet skips I and O, every product-number pattern in the database takes
// the letter form, the shop's own shape check agrees with the database, a
// number on an order line counts as used, and the helpers stay private.

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { PRODUCT_ID_RE } from '../src/lib/productIdentity.js'

const MIG = 'supabase/migrations/20261209130000_product_numbers_after_99.sql'
const SQL = fs.readFileSync(path.join(process.cwd(), MIG), 'utf8')
// The statements only, without the comments that explain them.
const CODE = SQL.replace(/--[^\n]*/g, '')

const fn = (name) => {
  const start = CODE.indexOf(`create or replace function public.${name}(`)
  assert.ok(start >= 0, `${name} is defined`)
  const body = CODE.indexOf('$$', start)
  return CODE.slice(start, CODE.indexOf('$$;', body + 2))
}

// The number pattern every product-number check must use.
const NUMBER = '([0-9]{2}|[A-HJ-NP-Z][0-9])'

test('it renumbers nothing: it only replaces functions', () => {
  assert.match(CODE, /^\s*begin;/m, 'one transaction')
  assert.match(CODE, /^\s*commit;/m)
  assert.doesNotMatch(CODE, /\bupdate\s+public\.products\b/i, 'no product row is rewritten')
  assert.doesNotMatch(CODE, /\b(alter|drop)\s+table\b/i, 'no table is changed')
  assert.doesNotMatch(CODE, /\bdelete\s+from\b|\btruncate\b/i, 'nothing is deleted')
  assert.doesNotMatch(CODE, /\b(create|drop)\s+trigger\b/i, 'the triggers stay as they are')
  assert.doesNotMatch(CODE, /products_sku_key/, 'the uniqueness of the ID is untouched')
})

test('the letters skip I and O and give 240 more numbers, 339 in all', () => {
  const alphabets = [...CODE.matchAll(/'([A-Z]{20,})'/g)].map((m) => m[1])
  assert.equal(alphabets.length, 2, 'one alphabet each way')
  for (const a of alphabets) {
    assert.equal(a, 'ABCDEFGHJKLMNPQRSTUVWXYZ')
    assert.doesNotMatch(a, /[IO]/)
  }
  assert.match(fn('product_number_text'), /when p_ordinal between 1 and 99 then lpad\(p_ordinal::text, 2, '0'\)/, 'two digits first')
  assert.match(fn('product_number_text'), /when p_ordinal between 100 and 339 then/, 'then 24 letters × 10 digits')
  assert.match(fn('next_product_number'), /if next_num > 339 then/, 'and nothing after Z9')
  assert.match(fn('next_product_number'), /You can still add colours to the designs already in this category/)
})

test('every product-number check in the database takes the letter form', () => {
  assert.equal(CODE.split(NUMBER).length - 1, 5, 'the next number, a design’s numbers, keeping a number, and both category-code reads')
  assert.ok(!CODE.includes(`'[0-9]{2}[A-Z]{2}$'`), 'no two-digit-only product pattern is left')
  assert.ok(!CODE.includes(`'^[0-9]{2}[0-9]{2}[A-Z]{2}$'`), 'nor a two-digit-only Product ID pattern')
  assert.ok(fn('assign_product_sku').includes(`num !~ '^${NUMBER}$'`), 'an existing product keeps a number with a letter')
  assert.match(fn('design_product_number'), /order by public\.product_number_ordinal\(n\.num\)/, 'a design’s numbers in sequence, not alphabetically')
})

test('the shop and the database agree on the shape of a Product ID', () => {
  const db = new RegExp(`^[0-9]{2}${NUMBER}[A-Z]{2}$`)
  const ids = ['0101BU', '0299YE', '02A0BL', '02H9GE', '02J0GE', '02N9GE', '02P0GE', '02Z9GE',
    '02I0BL', '02O0BL', '02AABL', '020ABL', '0201B', '02A0bl', 'A1A0BL', '02A0BLX']
  for (const id of ids) assert.equal(PRODUCT_ID_RE.test(id), db.test(id), id)
})

test('a number on an order line counts as used', () => {
  assert.match(fn('next_product_number'), /from public\.order_items oi where oi\.sku ~ v_pattern/)
  assert.match(fn('next_category_code'), /from public\.order_items/, 'as it already did for category numbers')
})

test('the helpers cannot be called from a browser', () => {
  for (const sig of ['product_number_ordinal(text)', 'product_number_text(integer)', 'design_product_number(text, text, text, text)']) {
    assert.ok(CODE.includes(`revoke all on function public.${sig} from public, anon, authenticated;`), sig)
  }
})
