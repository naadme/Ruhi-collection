-- Ruhi Collection — a new colour of a design takes that design's number.
--
-- The Product ID is CCPPCL: the category's number, the product's number in
-- that category (01 … 99) and the colour's two letters
-- (20261020120000_product_skus.sql). When the IDs were introduced the
-- database could not tell which rows were colours of one design, so every
-- colour row was given a number of its own: a design in 16 colours used 16
-- of its category's 99 numbers. Co-ord Sets ran out on 8 Dec 2026 with only
-- 17 designs (98 colour rows), and the fifth colour of "Solid shirt and Linen
-- pant" was refused with "This category already holds 99 products".
--
-- Since 2 Nov every row knows its design (`products.design_id`,
-- 20261102130000_design_ids.sql). Its trigger runs before this one — BEFORE
-- triggers fire in name order, and products_assign_design_id sorts ahead of
-- products_assign_sku — so a new row arrives here with its design already
-- set. From now on:
--
--   * A new colour of a design that already has colours in its category takes
--     the design's lowest number, with its own colour letters. "Solid shirt
--     and Linen pant" is 0296LA, 0297BL, 0298BR and 0299YE; a new Green
--     becomes 0296GE. The letters keep the colours apart, so every colour
--     still has an ID of its own and no two rows ever share one.
--   * If that ID is taken (the design already has a colour with those
--     letters), the design's next number is tried, then the next. Only when
--     none of the design's own numbers is free — in practice, a brand-new
--     design — is a new number taken for the category, exactly as before.
--   * An ID an order line carries for another product is never given to a
--     new one, so an old order can never name a different product.
--   * An edit that has to move a product off its ID (a colour or category
--     change that would collide) also tries its design's numbers first.
--
-- Nothing existing is renumbered: every Product ID in the shop, in the Meta
-- and Google catalogues (their item IDs are built from it), in GA4 and on
-- every order stays exactly as it is. Only rows saved from now on are
-- affected.
--
-- A brand-new design still needs a number of its own, and Co-ord Sets has none
-- left. Its message now says so plainly, and that colours can still be added
-- to the designs already there.
--
-- To revert: run sections 4 and 5 of 20261020120000_product_skus.sql again
-- (next_product_number and assign_product_sku), then
--   drop function if exists public.design_product_number(text, text, text, text);

begin;

-- ---------------------------------------------------------------------------
-- 1. The first of a design's own numbers that is free for a colour.
-- ---------------------------------------------------------------------------
-- NULL when the design has no colour in this category yet, or when every one
-- of its numbers already carries these colour letters.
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
    select distinct substr(p.sku, 3, 2)
      from public.products p
     where p.design_id = p_design_id
       and p.id is distinct from p_self
       and p.sku ~ ('^' || p_cat_code || '[0-9]{2}[A-Z]{2}$')
     order by 1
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

-- Only the trigger below calls it (as the function owner); nobody needs to
-- call it from a browser.
revoke all on function public.design_product_number(text, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. A new number for the category: unchanged, with a message that says what
--    is still possible.
-- ---------------------------------------------------------------------------
create or replace function public.next_product_number(p_code text)
returns text
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  next_num integer;
begin
  -- Locked per category, so two products added at the same instant in the same
  -- category take different numbers.
  perform pg_advisory_xact_lock(hashtext('ruhi.collection.product_sku'), hashtext(p_code));

  select coalesce(max(substr(sku, 3, 2)::integer), 0) + 1
    into next_num
    from public.products
   where sku ~ ('^' || p_code || '[0-9]{2}[A-Z]{2}$');

  -- Two digits are all the format has. Failing loudly beats quietly writing
  -- an ID that no longer means what the format says it means. Since colours
  -- share their design's number, only a brand-new design gets here.
  if next_num > 99 then
    raise exception 'All 99 product numbers in this category are used, so a new design cannot get a Product ID here yet. You can still add colours to the designs already in this category. Ask the developer to make room for new designs.'
      using errcode = 'P0001';
  end if;

  return lpad(next_num::text, 2, '0');
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. products.sku: a new colour joins its design's number.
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
  if num !~ '^[0-9]{2}$' then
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

commit;
