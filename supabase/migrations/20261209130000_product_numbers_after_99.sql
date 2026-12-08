-- Ruhi Collection — after 99, a category's product numbers go on with a letter.
--
-- The Product ID is CCPPCL, and PP — the design's number in its category —
-- had two digits, 01 … 99. Until 9 Dec 2026 every colour took a number of its
-- own, so Co-ord Sets used all 99 on 17 designs. Since then a new colour shares
-- its design's number (20261209120000_colours_share_design_number.sql), but a
-- brand-new co-ord design still had no number left.
--
-- PP now goes on after 99 with a letter and a digit, still six characters:
--
--   01 … 99, then A0 … A9, B0 … B9, … H9, J0 … N9, P0 … Z9
--
-- without the letters I and O, which read as 1 and 0 in an ID someone copies
-- by hand. That is 240 more designs per category, 339 in all. The next co-ord
-- design is 02A0 plus its colour letters (02A0BL), its other colours share
-- 02A0, and the design after it is 02A1.
--
-- Nothing existing changes. Every Product ID stays as it is, a category that
-- has numbers left keeps counting (Dresses' next design is 18), and only a
-- category past 99 ever sees a letter. The category number, the colour letters
-- and the length are unchanged; Meta, Google and GA4 take letters in an item
-- ID, and nothing in the shop's code checks the ID's shape.
--
-- Also: a number on an order line now counts as used, so a deleted design's
-- number is never handed to a new design while an old order still names it —
-- the rule the category numbers follow since 20261021140000. On 9 Dec no
-- category's next number changes because of it: the highest number in every
-- category is on a current product.
--
-- To revert: run 20261209120000_colours_share_design_number.sql again, then
-- section 2 of 20261021140000_category_code_never_reused.sql
-- (next_category_code), then
--   drop function if exists public.product_number_ordinal(text);
--   drop function if exists public.product_number_text(integer);
-- IDs given out with a letter in the meantime stay unique, and the old
-- functions keep them (an existing product's number is never rewritten).

begin;

-- ---------------------------------------------------------------------------
-- 1. A product number and its place in the sequence.
-- ---------------------------------------------------------------------------
-- 01 … 99 are 1 … 99; A0 … Z9 (no I, no O) are 100 … 339. NULL for anything
-- that is not a product number.
create or replace function public.product_number_ordinal(p_num text)
returns integer
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_num ~ '^[0-9]{2}$' then p_num::integer
    when p_num ~ '^[A-HJ-NP-Z][0-9]$' then
      100 + (strpos('ABCDEFGHJKLMNPQRSTUVWXYZ', substr(p_num, 1, 1)) - 1) * 10
          + substr(p_num, 2, 1)::integer
  end
$$;

-- The other way: 1 … 99 are 01 … 99; 100 … 339 are A0 … Z9. NULL outside.
create or replace function public.product_number_text(p_ordinal integer)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_ordinal between 1 and 99 then lpad(p_ordinal::text, 2, '0')
    when p_ordinal between 100 and 339 then
      substr('ABCDEFGHJKLMNPQRSTUVWXYZ', (p_ordinal - 100) / 10 + 1, 1)
        || ((p_ordinal - 100) % 10)::text
  end
$$;

revoke all on function public.product_number_ordinal(text) from public, anon, authenticated;
revoke all on function public.product_number_text(integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. A new design's number: the next after the highest ever used.
-- ---------------------------------------------------------------------------
create or replace function public.next_product_number(p_code text)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_pattern text := '^' || p_code || '([0-9]{2}|[A-HJ-NP-Z][0-9])[A-Z]{2}$';
  next_num  integer;
begin
  -- Locked per category, so two products added at the same instant in the same
  -- category take different numbers.
  perform pg_advisory_xact_lock(hashtext('ruhi.collection.product_sku'), hashtext(p_code));

  -- The highest number the category has ever used: on its products, and on
  -- the order lines' own snapshot of the Product ID.
  select coalesce(max(public.product_number_ordinal(substr(ids.sku, 3, 2))), 0) + 1
    into next_num
    from (
      select p.sku from public.products p where p.sku ~ v_pattern
      union all
      select oi.sku from public.order_items oi where oi.sku ~ v_pattern
    ) as ids;

  -- Six characters are all the format has. Failing loudly beats quietly
  -- writing an ID that no longer means what the format says it means.
  if next_num > 339 then
    raise exception 'All 339 product numbers in this category are used (01–99, then A0–Z9), so a new design cannot get a Product ID here. You can still add colours to the designs already in this category.'
      using errcode = 'P0001';
  end if;

  return public.product_number_text(next_num);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. A design's own numbers, lowest first, letters after 99.
-- ---------------------------------------------------------------------------
create or replace function public.design_product_number(
  p_cat_code  text,
  p_design_id text,
  p_colour_cl text,
  p_self      text
)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_num text;
  v_sku text;
begin
  if p_cat_code is null or p_design_id is null or p_colour_cl is null then
    return null;
  end if;

  -- The lock next_product_number takes, so two saves at the same moment in
  -- the same category take turns.
  perform pg_advisory_xact_lock(hashtext('ruhi.collection.product_sku'), hashtext(p_cat_code));

  for v_num in
    select n.num
      from (select distinct substr(p.sku, 3, 2) as num
              from public.products p
             where p.design_id = p_design_id
               and p.id is distinct from p_self
               and p.sku ~ ('^' || p_cat_code || '([0-9]{2}|[A-HJ-NP-Z][0-9])[A-Z]{2}$')) as n
     order by public.product_number_ordinal(n.num)
  loop
    v_sku := p_cat_code || v_num || p_colour_cl;
    if not exists (select 1 from public.products p
                    where p.sku = v_sku and p.id is distinct from p_self)
       and not exists (select 1 from public.order_items oi
                        where oi.sku = v_sku and oi.product_id is distinct from p_self) then
      return v_num;
    end if;
  end loop;

  return null;
end;
$$;

revoke all on function public.design_product_number(text, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. products.sku: an existing product keeps its number, letters included.
-- ---------------------------------------------------------------------------
create or replace function public.assign_product_sku()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  cat_code  text;
  colour_cl text;
  num       text;
  wanted    text;
begin
  select coalesce(c.code, '00') into cat_code
    from public.categories c
   where c.key = coalesce(btrim(coalesce(new.type, '')), '');

  -- '00' says "this product's category has no code" — never invented as a
  -- real category, because real codes start at 01.
  if cat_code is null or cat_code = '' then
    cat_code := '00';
  end if;

  colour_cl := public.sku_colour_code(new.colour, new.title);

  if new.sku is null or btrim(new.sku) = '' then
    -- A new colour of a design already in this category takes the design's
    -- number; a brand-new design takes the category's next number.
    num := public.design_product_number(cat_code, new.design_id, colour_cl, new.id);
    if num is null then
      num := public.next_product_number(cat_code);
    end if;
    new.sku := cat_code || num || colour_cl;
    return new;
  end if;

  -- An existing product: the number it was given is kept, and only the parts
  -- that describe what it IS now are refreshed — so changing a colour updates
  -- its colour letters, and moving it to another category updates its category
  -- letters, without the product ever losing its place in the sequence.
  num := substr(new.sku, 3, 2);
  if num !~ '^([0-9]{2}|[A-HJ-NP-Z][0-9])$' then
    num := public.design_product_number(cat_code, new.design_id, colour_cl, new.id);
    if num is null then
      num := public.next_product_number(cat_code);
    end if;
  end if;

  wanted := cat_code || num || colour_cl;

  -- Never take an ID somebody else already holds: if the refreshed value
  -- collides, the product moves to another of its design's numbers, or else
  -- to the category's next number.
  if wanted <> new.sku
    and exists (select 1 from public.products p where p.sku = wanted and p.id <> new.id) then
    num := public.design_product_number(cat_code, new.design_id, colour_cl, new.id);
    if num is null then
      num := public.next_product_number(cat_code);
    end if;
    wanted := cat_code || num || colour_cl;
  end if;

  new.sku := wanted;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. The next category number reads Product IDs with a letter too.
-- ---------------------------------------------------------------------------
-- Unchanged otherwise (20261021140000): the highest code ever used, on the
-- categories, the products and the order lines, plus one.
create or replace function public.next_category_code()
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  next_num integer;
begin
  -- One lock for the whole table: two admins creating categories at the same
  -- moment take turns instead of both reading the same maximum.
  perform pg_advisory_xact_lock(hashtext('ruhi.collection.category_code'));

  select coalesce(max(used), 0) + 1
    into next_num
    from (
      select nullif(btrim(code), '')::integer as used
        from public.categories
       where code ~ '^[0-9]+$'
      union all
      select substr(sku, 1, 2)::integer
        from public.products
       where sku ~ '^[0-9]{2}([0-9]{2}|[A-HJ-NP-Z][0-9])[A-Z]{2}$'
      union all
      select substr(sku, 1, 2)::integer
        from public.order_items
       where sku ~ '^[0-9]{2}([0-9]{2}|[A-HJ-NP-Z][0-9])[A-Z]{2}$'
    ) as codes;

  if next_num > 99 then
    raise exception 'Every two-digit category code is in use, so no more categories can be numbered. Please contact support.'
      using errcode = 'P0001';
  end if;

  return lpad(next_num::text, 2, '0');
end;
$$;

commit;
