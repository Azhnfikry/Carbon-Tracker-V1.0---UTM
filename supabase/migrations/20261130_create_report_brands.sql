-- Each user's report template (brand kit): name, tagline, colours, font, cover style and
-- images as data URIs. Users without a row get the built-in UTM template.
create table if not exists public.report_brands (
  user_id uuid primary key references auth.users(id) on delete cascade,
  brand jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.report_brands enable row level security;

drop policy if exists "Users can view their own report brand" on public.report_brands;
create policy "Users can view their own report brand"
on public.report_brands for select to authenticated
using (auth.uid() = user_id);

drop policy if exists "Users can insert their own report brand" on public.report_brands;
create policy "Users can insert their own report brand"
on public.report_brands for insert to authenticated
with check (auth.uid() = user_id);

drop policy if exists "Users can update their own report brand" on public.report_brands;
create policy "Users can update their own report brand"
on public.report_brands for update to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own report brand" on public.report_brands;
create policy "Users can delete their own report brand"
on public.report_brands for delete to authenticated
using (auth.uid() = user_id);
