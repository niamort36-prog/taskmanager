import { supabase, unwrap } from '@/lib/supabase'
import type { FoundContact } from './placeLookup'

/** Ajoute au carnet un contact trouvé (sources publiques) et le lie à la tâche. */
export async function addFoundContact(taskId: string, f: FoundContact, origin: string) {
  const contact = unwrap<{ id: string }>(
    await supabase
      .from('contacts')
      .insert({
        name: f.name, role: f.role, company: '', phone: f.phone, email: f.email, address: f.address,
        notes: [f.website && `Site : ${f.website}`, origin].filter(Boolean).join('\n'),
      })
      .select('id')
      .single(),
  )
  unwrap(await supabase.from('task_contacts').insert({ task_id: taskId, contact_id: contact.id, role_on_task: f.role || 'Lieu' }))
  return contact.id
}
