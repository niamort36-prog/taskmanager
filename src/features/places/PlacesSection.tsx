import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Loader2, Plus, Sparkles, X } from 'lucide-react'
import { AddressField } from '@/components/ui/AddressField'
import { useToast } from '@/components/ui/Toast'
import { useInvokeAi } from '@/features/ai/api'
import { useAuth } from '@/features/auth/AuthProvider'
import { useSettings } from '@/features/settings/api'
import { qk } from '@/lib/queryClient'
import { supabase, unwrap } from '@/lib/supabase'
import type { Contact, TaskPlace } from '@/types/domain'
import { addFoundContact } from './addContact'
import { alreadyKnown, lookupPlace } from './placeLookup'
import { homeInfo, isPrecise, refinePlace, type PlaceMatch } from './refinePlace'

/** Lieu principal ('main') ou identifiant d'un lieu supplémentaire. */
type Target = string

/**
 * Lieux d'une tâche : le lieu principal (tasks.address, repris par l'agenda et
 * les exports) puis les lieux supplémentaires. Chaque nouveau lieu déclenche la
 * recherche de son contact (établissement à l'adresse, mairie de la commune),
 * ajouté au carnet et à la tâche s'il n'y est pas déjà.
 * Lieu imprécis (« Duval 4x4 ») : l'IA le cherche dans les annuaires publics et
 * propose le lieu exact, que l'utilisateur accepte ou non.
 */
