// Assistant IA : rédaction de mails, réponse à un mail, prochaines étapes,
// découpage d'une tâche. JWT utilisateur vérifié par Supabase ; contexte
// chargé côté serveur (jamais transmis tel quel par le navigateur) ;
// quota quotidien + limite de 10 appels par minute.
import { admin, json } from '../_shared/admin.ts'
import { AiError, getAiProvider, type AiRequest } from '../_shared/ai/provider.ts'
import { parseTaskPrompt, toParsedTask, type ContactRef } from '../_shared/ai/parseTask.ts'
import { loadPlanTasks, sanitizePlan } from '../_shared/ai/plan.ts'
import {
  breakdownPrompt,
  draftEmailPrompt,
  nextStepsPrompt,
  planPrompt,
  replyEmailPrompt,
  type ContactContext,
  type EmailKind,
  type Horizon,
  type TaskContext,
  type Tone,
} from '../_shared/ai/prompts.ts'
import { MAX_TIDY, type RawContact, sanitizeTidy, tidyContactsPrompt } from '../_shared/ai/contacts.ts'
import { sanitizeHelp, taskHelpPrompt } from '../_shared/ai/taskHelp.ts'
import { type PlaceCandidate, placePickPrompt, placePlanPrompt, sanitizePick, sanitizePlacePlan } from '../_shared/ai/place.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

type Action = 'draft_email' | 'reply_email' | 'next_steps' | 'breakdown' | 'plan' | 'parse_task' | 'tidy_contacts' | 'task_help' | 'resolve_place'
const ACTIONS: Action[] = ['draft_email', 'reply_email', 'next_steps', 'breakdown', 'plan', 'parse_task', 'tidy_contacts', 'task_help', 'resolve_place']
const PER_MINUTE = 10

interface Body {
  action: Action
  task_id?: string
  contact_id?: string | null
  kind?: EmailKind
  tone?: Tone
  instructions?: string
  received?: string
  horizon?: Horizon
  context?: string
  /** parse_task : la phrase à transformer en tâche. */
  text?: string
  /** tidy_contacts : contacts du téléphone (nom, organisation, poste, note). */
  contacts?: RawContact[]
  /** resolve_place : étape, et candidats trouvés par l'app dans les annuaires (étape "pick"). */
  step?: 'plan' | 'pick'
  candidates?: PlaceCandidate[]
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const reply = (body: unknown, status = 200) => json(body, status, cors)

  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? ''
  const { data: auth } = await admin.auth.getUser(token)
  const user = auth?.user
  if (!user) return reply({ error: 'Non authentifié' }, 401)

  const body = (await req.json().catch(() => null)) as Body | null
  if (!body || !ACTIONS.includes(body.action)) return reply({ error: 'Action inconnue' }, 400)

  // --- Quota ---
  const { data: quotaRows, error: qErr } = await admin.rpc('ai_quota', { p_user: user.id })
  if (qErr) return reply({ error: qErr.message }, 500)
  const quota = (quotaRows as { used: number; daily_limit: number; last_minute: number }[])[0] ?? { used: 0, daily_limit: 50, last_minute: 0 }
  if (quota.used >= quota.daily_limit)
    return reply({ error: `Limite quotidienne atteinte (${quota.daily_limit} demandes). Réessayez demain.`, quota }, 429)
  if (quota.last_minute >= PER_MINUTE) return reply({ error: 'Trop de demandes rapprochées, patientez une minute.', quota }, 429)

