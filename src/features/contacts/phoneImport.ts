/**
 * Contacts du téléphone : sélecteur de contacts du navigateur (Chrome Android)
 * ou fichier .vcf exporté (iPhone, Android, Gmail…).
 */
import type { Contact } from '@/types/domain'
import type { ContactInput } from './api'

export interface PhoneContact {
  name: string
  phone: string
  email: string
  org: string
  title: string
  note: string
  address: string
}

interface PickerContact {
  name?: string[]
  tel?: string[]
  email?: string[]
}

type NavigatorWithContacts = Navigator & {
  contacts?: { select: (props: string[], opts: { multiple: boolean }) => Promise<PickerContact[]> }
}

/** Sélecteur natif disponible (Chrome sur Android) ; absent sur iPhone. */
export const pickerSupported = () => typeof window !== 'undefined' && 'contacts' in navigator && 'ContactsManager' in window

export async function pickFromPhone(): Promise<PhoneContact[]> {
  const nav = navigator as NavigatorWithContacts
  const picked = (await nav.contacts!.select(['name', 'tel', 'email'], { multiple: true })) ?? []
  return picked
    .map((c) => ({ name: (c.name?.[0] ?? '').trim(), phone: (c.tel?.[0] ?? '').trim(), email: (c.email?.[0] ?? '').trim(), org: '', title: '', note: '', address: '' }))
    .filter((c) => c.name || c.phone || c.email)
}

// ---------- vCard (.vcf) ----------

function decodeQP(s: string, charset: string) {
  const bytes: number[] = []
  const src = s.replace(/=\r?\n/g, '')
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '=' && /^[0-9A-F]{2}$/i.test(src.slice(i + 1, i + 3))) {
      bytes.push(parseInt(src.slice(i + 1, i + 3), 16))
      i += 2
    } else bytes.push(src.charCodeAt(i))
  }
  try {
    return new TextDecoder(charset || 'utf-8').decode(new Uint8Array(bytes))
  } catch {
    return new TextDecoder().decode(new Uint8Array(bytes))
  }
}

const unescape = (s: string) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').trim()

/** Lit un fichier vCard (2.1, 3.0, 4.0), un ou plusieurs contacts. */
export function parseVcf(text: string): PhoneContact[] {
  // Lignes repliées (débutant par un espace) et quoted-printable coupé par "=".
  const lines = text.replace(/\r?\n[ \t]/g, '').replace(/=\r?\n/g, '').split(/\r?\n/)
  const out: PhoneContact[] = []
  let cur: (PhoneContact & { n: string; tels: { v: string; pref: boolean }[] }) | null = null
  for (const line of lines) {
    const idx = line.indexOf(':')
    if (idx < 0) continue
    const head = line.slice(0, idx)
    const raw = line.slice(idx + 1)
    const [prop, ...params] = head.split(';')
    const key = prop.replace(/^item\d+\./i, '').toUpperCase()
    const p = params.join(';').toUpperCase()
    const charset = /CHARSET=([^;:]+)/i.exec(params.join(';'))?.[1] ?? 'utf-8'
    const value = /QUOTED-PRINTABLE/.test(p) ? decodeQP(raw, charset) : raw
    if (key === 'BEGIN' && /VCARD/i.test(value)) cur = { name: '', n: '', phone: '', email: '', org: '', title: '', note: '', address: '', tels: [] }
    else if (!cur) continue
    else if (key === 'END') {
      const pref = cur.tels.find((t) => t.pref) ?? cur.tels.find((t) => /^(\+33\s*[67]|0[67])/.test(t.v)) ?? cur.tels[0]
      const name = cur.name || cur.n || cur.org
      if (name || pref || cur.email) out.push({ name, phone: pref?.v ?? '', email: cur.email, org: cur.org, title: cur.title, note: cur.note, address: cur.address })
      cur = null
    } else if (key === 'FN') cur.name = unescape(value)
    else if (key === 'N') {
      // N:Nom;Prénom;Autres;Civilité;Suffixe
      const [last, first, , prefix] = value.split(';').map(unescape)
      cur.n = [prefix, first, last].filter(Boolean).join(' ')
    } else if (key === 'TEL') cur.tels.push({ v: unescape(value).replace(/^tel:/i, ''), pref: /PREF/.test(p) })
    else if (key === 'EMAIL' && !cur.email) cur.email = unescape(value)
    else if (key === 'ORG') cur.org = value.split(';').map(unescape).filter(Boolean).join(' – ')
    else if (key === 'TITLE') cur.title = unescape(value)
    else if (key === 'NOTE') cur.note = unescape(value)
    else if (key === 'ADR' && !cur.address) {
      // ADR:BP;Complément;Rue;Ville;Région;Code postal;Pays
      const [, extra, street, city, , zip] = value.split(';').map(unescape)
      cur.address = [street, extra, [zip, city].filter(Boolean).join(' ')].filter(Boolean).join(', ')
    }
  }
  return out
}

// ---------- Doublons ----------

/** Numéro comparable : chiffres seuls, +33 ramené à 0. */
export function phoneKey(s: string) {
  const d = s.replace(/[^\d+]/g, '').replace(/^\+33/, '0').replace(/^0033/, '0').replace(/\D/g, '')
  return d.length >= 6 ? d : ''
}

const nameKey = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).sort().join(' ')

/** Contact déjà présent dans le carnet (même numéro, même email ou même nom). */
export function findExisting(c: { name: string; phone: string; email: string }, book: Contact[]) {
  const ph = phoneKey(c.phone)
  const em = c.email.trim().toLowerCase()
  const nm = nameKey(c.name)
  return book.find(
    (b) => (ph && phoneKey(b.phone) === ph) || (em && b.email.trim().toLowerCase() === em) || (nm && nameKey(b.name) === nm),
  )
}

/** Contact du téléphone -> fiche du carnet (avant rangement par l'IA). */
export function toInput(c: PhoneContact): ContactInput {
  return {
    name: (c.name || c.org || c.email || c.phone).slice(0, 120),
    role: c.title.slice(0, 80),
    company: c.org.slice(0, 120),
    phone: c.phone,
    email: c.email,
    notes: c.note.slice(0, 1000),
    address: c.address.slice(0, 500),
  }
}
