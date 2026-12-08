// A new colour of a design takes that design's number
// (supabase/migrations/20261209120000_colours_share_design_number.sql).
//
// Co-ord Sets used all 99 product numbers on 17 designs because every colour
// had been given a number of its own, and the fifth colour of "Solid shirt
// and Linen pant" was refused. The behaviour is proven on a database by
// scripts/test-product-ids.mjs; these tests pin the promises that must never
// drift: nothing existing is renumbered, a new colour tries its design's
// numbers before a new one, the 99 ceiling stays, and the message says what
// the owner can still do.

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const MIG = 'supabase/migrations/20261209120000_colours_share_design_number.sql'
const SQL = fs.readFileSync(path.join(process.cwd(), MIG), 'utf8')
// The statements only, without the comments that explain them.
const CODE = SQL.replace(/--[^\n]*/g, '')

const fn = (name) => {
  const start = CODE.indexOf(`create or replace function public.${name}(`)
  assert.ok(start >= 0, `${name} is defined`)
  const body = CODE.indexOf('$$', start)
  return CODE.slice(start, CODE.indexOf('$$;', body + 2))
}

test('it renumbers nothing: it only replaces functions', () => {
  assert.match(CODE, /^\s*begin;/m, 'one transaction')
  assert.match(CODE, /^\s*commit;/m)
  assert.doesNotMatch(CODE, /\bupdate\s+public\.products\b/i, 'no product row is rewritten')
  assert.doesNotMatch(CODE, /\b(alter|drop)\s+table\b/i, 'no table is changed')
  assert.doesNotMatch(CODE, /\bdelete\s+from\b|\btruncate\b/i, 'nothing is deleted')
  assert.doesNotMatch(CODE, /\b(create|drop)\s+trigger\b/i, 'the triggers stay as they are')
  assert.doesNotMatch(CODE, /products_sku_key/, 'the uniqueness of the ID is untouched')
})

test('a new colour tries its design’s numbers before taking a new one', () => {
  const assign = fn('assign_product_sku')
  const newRow = assign.slice(assign.indexOf('if new.sku is null'), assign.indexOf('return new;'))
  const design = newRow.indexOf('design_product_number(cat_code, new.design_id, colour_cl, new.id)')
  const next = newRow.indexOf('next_product_number(cat_code)')
  assert.ok(design >= 0, 'the design’s numbers are tried')
  assert.ok(next > design, 'and only then a new number for the category')
  assert.match(newRow, /if num is null then/, 'a new number only when the design has none free')
})

test('a design’s number is only reused for a free ID', () => {
  const helper = fn('design_product_number')
  assert.match(helper, /p\.design_id = p_design_id/, 'only the design’s own numbers')
  assert.match(helper, /p\.sku ~ \('\^' \|\| p_cat_code/, 'in its own category')
  assert.match(helper, /order by 1/, 'lowest first')
  assert.match(helper, /from public\.products p\s+where p\.sku = v_sku and p\.id is distinct from p_self/, 'never an ID another product holds')
  assert.match(helper, /from public\.order_items oi\s+where oi\.sku = v_sku and oi\.product_id is distinct from p_self/,
    'never an ID an order carries for another product')
  assert.match(helper, /pg_advisory_xact_lock\(hashtext\('ruhi\.collection\.product_sku'\), hashtext\(p_cat_code\)\)/,
    'under the same per-category lock as next_product_number')
  assert.match(CODE, /revoke all on function public\.design_product_number\(text, text, text, text\) from public, anon, authenticated;/,
    'and nobody can call it from a browser')
})

test('a new design still meets the ceiling, with a message that says what is still possible (letters after 99 came in 20261209130000)', () => {
  const next = fn('next_product_number')
  assert.match(next, /if next_num > 99 then/, 'two digits are still all the format has')
  assert.match(next, /You can still add colours to the designs already in this category/)
  assert.doesNotMatch(next, /Remove an unused product/, 'no advice that would not help')
})
