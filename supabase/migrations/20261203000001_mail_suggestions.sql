-- =====================================================================
-- Mails -> tâches : l'Edge Function "mail-scan" lit la boîte Gmail (IMAP,
-- mot de passe d'application en secret Supabase), Gemini repère les mails
-- qui demandent une action et propose une tâche. L'utilisateur valide.
-- Chaque matin (vers 7 h) ou à la demande.
-- =====================================================================

alter table public.settings
  add column mail_enabled boolean not null default false,
  add column last_mail_scan_on date,
  add column last_mail_scan_at timestamptz;

create table public.mail_suggestions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  message_id   text not null,
  from_name    text not null default '',
  from_addr    text not null default '',
  subject      text not null default '',
  received_at  timestamptz,
  title        text not null check (length(trim(title)) between 1 and 200),
  summary      text not null default '',
  due_at       timestamptz,
  priority     smallint not null default 2 check (priority between 1 and 4),
  status       text not null default 'pending' check (status in ('pending', 'accepted', 'dismissed')),
  task_id      uuid references public.tasks (id) on delete set null,
  created_at   timestamptz not null default now(),
  unique (user_id, message_id)
);

create index mail_suggestions_pending_idx on public.mail_suggestions (user_id, status, received_at desc);

-- Mails déjà analysés (intéressants ou non) : on ne les renvoie pas à l'IA.
create table public.mail_seen (
  user_id     uuid not null references auth.users (id) on delete cascade,
  message_id  text not null,
  seen_at     timestamptz not null default now(),
  primary key (user_id, message_id)
);

alter table public.mail_suggestions enable row level security;
create policy "mail_suggestions_read_own" on public.mail_suggestions
  for select to authenticated using (user_id = (select auth.uid()));
-- L'utilisateur ne fait que valider ou écarter une suggestion.
create policy "mail_suggestions_update_own" on public.mail_suggestions
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
revoke insert, delete on public.mail_suggestions from anon, authenticated;
revoke update on public.mail_suggestions from anon, authenticated;
grant update (status, task_id) on public.mail_suggestions to authenticated;

alter table public.mail_seen enable row level security;
revoke all on public.mail_seen from anon, authenticated;

alter table public.ai_usage drop constraint if exists ai_usage_feature_check;
alter table public.ai_usage add constraint ai_usage_feature_check
  check (feature in ('draft_email', 'reply_email', 'next_steps', 'breakdown', 'plan', 'parse_task', 'prepa', 'mail'));

-- Analyse du matin : utilisateurs activés, pas encore analysés aujourd'hui
-- (heure locale), à partir de 7 h. Réservation atomique.
create or replace function public.claim_mail_scans()
returns table (user_id uuid)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
    update public.settings s
       set last_mail_scan_on = (now() at time zone s.timezone)::date
     where s.mail_enabled
       and extract(hour from (now() at time zone s.timezone)) >= 7
       and (s.last_mail_scan_on is null or s.last_mail_scan_on < (now() at time zone s.timezone)::date)
    returning s.user_id;
end;
$$;

create or replace function public.dispatch_mail_scans()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url    text;
  v_secret text;
begin
  if not exists (
    select 1 from public.settings s
     where s.mail_enabled
       and extract(hour from (now() at time zone s.timezone)) >= 7
       and (s.last_mail_scan_on is null or s.last_mail_scan_on < (now() at time zone s.timezone)::date)
  ) then
    return;
  end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'project_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'cron_secret';
  if v_url is null or v_secret is null then
    raise warning 'Analyse des mails : secret Vault "project_url" ou "cron_secret" manquant';
    return;
  end if;
  perform net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/mail-scan',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
end;
$$;

revoke execute on function public.claim_mail_scans() from public, anon, authenticated;
revoke execute on function public.dispatch_mail_scans() from public, anon, authenticated;
grant execute on function public.claim_mail_scans() to service_role;

-- Toutes les 15 min entre 5 h et 9 h UTC : 7 h heure de Paris été comme hiver.
select cron.unschedule(jobid) from cron.job where jobname = 'mail-scan';
select cron.schedule('mail-scan', '*/15 5-9 * * *', 'select public.dispatch_mail_scans()');
