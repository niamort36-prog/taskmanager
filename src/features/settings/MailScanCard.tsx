import { Link } from 'react-router'
import { ChevronRight, Mail } from 'lucide-react'
import { formatDateTime } from '@/lib/dates'
import type { Settings } from '@/types/domain'
import { useUpdateSettings } from './api'

/** Mails -> tâches : analyse du matin et accès aux suggestions. */
export function MailScanCard({ settings }: { settings: Settings | undefined }) {
  const update = useUpdateSettings()
  if (!settings) return null
  return (
    <div className="space-y-2 rounded-xl border border-line bg-surface p-3">
      <div className="flex items-center gap-2 font-semibold">
        <Mail className="size-5 text-accent" /> Mails Gmail → tâches
      </div>
      <p className="text-muted">
        L’IA lit les mails de l’onglet Principal de votre boîte Gmail et repère ceux qui vous demandent une action. Vous choisissez ensuite
        lesquels deviennent des tâches. Rien n’est marqué comme lu ni modifié dans Gmail.
      </p>
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          role="switch"
          className="size-5 accent-[var(--accent)]"
          checked={settings.mail_enabled}
          onChange={(e) => update.mutate({ mail_enabled: e.target.checked })}
        />
        <span className="flex-1">
          Analyse automatique chaque matin
          <span className="block text-muted">Vers 7 h, mails reçus depuis la dernière analyse.</span>
        </span>
      </label>
      {settings.last_mail_scan_at && <p className="text-sm text-muted">Dernière analyse : {formatDateTime(settings.last_mail_scan_at)}</p>}
      <Link to="/mails" className="flex min-h-11 items-center gap-2 rounded-lg bg-accent px-3 font-semibold text-accent-fg">
        <span className="flex-1">Voir les mails à traiter</span>
        <ChevronRight className="size-5" />
      </Link>
    </div>
  )
}
