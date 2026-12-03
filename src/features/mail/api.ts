/**
 * Mails -> tâches : suggestions préparées par l'Edge Function "mail-scan"
 * (Gmail + IA). L'utilisateur crée la tâche ou écarte la suggestion.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { qk } from '@/lib/queryClient'
import { supabase, unwrap } from '@/lib/supabase'
import type { MailSuggestion } from '@/types/domain'

export interface ScanReport {
  read: number
  analysed: number
  suggested: number
}

/** Lien qui ouvre le mail dans Gmail (recherche par Message-ID). */
export const gmailLink = (messageId: string) =>
  `https://mail.google.com/mail/u/0/#search/rfc822msgid:${encodeURIComponent(messageId.replace(/^<|>$/g, ''))}`

export const useMailSuggestions = () =>
  useQuery({
    queryKey: qk.mailSuggestions,
    queryFn: async () =>
      unwrap<MailSuggestion[]>(
        await supabase
          .from('mail_suggestions')
          .select('*')
          .eq('status', 'pending')
          .order('received_at', { ascending: false })
          .limit(100),
      ),
  })

export function useScanMails() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke<{ ok: boolean; report?: ScanReport; error?: string }>('mail-scan', { body: {} })
      if (error) throw new Error(error.message)
      if (!data?.ok || !data.report) throw new Error(data?.error ?? 'Analyse impossible')
      return data.report
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.mailSuggestions })
      void qc.invalidateQueries({ queryKey: qk.settings })
    },
  })
}

/** Crée la tâche (lien vers le mail, étiquette « Mail ») puis marque la suggestion. */
export function useAcceptSuggestion() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (s: MailSuggestion) => {
      const from = s.from_name ? `${s.from_name} <${s.from_addr}>` : s.from_addr
      const task = unwrap<{ id: string }>(
        await supabase
          .from('tasks')
          .insert({
            title: s.title,
            description: [s.summary, `Mail de ${from} : « ${s.subject} »`].filter(Boolean).join('\n\n'),
            priority: s.priority,
            due_at: s.due_at,
            due_has_time: false,
            status: 'todo',
          })
          .select('id')
          .single(),
      )
      await supabase.from('links').insert({ task_id: task.id, url: gmailLink(s.message_id), label: `Mail : ${s.subject}`.slice(0, 200) })
      let tag = unwrap<{ id: string } | null>(await supabase.from('tags').select('id').eq('name', 'Mail').maybeSingle())
      if (!tag) tag = unwrap<{ id: string }>(await supabase.from('tags').insert({ name: 'Mail', color: '#ef4444' }).select('id').single())
      await supabase.from('task_tags').insert({ task_id: task.id, tag_id: tag.id })
      unwrap(await supabase.from('mail_suggestions').update({ status: 'accepted', task_id: task.id }).eq('id', s.id))
      return task.id
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.mailSuggestions })
      void qc.invalidateQueries({ queryKey: qk.tasks })
      void qc.invalidateQueries({ queryKey: qk.tags })
    },
  })
}

export function useDismissSuggestion() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => unwrap(await supabase.from('mail_suggestions').update({ status: 'dismissed' }).eq('id', id)),
    onMutate: (id) =>
      qc.setQueryData<MailSuggestion[]>(qk.mailSuggestions, (list) => list?.filter((s) => s.id !== id)),
    onSettled: () => void qc.invalidateQueries({ queryKey: qk.mailSuggestions }),
  })
}
