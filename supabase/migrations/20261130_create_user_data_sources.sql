-- Each user's own data collection Google Sheet for "Sync from Google Sheet" and the report
-- masterlist. Users without a row use the default sheet (GOOGLE_SHEETS_IMPORT_FILE_ID).
create table if not exists public.user_data_sources (
  user_id uuid primary key references auth.users(id) on delete cascade,
  google_sheet_url text not null,
  google_sheet_name text,
  updated_at timestamptz not null default now()
);

alter table public.user_data_sources enable row level security;

drop policy if exists "Users can view their own data source" on public.user_data_sources;
create policy "Users can view their own data source"
on public.user_data_sources for select to authenticated
using (auth.uid() = user_id);

drop policy if exists "Users can insert their own data source" on public.user_data_sources;
create policy "Users can insert their own data source"
on public.user_data_sources for insert to authenticated
with check (auth.uid() = user_id);

drop policy if exists "Users can update their own data source" on public.user_data_sources;
create policy "Users can update their own data source"
on public.user_data_sources for update to authenticated
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own data source" on public.user_data_sources;
create policy "Users can delete their own data source"
on public.user_data_sources for delete to authenticated
using (auth.uid() = user_id);
