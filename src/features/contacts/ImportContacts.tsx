import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Check, FileUp, Loader2, Smartphone, Sparkles } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import { useInvokeAi } from '@/features/ai/api'
import { qk } from '@/lib/queryClient'
import { supabase, unwrap } from '@/lib/supabase'
import type { Contact } from '@/types/domain'
import type { ContactInput } from './api'
import { findExisting, type PhoneContact, parseVcf, pickerSupported, pickFromPhone, toInput } from './phoneImport'

interface Row {
  src: PhoneContact
  input: ContactInput
  existing: Contact | undefined
  selected: boolean
  tidied: boolean
}

const AI_BATCH = 100

/** Import des contacts du téléphone, rangés par l'IA, sans doublons. */
export function ImportContacts({ book, onDone }: { book: Contact[]; onDone: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [busy, setBusy] = useState<'ai' | 'save' | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const toast = useToast()
  const invokeAi = useInvokeAi()
  const qc = useQueryClient()

  const load = (list: PhoneContact[]) => {
    if (!list.length) return toast('Aucun contact trouvé.')
    const seen = new Set<string>()
    const next = list.flatMap((src) => {
      const input = toInput(src)
      const k = `${input.name}|${input.phone}|${input.email}`.toLowerCase()
      if (seen.has(k)) return []
      seen.add(k)
      const existing = findExisting(input, book)
      return [{ src, input, existing, selected: !existing, tidied: false }]
    })
    setRows(next.sort((a, b) => a.input.name.localeCompare(b.input.name, 'fr', { sensitivity: 'base' })))
  }

  const pick = async () => {
    try {
      load(await pickFromPhone())
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    }
  }

  const readFile = async (f: File | undefined) => {
    if (!f) return
    load(parseVcf(await f.text()))
    if (fileRef.current) fileRef.current.value = ''
  }

  const tidy = async () => {
    if (!rows) return
    const todo = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.selected && !r.tidied)
    if (!todo.length) return
    setBusy('ai')
    try {
      const next = [...rows]
      for (let s = 0; s < todo.length; s += AI_BATCH) {
        const chunk = todo.slice(s, s + AI_BATCH)
        const res = await invokeAi<({ name: string; role: string; company: string } | null)[]>({
          action: 'tidy_contacts',
          contacts: chunk.map(({ r }) => ({ name: r.src.name || r.input.name, org: r.src.org, title: r.src.title, note: r.src.note })),
        })
        chunk.forEach(({ r, i }, k) => {
          const t = res[k]
          if (!t) return
          const input = { ...r.input, name: t.name, role: t.role || r.input.role, company: t.company || r.input.company }
          next[i] = { ...r, input, tidied: true, existing: r.existing ?? findExisting(input, book) }
        })
      }
      setRows(next)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const save = async () => {
    const chosen = rows?.filter((r) => r.selected).map((r) => ({ ...r.input, name: r.input.name.trim() })).filter((c) => c.name) ?? []
    if (!chosen.length) return
    setBusy('save')
    try {
      for (let s = 0; s < chosen.length; s += 200) unwrap(await supabase.from('contacts').insert(chosen.slice(s, s + 200)))
      void qc.invalidateQueries({ queryKey: qk.contacts })
      toast(`${chosen.length} contact${chosen.length > 1 ? 's' : ''} ajouté${chosen.length > 1 ? 's' : ''}`)
      onDone()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const fileInput = (
    <input ref={fileRef} type="file" accept=".vcf,text/vcard,text/x-vcard" className="hidden" onChange={(e) => void readFile(e.target.files?.[0])} />
  )

  if (!rows)
    return (
      <div className="space-y-3 p-4">
        {fileInput}
        {pickerSupported() && (
          <button onClick={() => void pick()} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-accent font-semibold text-accent-fg">
            <Smartphone className="size-5" /> Choisir dans mes contacts
          </button>
        )}
        <button
          onClick={() => fileRef.current?.click()}
          className={`flex min-h-12 w-full items-center justify-center gap-2 rounded-lg font-semibold ${
            pickerSupported() ? 'border border-line' : 'bg-accent text-accent-fg'
          }`}
        >
          <FileUp className="size-5" /> Importer un fichier de contacts (.vcf)
        </button>
        <div className="space-y-1 text-sm text-muted">
          <p className="font-semibold text-fg">Sur iPhone</p>
          <p>
            App Contacts → « Listes » en haut à gauche → appui long sur « Tous les contacts » (ou une liste) → « Exporter » → « Enregistrer dans
            Fichiers ». Revenez ici et choisissez ce fichier.
          </p>
          <p className="pt-1">
            Ensuite, l’IA peut ranger chaque contact (nom propre, métier, entreprise). Seuls le nom, l’entreprise, le poste et la note lui sont
            envoyés, jamais les numéros ni les emails.
          </p>
        </div>
      </div>
    )

  const selected = rows.filter((r) => r.selected).length
  const dupes = rows.filter((r) => r.existing).length
  const toggleAll = (v: boolean) => setRows(rows.map((r) => ({ ...r, selected: v && !r.existing })))

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2 border-b border-line p-4 pt-0">
        <p className="text-sm text-muted">
          {rows.length} contact{rows.length > 1 ? 's' : ''} trouvé{rows.length > 1 ? 's' : ''}
          {dupes > 0 && ` · ${dupes} déjà dans le carnet (décoché${dupes > 1 ? 's' : ''})`}
        </p>
        <div className="flex gap-2 text-sm">
          <button className="min-h-11 rounded-lg border border-line px-3" onClick={() => toggleAll(true)}>
            Tout cocher
          </button>
          <button className="min-h-11 rounded-lg border border-line px-3" onClick={() => toggleAll(false)}>
            Tout décocher
          </button>
        </div>
        <button
          onClick={() => void tidy()}
          disabled={busy !== null || !rows.some((r) => r.selected && !r.tidied)}
          className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-accent font-medium text-accent disabled:opacity-50"
        >
          {busy === 'ai' ? <Loader2 className="size-5 animate-spin" /> : <Sparkles className="size-5" />}
          {busy === 'ai' ? 'Rangement…' : 'Ranger avec l’IA (nom, métier, entreprise)'}
        </button>
      </div>
      <ul className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
        {rows.map((r, i) => (
          <li key={i}>
            <button
              onClick={() => setRows(rows.map((x, j) => (j === i ? { ...x, selected: !x.selected } : x)))}
              className="flex w-full items-start gap-3 px-4 py-2 text-left"
              aria-pressed={r.selected}
            >
              <span className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md border-2 ${r.selected ? 'border-accent bg-accent text-accent-fg' : 'border-muted'}`}>
                {r.selected && <Check className="size-4" strokeWidth={3} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium break-words">
                  {r.input.name}
                  {r.tidied && <Sparkles className="ml-1 inline size-3.5 text-accent" aria-label="rangé par l’IA" />}
                </span>
                {(r.input.role || r.input.company) && (
                  <span className="block text-sm break-words">{[r.input.role, r.input.company].filter(Boolean).join(' · ')}</span>
                )}
                <span className="block text-sm break-words text-muted">{[r.input.phone, r.input.email].filter(Boolean).join(' · ')}</span>
                {r.existing && <span className="block text-sm text-warning">Déjà dans le carnet : {r.existing.name}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="border-t border-line p-4">
        <button
          onClick={() => void save()}
          disabled={busy !== null || !selected}
          className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-accent font-semibold text-accent-fg disabled:opacity-50"
        >
          {busy === 'save' ? <Loader2 className="size-5 animate-spin" /> : <Check className="size-5" />}
          Ajouter {selected} contact{selected > 1 ? 's' : ''}
        </button>
      </div>
    </div>
  )
}