  try {
    // Création en une phrase : contacts envoyés par nom/rôle uniquement.
    if (body.action === 'parse_task') {
      const text = body.text?.trim() ?? ''
      if (text.length < 3) return reply({ error: 'Écrivez ou dictez une phrase.' }, 400)
      const { data: rows } = await admin.from('contacts').select('id, name, role').eq('user_id', user.id).order('name').limit(300)
      const contacts: ContactRef[] = (rows ?? []).map((c, i) => ({ ref: `C${i + 1}`, id: c.id, name: c.name, role: c.role }))
      const provider = await getAiProvider()
      const result = await provider.generateJson(parseTaskPrompt(text, contacts))
      await admin.from('ai_usage').insert({
        user_id: user.id, feature: 'parse_task', provider: provider.name, model: result.model,
        tokens_in: result.tokensIn ?? null, tokens_out: result.tokensOut ?? null, ok: true,
      })
      return reply({ data: toParsedTask(result.data, contacts, text), quota: { ...quota, used: quota.used + 1 } })
    }

    // Import du téléphone : nom propre, rôle et entreprise de chaque contact.
    if (body.action === 'tidy_contacts') {
      const list = (body.contacts ?? []).slice(0, MAX_TIDY).map((c, i) => ({ ...c, ref: `C${i + 1}` }))
      if (!list.length) return reply({ error: 'Aucun contact à ranger.' }, 400)
      const provider = await getAiProvider()
      const result = await provider.generateJson(tidyContactsPrompt(list))
      await admin.from('ai_usage').insert({
        user_id: user.id, feature: 'tidy_contacts', provider: provider.name, model: result.model,
        tokens_in: result.tokensIn ?? null, tokens_out: result.tokensOut ?? null, ok: true,
      })
      // Réponse indexée comme la liste envoyée (C1 = premier contact).
      const tidy = sanitizeTidy(result.data, new Set(list.map((c) => c.ref)))
      return reply({ data: list.map((c) => tidy[c.ref] ?? null), quota: { ...quota, used: quota.used + 1 } })
    }

    // Rapport global : toutes les tâches en cours.
    if (body.action === 'plan') {
      const { tasks, byRef } = await loadPlanTasks(user.id)
      if (!tasks.length) return reply({ error: 'Aucune tâche en cours à analyser.' }, 400)
      const horizon: Horizon = body.horizon === 'week' ? 'week' : 'today'
      const provider = await getAiProvider()
      const result = await provider.generateJson(planPrompt(tasks, horizon, body.context ?? ''))
      await admin.from('ai_usage').insert({
        user_id: user.id, feature: 'plan', provider: provider.name, model: result.model,
        tokens_in: result.tokensIn ?? null, tokens_out: result.tokensOut ?? null, ok: true,
      })
      return reply({
        data: { ...sanitizePlan(result.data, byRef), horizon, generated_at: new Date().toISOString(), task_count: tasks.length },
        quota: { ...quota, used: quota.used + 1 },
      })
    }

    const task = body.task_id ? await loadTask(body.task_id, user.id) : null

    // Lieu imprécis : préparer la recherche ("plan") puis choisir parmi les vrais résultats ("pick").
    if (body.action === 'resolve_place') {
      const text = body.text?.trim() ?? ''
      if (text.length < 2) return reply({ error: 'Lieu vide.' }, 400)
      const home = body.context?.trim().slice(0, 200) ?? ''
      const list = (body.candidates ?? []).slice(0, 15).map((c) => ({
        name: String(c.name ?? ''), address: String(c.address ?? ''), activity: String(c.activity ?? ''),
        km: typeof c.km === 'number' && Number.isFinite(c.km) ? c.km : null,
      }))
      const pick = body.step === 'pick'
      if (pick && !list.length) return reply({ error: 'Aucun candidat.' }, 400)
      const provider = await getAiProvider()
      const result = await provider.generateJson(pick ? placePickPrompt(text, task, home, list) : placePlanPrompt(text, task, home))
      await admin.from('ai_usage').insert({
        user_id: user.id, feature: 'resolve_place', provider: provider.name, model: result.model,
        tokens_in: result.tokensIn ?? null, tokens_out: result.tokensOut ?? null, ok: true,
      })
      return reply({
        data: pick ? sanitizePick(result.data, list.length) : sanitizePlacePlan(result.data),
        quota: { ...quota, used: quota.used + 1 },
      })
    }

    // Aide sur la tâche : idées, solutions, matériel, étapes, types de pros à contacter.
    // Lieux et contacts liés envoyés par nom/rôle uniquement (ni téléphone ni email).
    if (body.action === 'task_help') {
      if (!task) return reply({ error: 'Tâche introuvable' }, 404)
      const [{ data: places }, { data: links }] = await Promise.all([
        admin.from('task_places').select('address').eq('task_id', body.task_id!).eq('user_id', user.id),
        admin.from('task_contacts').select('contact:contacts(name, role)').eq('task_id', body.task_id!).eq('user_id', user.id),
      ])
      const provider = await getAiProvider()
      const result = await provider.generateJson(
        taskHelpPrompt(
          {
            task,
            places: [task.address, ...(places ?? []).map((p) => p.address)].filter(Boolean),
            contacts: (links ?? []).map((l) => l.contact as unknown as { name: string; role: string }).filter(Boolean),
          },
          body.instructions?.trim() ?? '',
        ),
      )
      await admin.from('ai_usage').insert({
        user_id: user.id, feature: 'task_help', provider: provider.name, model: result.model,
        tokens_in: result.tokensIn ?? null, tokens_out: result.tokensOut ?? null, ok: true,
      })
      return reply({ data: sanitizeHelp(result.data), quota: { ...quota, used: quota.used + 1 } })
    }
    if (body.action !== 'reply_email' && !task) return reply({ error: 'Tâche introuvable' }, 404)
    const contact = body.contact_id && body.task_id ? await loadContact(body.task_id, body.contact_id, user.id) : null
    const tone: Tone = ['formel', 'neutre', 'direct'].includes(body.tone ?? '') ? body.tone! : 'neutre'

    let request: AiRequest
    switch (body.action) {
      case 'draft_email':
        request = draftEmailPrompt(task!, contact, body.kind ?? 'libre', tone, body.instructions ?? '')
        break
      case 'reply_email':
        if (!body.received?.trim()) return reply({ error: 'Collez le mail reçu.' }, 400)
        request = replyEmailPrompt(task, contact, body.received, tone, body.instructions ?? '')
        break
      case 'next_steps':
        request = nextStepsPrompt(task!)
        break
      case 'breakdown':
      default:
        request = breakdownPrompt(task!)
        break
    }

    const provider = await getAiProvider()
    const result = await provider.generateJson(request)
    await admin.from('ai_usage').insert({
      user_id: user.id, feature: body.action, provider: provider.name, model: result.model,
      tokens_in: result.tokensIn ?? null, tokens_out: result.tokensOut ?? null, ok: true,
    })
    return reply({ data: sanitize(body.action, result.data), quota: { ...quota, used: quota.used + 1 } })
  } catch (e) {
    const status = e instanceof AiError ? e.status : 500
    const message = (e as Error).message
    await admin.from('ai_usage').insert({
      user_id: user.id, feature: body.action, provider: Deno.env.get('AI_PROVIDER') ?? 'gemini',
      model: Deno.env.get('GEMINI_MODEL') ?? 'gemini-2.5-flash', ok: false, error: message.slice(0, 500),
    })
    return reply({ error: message, quota }, status)
  }
})

