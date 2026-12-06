import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { addDays } from 'date-fns'
import { Check, ExternalLink, Lightbulb, Loader2, MapPin, Phone, Plus, Sparkles, UserPlus, Wrench } from 'lucide-react'
import { AddressField } from '@/components/ui/AddressField'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/features/auth/AuthProvider'
import { useContacts } from '@/features/contacts/api'
import { addFoundContact } from '@/features/places/addContact'
import { geocodeAll } from '@/features/places/geocodeCache'
import { findPros, type Pro } from '@/features/places/nearbyPros'
import { alreadyKnown } from '@/features/places/placeLookup'
import { useSettings, useUpdateSettings } from '@/features/settings/api'
import { useSubtaskMutations } from '@/features/subtasks/api'
import { useTask } from '@/features/tasks/api'
import { allDayDue, inTz, nowParis } from '@/lib/dates'
import { qk } from '@/lib/queryClient'
import { useInvokeAi, type StepSuggestion, type TaskHelp } from './api'

const card = 'space-y-2 rounded-lg bg-surface-2/60 p-3'
const h3 = 'flex items-center gap-2 font-semibold'

/**
 * Aide de l'IA sur une tâche : idées, solutions, matériel, prochaines étapes,
 * puis professionnels proches du domicile (OpenStreetMap, coordonnées réelles).
 */
