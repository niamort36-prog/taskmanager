-- Aide de l'IA sur une tâche (idées, solutions, matériel, pros à contacter)
-- et domicile de l'utilisateur, centre de la recherche des pros proches.
alter table public.ai_usage drop constraint if exists ai_usage_feature_check;
alter table public.ai_usage add constraint ai_usage_feature_check
  check (feature in ('draft_email', 'reply_email', 'next_steps', 'breakdown', 'plan', 'parse_task', 'prepa', 'mail', 'tidy_contacts', 'task_help'));

alter table public.settings
  add column if not exists home_address text not null default '' check (length(home_address) <= 500);
