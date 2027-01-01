-- Run in Supabase SQL Editor. Public read of published listings only.
create table if not exists public.property_listings (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  property_type text not null check (property_type in ('land','house','apartment','commercial','office','warehouse')),
  transaction_type text not null check (transaction_type in ('rent','sale')),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  price numeric check (price >= 0), -- INR; rent per month
  area_sqft numeric check (area_sqft > 0),
  bedrooms integer check (bedrooms >= 0),
  source_url text,
  status text not null default 'draft' check (status in ('draft','published','archived')),
  updated_at timestamptz not null default now()
);
create index if not exists property_listings_location_idx on public.property_listings(latitude,longitude);
alter table public.property_listings enable row level security;
revoke all on public.property_listings from anon, authenticated;
grant select on public.property_listings to anon, authenticated;
drop policy if exists published_listing_read on public.property_listings;
create policy published_listing_read on public.property_listings for select to anon, authenticated using (status='published');
-- Add and update real, consented listings in the Supabase dashboard.
-- Update updated_at manually when editing. No public write policy is enabled.
