-- =====================================================================
-- Plusieurs lieux par tâche : tasks.address reste le lieu principal (agenda,
-- exports, récurrences), task_places porte les lieux supplémentaires.
-- Les contacts ont une adresse, pour reconnaître le contact d'un lieu.
-- =====================================================================

create table public.task_places (
  id          uuid primary key default gen_random_uuid(),
  task_id     uuid not null references public.tasks (id) on delete cascade,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  address     text not null check (length(trim(address)) between 1 and 500),
  position    double precision not null default 0,
  created_at  timestamptz not null default now()
);

create index task_places_task_idx on public.task_places (task_id, position);

alter table public.task_places enable row level security;
create policy "task_places_own" on public.task_places
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.tasks t where t.id = task_id and t.user_id = (select auth.uid()))
  );

alter table public.contacts
  add column address text not null default '' check (length(address) <= 500);