async function loadTask(id: string, userId: string): Promise<TaskContext | null> {
  const { data } = await admin
    .from('tasks')
    .select('title, status, priority, due_at, due_has_time, description, notes_md, address, user_id, subtasks(title, done, position)')
    .eq('id', id)
    .maybeSingle()
  if (!data || data.user_id !== userId) return null
  const subtasks = [...(data.subtasks ?? [])].sort((a, b) => a.position - b.position)
  return { ...data, subtasks }
}

async function loadContact(taskId: string, contactId: string, userId: string): Promise<ContactContext | null> {
  const { data } = await admin
    .from('task_contacts')
    .select('role_on_task, user_id, contact:contacts(name, role, company)')
    .eq('task_id', taskId)
    .eq('contact_id', contactId)
    .maybeSingle()
  if (!data || data.user_id !== userId || !data.contact) return null
  const c = data.contact as unknown as { name: string; role: string; company: string }
  return { name: c.name, role: c.role, company: c.company, role_on_task: data.role_on_task }
}

/** Garde-fous sur la forme de la réponse du modèle. */
function sanitize(action: Action, data: unknown) {
  const d = (data ?? {}) as Record<string, unknown>
  if (action === 'draft_email' || action === 'reply_email') {
    return { subject: String(d.subject ?? '').slice(0, 200), body: String(d.body ?? '').slice(0, 8000) }
  }
  const steps = Array.isArray(d.steps) ? d.steps : []
  return {
    steps: steps
      .map((s: Record<string, unknown>) => ({
        title: String(s?.title ?? '').trim().slice(0, 200),
        due_in_days: Number.isInteger(s?.due_in_days) && (s.due_in_days as number) >= 0 ? (s.due_in_days as number) : null,
      }))
      .filter((s) => s.title)
      .slice(0, 10),
  }
}
