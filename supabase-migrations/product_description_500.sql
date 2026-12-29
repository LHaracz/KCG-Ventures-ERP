-- Product descriptions up to 500 characters: raises the Marketing Hub short
-- description limit (printed on wholesale line sheets) from 300 to 500.
-- Nothing else changes: every other limit below is copied unchanged from the
-- current definition (marketing_naming.sql). Existing descriptions are not
-- edited. Run in the Supabase SQL editor BEFORE pushing the code. Safe to
-- run again.
--
-- The per-sheet override (line_sheet_lines.description) already allows 500.

do $$
begin
  if to_regclass('public.marketing_product_profiles') is null then
    raise exception 'Run marketing_sales.sql and marketing_naming.sql first.';
  end if;
end $$;

alter table marketing_product_profiles drop constraint if exists mpp_len;
alter table marketing_product_profiles add constraint mpp_len check (
  coalesce(char_length(tagline), 0) <= 150 and coalesce(char_length(short_description), 0) <= 500
  and coalesce(char_length(long_description), 0) <= 2000 and coalesce(char_length(label_ingredients), 0) <= 2000
  and coalesce(char_length(key_points), 0) <= 1500 and coalesce(char_length(hashtags), 0) <= 2000
  and coalesce(char_length(do_not_say), 0) <= 1000);
