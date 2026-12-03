import { Check, ExternalLink, Loader2, Mail, RefreshCw, X } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { useToast } from '@/components/ui/Toast'
import { DueBadge } from '@/features/tasks/DueBadge'
import { PRIORITY_DOT, PRIORITY_LABEL } from '@/features/tasks/meta'
import { useTaskUi } from '@/features/tasks/TaskUiContext'
import { formatDateTime } from '@/lib/dates'
import type { MailSuggestion } from '@/types/domain'
import { gmailLink, useAcceptSuggestion, useDismissSuggestion, useMailSuggestions, useScanMails } from './api'

/** Mails qui demandent une action, repérés par l'IA : créer la tâche ou écarter. */
export function MailPage() {
  const { data, isLoading, error } = useMailSuggestions()
  const scan = useScanMails()
  const toast = useToast()

  const run = () =>
    scan.mutate(undefined, {
      onSuccess: (r) =>
        toast(
          r.analysed
            ? `${r.analysed} nouveau${r.analysed > 1 ? 'x' : ''} mail${r.analysed > 1 ? 's' : ''} analysé${r.analysed > 1 ? 's' : ''}, ${r.suggested} à traiter.`
            : 'Aucun nouveau mail depuis la dernière analyse.',
        ),
      onError: (e) => toast(e.message),
    })

  return (
    <>
      <PageHeader
        title="Mails à traiter"
        actions={
          <button
            onClick={run}
            disabled={scan.isPending}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-accent px-3 font-medium text-accent disabled:opacity-60"
          >
            {scan.isPending ? <Loader2 className="size-5 animate-spin" /> : <RefreshCw className="size-5" />}
            {scan.isPending ? 'Analyse…' : 'Analyser'}
          </button>
        }
      />
      <div className="mx-auto max-w-xl space-y-3 p-4">
        {isLoading && <p className="text-muted">Chargement…</p>}
        {error && <p className="text-danger">{(error as Error).message}</p>}
        {data && !data.length && (
          <p className="py-12 text-center text-muted">
            Aucun mail en attente.
            <br />
            L’IA lit votre boîte Gmail chaque matin (si activé dans les réglages) ou quand vous touchez « Analyser ».
          </p>
        )}
        <ul className="space-y-3">
          {data?.map((s) => <SuggestionCard key={s.id} s={s} />)}
        </ul>
      </div>
    </>
  )
}

function SuggestionCard({ s }: { s: MailSuggestion }) {
  const accept = useAcceptSuggestion()
  const dismiss = useDismissSuggestion()
  const toast = useToast()
  const ui = useTaskUi()

  return (
    <li className="space-y-2 rounded-xl border border-line bg-surface p-3">
      <div className="flex items-start gap-2">
        <span className={`mt-2 size-2.5 shrink-0 rounded-full ${PRIORITY_DOT[s.priority]}`} title={PRIORITY_LABEL[s.priority]} />
        <h2 className="min-w-0 flex-1 font-semibold break-words">{s.title}</h2>
      </div>
      {s.summary && <p className="whitespace-pre-line text-sm">{s.summary}</p>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
        <DueBadge due_at={s.due_at} hasTime={false} />
        <span className="inline-flex min-w-0 items-center gap-1">
          <Mail className="size-4 shrink-0" />
          <span className="break-words">{s.from_name || s.from_addr}</span>
        </span>
        {s.received_at && <span>{formatDateTime(s.received_at)}</span>}
      </div>
      <a
        href={gmailLink(s.message_id)}
        target="_blank"
        rel="noreferrer"
        className="flex items-start gap-1 text-sm text-accent"
      >
        <ExternalLink className="mt-0.5 size-4 shrink-0" />
        <span className="break-words">« {s.subject} »</span>
      </a>
      <div className="grid grid-cols-2 gap-2 pt-1">
        <button
          onClick={() => dismiss.mutate(s.id)}
          className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-line"
        >
          <X className="size-5" /> Ignorer
        </button>
        <button
          disabled={accept.isPending}
          onClick={() =>
            accept.mutate(s, {
              onSuccess: (id) => {
                toast('Tâche créée')
                ui.openTask(id)
              },
              onError: (e) => toast(e.message),
            })
          }
          className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-accent font-semibold text-accent-fg disabled:opacity-60"
        >
          {accept.isPending ? <Loader2 className="size-5 animate-spin" /> : <Check className="size-5" />} Créer la tâche
        </button>
      </div>
    </li>
  )
}