export function PlacesSection({ taskId, address, onSaveAddress }: { taskId: string; address: string; onSaveAddress: (v: string) => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [adding, setAdding] = useState(false)
  const [searching, setSearching] = useState(false)
  const [refining, setRefining] = useState<Target | null>(null)
  const [proposal, setProposal] = useState<{ target: Target; original: string; match: PlaceMatch } | null>(null)
  const invoke = useInvokeAi()
  const { session } = useAuth()
  const { data: settings } = useSettings(session?.user.id)

  const { data: places } = useQuery({
    queryKey: qk.places(taskId),
    queryFn: async () =>
      unwrap<TaskPlace[]>(await supabase.from('task_places').select('*').eq('task_id', taskId).order('position').order('created_at')),
  })
  // Préfixe ['places'] : rafraîchit aussi la carte.
  const refresh = () => qc.invalidateQueries({ queryKey: qk.allPlaces })

  const add = useMutation({
    mutationFn: async (addr: string) =>
      unwrap(await supabase.from('task_places').insert({ task_id: taskId, address: addr, position: Date.now() })),
    onSettled: refresh,
  })
  const update = useMutation({
    mutationFn: async ({ id, addr }: { id: string; addr: string }) =>
      unwrap(addr ? await supabase.from('task_places').update({ address: addr }).eq('id', id) : await supabase.from('task_places').delete().eq('id', id)),
    onSettled: refresh,
  })

  /** Contact du lieu : créé et lié à la tâche, sauf s'il existe déjà dans le carnet. */
  const findContact = async (addr: string) => {
    setSearching(true)
    try {
      const found = await lookupPlace(addr)
      if (!found.length) return
      const book = await qc.fetchQuery({
        queryKey: qk.contacts,
        queryFn: async () => unwrap<Contact[]>(await supabase.from('contacts').select('*').order('name')),
      })
      for (const f of found.filter((c) => !alreadyKnown(c, book))) {
        await addFoundContact(taskId, f, `Trouvé pour le lieu « ${addr} »`)
        toast(`Contact ajouté : ${f.name}`)
      }
      void qc.invalidateQueries({ queryKey: qk.contacts })
      void qc.invalidateQueries({ queryKey: qk.taskContacts(taskId) })
    } catch {
      // Recherche facultative : sans réseau ou service indisponible, on n'insiste pas.
    } finally {
      setSearching(false)
    }
  }

  /** L'IA cherche le lieu exact ; auto = juste après la saisie (sinon : bouton). */
  const refine = async (target: Target, v: string, auto: boolean) => {
    setProposal(null)
    if (auto && (await isPrecise(v))) return void findContact(v)
    setRefining(target)
    try {
      const m = await refinePlace(v, taskId, invoke, await homeInfo(settings?.home_address ?? ''))
      if (m) setProposal({ target, original: v, match: m })
      else if (auto) void findContact(v)
      else toast('Aucun lieu plus précis trouvé dans les annuaires.')
    } catch (e) {
      if (auto) void findContact(v)
      else toast(e instanceof Error ? e.message : String(e))
    } finally {
      setRefining(null)
    }
  }

  const write = (target: Target, v: string) => (target === 'main' ? onSaveAddress(v) : update.mutate({ id: target, addr: v }))

  const accept = async () => {
    if (!proposal) return
    const { target, match } = proposal
    setProposal(null)
    write(target, `${match.name}, ${match.address}`.slice(0, 500))
    try {
      const book = await qc.fetchQuery({
        queryKey: qk.contacts,
        queryFn: async () => unwrap<Contact[]>(await supabase.from('contacts').select('*').order('name')),
      })
      const f = { name: match.name, role: match.role, phone: '', email: '', website: '', address: match.address }
      if (!alreadyKnown(f, book)) {
        await addFoundContact(taskId, f, `Lieu précisé par l'IA (« ${proposal.original} »)`)
        toast(`Contact ajouté : ${match.name}`)
      }
    } catch {
      // Contact facultatif.
    }
    void findContact(match.address)
  }

  const saveMain = (v: string) => {
    onSaveAddress(v)
    if (v) void refine('main', v, true)
  }

  const proposalCard = (target: Target) =>
    proposal?.target === target && (
      <div className="space-y-2 rounded-lg border border-accent bg-accent/10 p-3">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-accent">
          <Sparkles className="size-4" /> Lieu précisé par l’IA
        </p>
        <p>
          <span className="font-semibold">{proposal.match.name}</span>
          {proposal.match.role && <span className="text-muted"> · {proposal.match.role}</span>}
          <span className="block">{proposal.match.address}</span>
          {proposal.match.km != null && <span className="block text-sm text-muted">à {Math.round(proposal.match.km)} km de chez vous</span>}
        </p>
        {proposal.match.reason && <p className="text-sm text-muted">{proposal.match.reason}</p>}
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => void accept()} className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-accent font-semibold text-accent-fg">
            <Check className="size-5" /> Utiliser
          </button>
          <button
            type="button"
            onClick={() => {
              const o = proposal.original
              setProposal(null)
              void findContact(o)
            }}
            className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-line"
          >
            <X className="size-5" /> Garder « {proposal.original.length > 18 ? `${proposal.original.slice(0, 18)}…` : proposal.original} »
          </button>
        </div>
      </div>
    )

  return (
    <div className="space-y-3">
      <AddressField value={address} onSave={saveMain} onRefine={() => void refine('main', address, false)} refining={refining === 'main'} />
      {proposalCard('main')}
      {places?.map((p) => (
        <div key={p.id} className="space-y-3">
          <AddressField
            value={p.address}
            onSave={(v) => {
              update.mutate({ id: p.id, addr: v })
              if (v) void refine(p.id, v, true)
            }}
            onRefine={() => void refine(p.id, p.address, false)}
            refining={refining === p.id}
          />
          {proposalCard(p.id)}
        </div>
      ))}
      {adding && (
        <AddressField
          value=""
          autoFocus
          onSave={(v) => {
            setAdding(false)
            if (!v) return
            // Premier lieu : il devient le lieu principal.
            if (!address) saveMain(v)
            else
              add.mutate(v, {
                onSuccess: async () => {
                  // Identifiant du lieu créé, pour placer la proposition sous lui.
                  const rows = unwrap<TaskPlace[]>(await supabase.from('task_places').select('*').eq('task_id', taskId).eq('address', v))
                  void refine(rows.at(-1)?.id ?? 'main', v, true)
                },
              })
          }}
        />
      )}
      <div className="flex items-center gap-3">
        {address && !adding && (
          <button type="button" onClick={() => setAdding(true)} className="inline-flex min-h-11 items-center gap-1.5 font-medium text-accent">
            <Plus className="size-5" /> Ajouter un lieu
          </button>
        )}
        {refining && (
          <span className="inline-flex items-center gap-1.5 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" /> L’IA cherche le lieu exact…
          </span>
        )}
        {searching && !refining && (
          <span className="inline-flex items-center gap-1.5 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" /> Recherche du contact du lieu…
          </span>
        )}
      </div>
    </div>
  )
}
