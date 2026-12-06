import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, Plus } from 'lucide-react'
import { AddressField } from '@/components/ui/AddressField'
import { useToast } from '@/components/ui/Toast'
import { qk } from '@/lib/queryClient'
import { supabase, unwrap } from '@/lib/supabase'
import type { Contact, TaskPlace } from '@/types/domain'
import { alreadyKnown, lookupPlace } from './placeLookup'

/**
 * Lieux d'une tâche : le lieu principal (tasks.address, repris par l'agenda et
 * les exports) puis les lieux supplémentaires. Chaque nouveau lieu déclenche la
 * recherche de son contact (établissement à l'adresse, mairie de la commune),
 * ajouté au carnet et à la tâche s'il n'y est pas déjà.
 */
export function PlacesSection({ taskId, address, onSaveAddress }: { taskId: string; address: string; onSaveAddress: (v: string) => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [adding, setAdding] = useState(false)
  const [searching, setSearching] = useState(false)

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
        const contact = unwrap<{ id: string }>(
          await supabase
            .from('contacts')
            .insert({
              name: f.name, role: f.role, company: '', phone: f.phone, email: f.email, address: f.address,
              notes: [f.website && `Site : ${f.website}`, `Trouvé pour le lieu « ${addr} »`].filter(Boolean).join('\n'),
            })
            .select('id')
            .single(),
        )
        await supabase.from('task_contacts').insert({ task_id: taskId, contact_id: contact.id, role_on_task: f.role || 'Lieu' })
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

  const saveMain = (v: string) => {
    onSaveAddress(v)
    if (v) void findContact(v)
  }

  return (
    <div className="space-y-3">
      <AddressField value={address} onSave={saveMain} />
      {places?.map((p) => (
        <AddressField
          key={p.id}
          value={p.address}
          onSave={(v) => {
            update.mutate({ id: p.id, addr: v })
            if (v) void findContact(v)
          }}
        />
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
            else add.mutate(v, { onSuccess: () => void findContact(v) })
          }}
        />
      )}
      <div className="flex items-center gap-3">
        {address && !adding && (
          <button type="button" onClick={() => setAdding(true)} className="inline-flex min-h-11 items-center gap-1.5 font-medium text-accent">
            <Plus className="size-5" /> Ajouter un lieu
          </button>
        )}
        {searching && (
          <span className="inline-flex items-center gap-1.5 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" /> Recherche du contact du lieu…
          </span>
        )}
      </div>
    </div>
  )
}