export function TaskHelpPanel({ taskId }: { taskId: string }) {
  const invoke = useInvokeAi()
  const toast = useToast()
  const qc = useQueryClient()
  const { session } = useAuth()
  const { data: settings } = useSettings(session?.user.id)
  const updateSettings = useUpdateSettings()
  const { data: task } = useTask(taskId)
  const { data: book } = useContacts()
  const { addMany } = useSubtaskMutations(taskId)

  const [question, setQuestion] = useState('')
  const [help, setHelp] = useState<TaskHelp | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<Set<string>>(new Set())
  const [pros, setPros] = useState<Record<string, Pro[]> | null>(null)
  const [prosBusy, setProsBusy] = useState(false)
  const [prosError, setProsError] = useState<string | null>(null)
  const [linked, setLinked] = useState<Set<string>>(new Set())

  const home = settings?.home_address ?? ''
  const origin = home || task?.address || ''

  const searchPros = async (h: TaskHelp, from = origin) => {
    setPros(null)
    setProsError(null)
    if (!h.helpers.length || !from) return
    setProsBusy(true)
    try {
      const center = (await geocodeAll([from]))[from.trim()]
      if (!center) throw new Error(`Adresse « ${from} » introuvable sur la carte.`)
      setPros(await findPros(h.helpers.map((x) => x.tag), center, Object.fromEntries(h.helpers.map((x) => [x.tag, x.label]))))
    } catch (e) {
      setProsError(e instanceof Error ? e.message : String(e))
    } finally {
      setProsBusy(false)
    }
  }

  const generate = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await invoke<TaskHelp>({ action: 'task_help', task_id: taskId, instructions: question })
      setHelp(res)
      setAdded(new Set())
      void searchPros(res)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const addSteps = async (list: StepSuggestion[]) => {
    const todo = list.filter((s) => !added.has(s.title))
    if (!todo.length) return
    await addMany.mutateAsync(
      todo.map((s) => ({ title: s.title, due_at: s.due_in_days == null ? null : allDayDue(addDays(nowParis(), s.due_in_days, { in: inTz })).due_at })),
    )
    setAdded(new Set([...added, ...todo.map((s) => s.title)]))
    toast(todo.length > 1 ? `${todo.length} sous-tâches ajoutées` : 'Sous-tâche ajoutée')
  }

  const addPro = async (p: Pro) => {
    try {
      await addFoundContact(taskId, p, `Trouvé par l'assistant IA pour « ${task?.title ?? 'une tâche'} »`)
      setLinked(new Set([...linked, p.name]))
      toast(`Contact ajouté : ${p.name}`)
      void qc.invalidateQueries({ queryKey: qk.contacts })
      void qc.invalidateQueries({ queryKey: qk.taskContacts(taskId) })
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-accent p-3">
      <p className="text-muted">
        L’IA lit la tâche (description, sous-tâches, lieux) et propose idées, solutions, matériel et prochaines étapes, puis des
        professionnels proches de chez vous.
      </p>
      <textarea
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        rows={2}
        placeholder="Précisez si besoin (facultatif) : budget, contrainte, ce qui bloque…"
        className="w-full rounded-lg border border-line bg-surface-2 px-3 py-2"
      />
      <button
        type="button"
        onClick={() => void generate()}
        disabled={busy}
        className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-accent font-semibold text-accent-fg disabled:opacity-50"
      >
        {busy ? <Loader2 className="size-5 animate-spin" /> : <Sparkles className="size-5" />}
        {busy ? 'Réflexion…' : help ? 'Relancer' : 'Demander de l’aide'}
      </button>
      {error && <p className="text-danger">{error}</p>}

      {help && (
        <div className="space-y-3">
          {help.summary && <p className="italic">{help.summary}</p>}

          {help.ideas.length > 0 && (
            <section className={card}>
              <h3 className={h3}><Lightbulb className="size-5 text-accent" /> Idées</h3>
              <ul className="list-disc space-y-1 pl-5">{help.ideas.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </section>
          )}

          {help.solutions.length > 0 && (
            <section className={card}>
              <h3 className={h3}><Sparkles className="size-5 text-accent" /> Solutions</h3>
              <ul className="space-y-2">
                {help.solutions.map((s, i) => (
                  <li key={i}>
                    <span className="font-medium">{s.title}</span>
                    <span className="block text-muted">{s.detail}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {help.materials.length > 0 && (
            <section className={card}>
              <h3 className={h3}><Wrench className="size-5 text-accent" /> Matériel</h3>
              <ul className="space-y-1">
                {help.materials.map((m, i) => (
                  <li key={i}>
                    <span className="font-medium">{m.name}</span>
                    {m.detail && <span className="text-muted"> — {m.detail}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {help.steps.length > 0 && (
            <section className={card}>
              <h3 className={h3}><Check className="size-5 text-accent" /> Prochaines étapes</h3>
              <ul className="space-y-1">
                {help.steps.map((s) => (
                  <li key={s.title} className="flex items-center gap-1">
                    <span className="min-w-0 flex-1 break-words">
                      {s.title}
                      {s.due_in_days != null && (
                        <span className="text-muted"> · {s.due_in_days === 0 ? 'aujourd’hui' : `dans ${s.due_in_days} j`}</span>
                      )}
                    </span>
                    {added.has(s.title) ? (
                      <span className="tap shrink-0 text-success" aria-label="Ajoutée"><Check className="size-5" /></span>
                    ) : (
                      <button type="button" className="tap shrink-0 text-accent" onClick={() => void addSteps([s])} aria-label={`Ajouter « ${s.title} » aux sous-tâches`}>
                        <Plus className="size-6" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {help.steps.some((s) => !added.has(s.title)) && (
                <button
                  type="button"
                  onClick={() => void addSteps(help.steps)}
                  disabled={addMany.isPending}
                  className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-accent text-accent"
                >
                  <Plus className="size-5" /> Tout ajouter aux sous-tâches
                </button>
              )}
            </section>
          )}

          {help.helpers.length > 0 && (
            <section className={card}>
              <h3 className={h3}><UserPlus className="size-5 text-accent" /> Qui peut aider près de chez vous</h3>
              {!home && (
                <div className="space-y-1">
                  <p className="text-sm text-muted">
                    {task?.address ? `Recherche autour du lieu de la tâche. ` : ''}Indiquez votre domicile pour chercher autour de chez vous :
                  </p>
                  <AddressField
                    value=""
                    onSave={(v) => {
                      if (!v) return
                      updateSettings.mutate({ home_address: v })
                      void searchPros(help, v)
                    }}
                  />
                </div>
              )}
              {prosBusy && (
                <p className="flex items-center gap-2 text-muted"><Loader2 className="size-4 animate-spin" /> Recherche des professionnels…</p>
              )}
              {prosError && <p className="text-danger">{prosError}</p>}
              {help.helpers.map((h) => (
                <div key={h.tag} className="space-y-1 border-t border-line pt-2 first-of-type:border-0">
                  <p>
                    <span className="font-medium">{h.label}</span>
                    <span className="block text-sm text-muted">{h.why}</span>
                  </p>
                  {pros && !pros[h.tag]?.length && <p className="text-sm text-muted">Aucun trouvé à moins de 25 km.</p>}
                  {pros?.[h.tag]?.map((p) => {
                    const known = linked.has(p.name) || (book ? alreadyKnown(p, book) : false)
                    return (
                      <div key={p.name + p.km} className="flex items-start gap-2 rounded-lg bg-surface p-2">
                        <div className="min-w-0 flex-1">
                          <p className="font-medium break-words">{p.name}</p>
                          <p className="flex flex-wrap gap-x-3 text-sm text-muted">
                            <span className="inline-flex items-center gap-1"><MapPin className="size-3.5" /> {p.km < 1 ? '< 1' : Math.round(p.km)} km</span>
                            {p.city && <span>{p.city}</span>}
                            {p.phone ? (
                              <a href={`tel:${p.phone.replace(/\s/g, '')}`} className="inline-flex items-center gap-1 text-accent">
                                <Phone className="size-3.5" /> {p.phone}
                              </a>
                            ) : (
                              <a
                                href={`https://www.google.com/search?q=${encodeURIComponent(`${p.name} ${p.city} téléphone`)}`}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-accent"
                              >
                                <Phone className="size-3.5" /> Chercher le n°
                              </a>
                            )}
                            {p.website && (
                              <a href={/^https?:/i.test(p.website) ? p.website : `https://${p.website}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent">
                                <ExternalLink className="size-3.5" /> Site
                              </a>
                            )}
                          </p>
                        </div>
                        {known ? (
                          <span className="shrink-0 px-2 py-1 text-sm text-muted">Dans le carnet</span>
                        ) : (
                          <button type="button" onClick={() => void addPro(p)} className="tap shrink-0 text-accent" aria-label={`Ajouter ${p.name} aux contacts de la tâche`}>
                            <UserPlus className="size-5" />
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              ))}
              {origin && <p className="text-xs text-muted">Autour de : {origin} · Annuaire des entreprises et OpenStreetMap</p>}
            </section>
          )}
        </div>
      )}
    </div>
  )
}
