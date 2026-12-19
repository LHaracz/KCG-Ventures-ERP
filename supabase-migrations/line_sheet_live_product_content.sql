-- Line sheets: photos and descriptions come live from Marketing Hub > Products.
-- Run in the Supabase SQL editor AFTER marketing_sales.sql, BEFORE pushing the
-- code that reads these columns. Safe to run again.
--
-- Each line used to keep a copy of the product's description and photo from
-- when it was added, so later changes never reached the PDF. Lines now say
-- whether their own description or photo is an override. Existing rows get
-- false, so they show the product's current values; their stored copies are
-- kept (nothing is deleted) but no longer used unless marked as overrides.
alter table line_sheet_lines add column if not exists description_override boolean not null default false;
alter table line_sheet_lines add column if not exists photo_override boolean not null default false;
