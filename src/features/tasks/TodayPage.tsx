import { useMemo } from 'react'
import { Link } from 'react-router'
import { ChevronRight, Mail, Sparkles } from 'lucide-react'
import { useMailSuggestions } from '@/features/mail/api'
import { InstallBanner } from '@/components/ui/InstallBanner'
import { PageHeader } from '@/components/ui/PageHeader'
import { formatDayTitle, nowParis } from '@/lib/dates'
import { useTasks } from './api'
import { sortTasks } from './filters'
import { effectiveBucket } from './subtaskDues'
import { ErrorBox, LoadingList, TaskSection } from './TaskList'

/** Vue "Aujourd'hui" : en retard, aujourd'hui, 7 prochains jours. */
export function TodayPage() {
  const { data, isLoading, error } = useTasks()
  const mails = useMailSuggestions()

  const groups = useMemo(() => {
    const now = nowParis()
    const open = sortTasks((data ?? []).filter((t) => t.status !== 'done'))
    // Une tâche remonte aussi selon ses sous-tâches datées (la plus urgente l'emporte).
    const bucket = new Map(open.map((t) => [t.id, effectiveBucket(t, now)]))
    return {
      overdue: open.filter((t) => bucket.get(t.id) === 'overdue'),
      today: open.filter((t) => bucket.get(t.id) === 'today'),
      week: open.filter((t) => bucket.get(t.id) === 'week'),
    }
  }, [data])

  const empty = !groups.overdue.length && !groups.today.length && !groups.week.length

  return (
    <>
      <PageHeader
        title={formatDayTitle(nowParis())}
        actions={
          <Link
            to="/plan"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-accent px-3 font-medium text-accent"
          >
            <Sparkles className="size-5" /> Plan IA
          </Link>
        }
      />
      <div className="space-y-6 p-4">
        <InstallBanner />
        {mails.data && mails.data.length > 0 && (
          <Link to="/mails" className="flex min-h-12 items-center gap-3 rounded-xl border border-accent/50 bg-accent/10 px-3 text-accent">
            <Mail className="size-5 shrink-0" />
            <span className="flex-1 font-medium">
              {mails.data.length} mail{mails.data.length > 1 ? 's' : ''} à transformer en tâche
            </span>
            <ChevronRight className="size-5 shrink-0" />
          </Link>
        )}
        {isLoading && <LoadingList />}
        {error && <ErrorBox error={error} />}
        <TaskSection title="En retard" tasks={groups.overdue} tone="danger" />
        <TaskSection title="Aujourd'hui" tasks={groups.today} tone="warning" />
        <TaskSection title="7 prochains jours" tasks={groups.week} />
        {!isLoading && !error && empty && (
          <p className="py-12 text-center text-muted">
            Rien d'urgent cette semaine.
            <br />
            Touchez « + » pour ajouter une tâche.
          </p>
        )}
      </div>
    </>
  )
}
