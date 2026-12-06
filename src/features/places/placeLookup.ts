/**
 * Contact d'un lieu, à partir de sources publiques gratuites (sans clé) :
 *  - Base Adresse Nationale : géocodage et commune (code INSEE) ;
 *  - OpenStreetMap (Overpass) : établissement situé exactement à cette adresse ;
 *  - Annuaire de l'administration (service-public.fr) : mairie de la commune.
 * Rien n'est inventé : seules les coordonnées publiées sont reprises.
 */
import type { Contact } from '@/types/domain'
import { findExisting } from '@/features/contacts/phoneImport'

export interface FoundContact {
  name: string
  role: string
  phone: string
  email: string
  website: string
  address: string
}

interface Geo {
  label: string
  citycode: string
  city: string
  housenumber: string
  street: string
  lat: number
  lon: number
}

const timeout = (ms: number) => AbortSignal.timeout(ms)
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')

async function geocode(address: string): Promise<Geo | null> {
  const res = await fetch(`https://api-adresse.data.gouv.fr/search/?limit=1&q=${encodeURIComponent(address.slice(0, 200))}`, { signal: timeout(8000) })
  if (!res.ok) return null
  const f = (await res.json())?.features?.[0]
  const p = f?.properties
  if (!p || (p.score ?? 0) < 0.4 || !p.citycode) return null
  return {
    label: p.label ?? '', citycode: p.citycode, city: p.city ?? '', housenumber: p.housenumber ?? '',
    street: p.street ?? (p.type === 'street' ? p.name : '') ?? '', lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0],
  }
}

// Champs de l'annuaire : tantôt une liste, tantôt une liste encodée en texte.
function list(v: unknown): Record<string, string>[] {
  if (Array.isArray(v)) return v
  if (typeof v === 'string') {
    try {
      const p = JSON.parse(v)
      return Array.isArray(p) ? p : []
    } catch {
      return []
    }
  }
  return []
}

async function townHall(g: Geo): Promise<FoundContact | null> {
  const where = `pivot like "mairie" and code_insee_commune="${g.citycode.replace(/[^0-9AB]/gi, '')}"`
  const url = `https://api-lannuaire.service-public.fr/api/explore/v2.1/catalog/datasets/api-lannuaire-administration/records?limit=5&where=${encodeURIComponent(where)}`
  const res = await fetch(url, { signal: timeout(8000) })
  if (!res.ok) return null
  const rows = ((await res.json())?.results ?? []) as Record<string, unknown>[]
  // Mairie principale plutôt qu'une mairie annexe ou déléguée.
  const r = rows.find((x) => !/annexe|d[ée]l[ée]gu/i.test(String(x.nom))) ?? rows[0]
  if (!r) return null
  const adr = list(r.adresse).find((a) => a.type_adresse === 'Adresse' || !a.type_adresse) ?? list(r.adresse)[0]
  return {
    name: String(r.nom ?? `Mairie de ${g.city}`).replace(/^Mairie - /, 'Mairie de '),
    role: 'Mairie',
    phone: list(r.telephone)[0]?.valeur ?? '',
    email: typeof r.adresse_courriel === 'string' ? r.adresse_courriel.split(/[;,\s]/)[0] : '',
    website: list(r.site_internet)[0]?.valeur ?? '',
    address: adr ? [adr.numero_voie, adr.code_postal, adr.nom_commune].filter(Boolean).join(' ') : g.city,
  }
}

const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']

export interface OsmElement {
  lat?: number
  lon?: number
  center?: { lat: number; lon: number }
  tags: Record<string, string>
}

/** Requête OpenStreetMap (Overpass), avec serveurs de secours ; null si tous échouent. */
export async function overpass(q: string, ms = 10_000): Promise<OsmElement[] | null> {
  for (const url of OVERPASS) {
    const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: q }), signal: timeout(ms) }).catch(() => null)
    if (!res?.ok) continue
    const data = await res.json().catch(() => null)
    if (data?.elements) return data.elements as OsmElement[]
  }
  return null
}

/** Adresse postale d'un élément OpenStreetMap (chaîne vide si non renseignée). */
export function osmAddress(t: Record<string, string>) {
  return [[t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' '), [t['addr:postcode'], t['addr:city']].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ')
}

/** Établissement (entreprise, commerce, service…) situé exactement au numéro et à la rue donnés. */
async function placeAt(g: Geo): Promise<FoundContact | null> {
  if (!g.housenumber || !g.street) return null
  const contact = '[~"^(phone|contact:phone|website|contact:website|email|contact:email)$"~"."]'
  const q = `[out:json][timeout:10];nwr(around:60,${g.lat},${g.lon})["name"]["addr:housenumber"="${g.housenumber.replace(/"/g, '')}"]${contact};out tags 10;`
  const elements = await overpass(q)
  const t = elements?.map((e) => e.tags).find((x) => fold(x['addr:street'] ?? '') === fold(g.street))
  if (!t) return null
  const kind = t.amenity ?? t.office ?? t.shop ?? t.craft ?? t.healthcare ?? t.tourism ?? ''
  return { ...osmContact(t), role: KIND_LABEL[kind] ?? '', address: g.label }
}

/** Coordonnées publiées d'un élément OpenStreetMap. */
export function osmContact(t: Record<string, string>): FoundContact {
  return {
    name: t.name ?? '',
    role: '',
    phone: t.phone ?? t['contact:phone'] ?? t['contact:mobile'] ?? '',
    email: t.email ?? t['contact:email'] ?? '',
    website: t.website ?? t['contact:website'] ?? '',
    address: osmAddress(t),
  }
}

const KIND_LABEL: Record<string, string> = {
  townhall: 'Mairie', school: 'École', pharmacy: 'Pharmacie', doctors: 'Médecin', bank: 'Banque', post_office: 'Poste',
  restaurant: 'Restaurant', cafe: 'Café', bakery: 'Boulangerie', company: 'Entreprise', government: 'Administration',
  car_repair: 'Garage', hairdresser: 'Coiffeur', supermarket: 'Supermarché', hotel: 'Hôtel', electrician: 'Électricien',
  plumber: 'Plombier', builder: 'Maçon', fire_station: 'Pompiers', police: 'Police', estate_agent: 'Agence immobilière',
}

/** Contacts publiés pour ce lieu (établissement à l'adresse, puis mairie de la commune). */
export async function lookupPlace(address: string): Promise<FoundContact[]> {
  const g = await geocode(address).catch(() => null)
  if (!g) return []
  const [poi, mairie] = await Promise.all([placeAt(g).catch(() => null), townHall(g).catch(() => null)])
  return [poi, mairie].filter((c): c is FoundContact => Boolean(c && c.name && (c.phone || c.email || c.website)))
}

/** Le carnet a-t-il déjà ce contact (même numéro, même email ou même nom) ? */
export function alreadyKnown(c: FoundContact, book: Contact[]) {
  return Boolean(findExisting(c, book))
}
