// Mails -> suggestions de tâches.
//  - pg_cron, chaque matin vers 7 h (en-tête x-cron-secret) : utilisateurs activés ;
//  - bouton "Analyser mes mails" (JWT utilisateur) : soi-même.
// Déployée avec verify_jwt = false ; l'authentification est vérifiée ici.
import { admin, json } from '../_shared/admin.ts'
import { getAiProvider } from '../_shared/ai/provider.ts'
import { fetchMails, mailPrompt, sanitizeMailTasks } from '../_shared/mail.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

// Fenêtre analysée : depuis la dernière analyse (au plus 3 jours en arrière).
const MAX_DAYS = 3

interface Report {
  read: number
  analysed: number
  suggested: number
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const reply = (b: unknown, s = 200) => json(b, s, cors)

  const secret = req.headers.get('x-cron-secret')
  if (secret) {
    const { data: ok } = await admin.rpc('verify_cron_secret', { p_secret: secret })
    if (!ok) return reply({ error: 'Non autorisé' }, 401)
    const { data, error } = await admin.rpc('claim_mail_scans')
    if (error) return reply({ error: error.message }, 500)
    const users = (data ?? []) as { user_id: string }[]
    const results = []
    for (const u of users) results.push(await scanUser(u.user_id).catch((e) => ({ error: (e as Error).message })))
    return reply({ processed: users.length, results })
  }

  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? ''
  const { data: auth } = await admin.auth.getUser(token)
  if (!auth?.user) return reply({ error: 'Non authentifié' }, 401)
  try {
    return reply({ ok: true, report: await scanUser(auth.user.id) })
  } catch (e) {
    return reply({ ok: false, error: (e as Error).message })
  }
})

async function scanUser(userId: string): Promise<Report> {
  const { data: s } = await admin.from('settings').select('last_mail_scan_at').eq('user_id', userId).maybeSingle()
  const floor = Date.now() - MAX_DAYS * 86_400_000
  const last = s?.last_mail_scan_at ? Date.parse(s.last_mail_scan_at) - 3600_000 : floor // 1 h de recouvrement
  const startedAt = new Date().toISOString()
  const mails = await fetchMails(new Date(Math.max(last, floor)))

  // Mails déjà analysés : écartés.
  const ids = mails.map((m) => m.messageId)
  const { data: seen } = ids.length
    ? await admin.from('mail_seen').select('message_id').eq('user_id', userId).in('message_id', ids)
    : { data: [] }
  const seenSet = new Set((seen ?? []).map((r) => r.message_id))
  const fresh = mails.filter((m) => !seenSet.has(m.messageId))
  const report: Report = { read: mails.length, analysed: fresh.length, suggested: 0 }

  if (fresh.length) {
    const { data: quota } = await admin.rpc('ai_quota', { p_user: userId })
    const q = (quota as { used: number; daily_limit: number }[] | null)?.[0]
    if (q && q.used >= q.daily_limit) throw new Error('Quota IA du jour atteint, réessayez demain.')

    const refs = fresh.map((mail, i) => ({ ref: `M${i + 1}`, mail }))
    const byRef = new Map(refs.map((r) => [r.ref, r.mail]))
    const provider = await getAiProvider()
    let result
    try {
      result = await provider.generateJson(mailPrompt(refs))
      await admin.from('ai_usage').insert({
        user_id: userId, feature: 'mail', provider: provider.name, model: result.model,
        tokens_in: result.tokensIn ?? null, tokens_out: result.tokensOut ?? null, ok: true,
      })
    } catch (e) {
      await admin.from('ai_usage').insert({
        user_id: userId, feature: 'mail', provider: provider.name, model: Deno.env.get('GEMINI_MODEL') ?? 'gemini',
        ok: false, error: (e as Error).message.slice(0, 500),
      })
      throw e
    }

    // Doublons (alertes répétées, relances identiques) : même expéditeur et même
    // objet qu'une suggestion en attente ou déjà retenue dans ce lot.
    const key = (addr: string, subject: string) =>
      `${addr.toLowerCase()}|${subject.toLowerCase().replace(/^((re|tr|fwd?)\s*:\s*)+/i, '').replace(/\s+/g, ' ').trim()}`
    const { data: pending } = await admin.from('mail_suggestions').select('from_addr, subject').eq('user_id', userId).eq('status', 'pending')
    const taken = new Set((pending ?? []).map((p) => key(p.from_addr, p.subject)))
    const tasks = sanitizeMailTasks(result.data, new Set(byRef.keys())).filter((t) => {
      const m = byRef.get(t.ref)!
      const k = key(m.fromAddr, m.subject)
      if (taken.has(k)) return false
      taken.add(k)
      return true
    })
    if (tasks.length) {
      const rows = tasks.map((t) => {
        const m = byRef.get(t.ref)!
        return {
          user_id: userId, message_id: m.messageId, from_name: m.fromName.slice(0, 200), from_addr: m.fromAddr.slice(0, 200),
          subject: m.subject.slice(0, 300), received_at: m.date, title: t.title, summary: t.summary, due_at: t.due_at, priority: t.priority,
        }
      })
      const { error } = await admin.from('mail_suggestions').upsert(rows, { onConflict: 'user_id,message_id', ignoreDuplicates: true })
      if (error) throw new Error(error.message)
      report.suggested = rows.length
    }
    const { error } = await admin
      .from('mail_seen')
      .upsert(fresh.map((m) => ({ user_id: userId, message_id: m.messageId })), { onConflict: 'user_id,message_id', ignoreDuplicates: true })
    if (error) throw new Error(error.message)
  }

  await admin.from('settings').update({ last_mail_scan_at: startedAt }).eq('user_id', userId)
  return report
}
