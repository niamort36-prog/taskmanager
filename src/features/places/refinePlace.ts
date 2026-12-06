/**
 * Lieu imprécis (« Duval 4x4 », « St Léonard automobile ») précisé avec l'IA :
 *  1. l'IA prépare une recherche (nom, commune, département, activité) ;
 *  2. l'app interroge les annuaires publics : entreprises (SIRENE) et OpenStreetMap ;
 *  3. l'IA choisit le bon résultat parmi ces vrais candidats, que l'utilisateur valide.
 * Aucune adresse n'est inventée : elle vient toujours d'un annuaire.
 */
import type { AiPayload } from '@/features/ai/api'
import type { Point } from './geocodeCache'
import { NAF } from './nearbyPros'

export interface PlaceMatch {
  name: string
  address: string
  /** Activité (« Garage automobile »), pour le rôle du contact. */
  role: string
  km: number | null
  reason: string
}

interface PlanResult {
  kind: string
  name: string
  keyword: string
  commune: string
  departement: string
  tag: string
  tag_label: string
}

interface Candidate {
  name: string
  address: string
  activity: string
  km: number | null
}

export interface Home {
  label: string
  point: Point
  departement: string
}

type Invoke = <T>(payload: AiPayload) => Promise<T>

const title = (s: string) => s.toLowerCase().replace(/(^|[\s'’(-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase())
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')

function km([lat1, lon1]: Point, [lat2, lon2]: Point) {
  const r = Math.PI / 180
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(a))
}

async function ban(q: string, extra = '') {
  const res = await fetch(`https://api-adresse.data.gouv.fr/search/?limit=1${extra}&q=${encodeURIComponent(q.slice(0, 200))}`, {
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) return null
  return ((await res.json())?.features?.[0] ?? null) as {
    properties: { type: string; score: number; label: string; citycode: string; city: string }
    geometry: { coordinates: [number, number] }
  } | null
}

/** Domicile (Réglages) : position et département, pour orienter la recherche. */
export async function homeInfo(address: string): Promise<Home | null> {
  if (!address.trim()) return null
  const f = await ban(address).catch(() => null)
  if (!f || f.properties.score < 0.4) return null
  const code = f.properties.citycode
  return {
    label: `${f.properties.city} (${code.startsWith('97') ? code.slice(0, 3) : code.slice(0, 2)})`,
    point: [f.geometry.coordinates[1], f.geometry.coordinates[0]],
    departement: code.startsWith('97') ? code.slice(0, 3) : code.slice(0, 2),
  }
}

/** Adresse postale déjà précise (numéro + rue reconnus) : rien à préciser. */
export async function isPrecise(text: string) {
  const f = await ban(text).catch(() => null)
  if (!f) return false
  const { type, score } = f.properties
  // Adresse avec numéro, ou commune bien reconnue (« St just le martel »).
  return (type === 'housenumber' && score >= 0.7) || (type === 'municipality' && score >= 0.8)
}

interface SireneRow {
  nom_complet: string
  activite_principale?: string
  siege?: SireneEtab
  matching_etablissements?: SireneEtab[]
}
interface SireneEtab {
  siret?: string
  adresse?: string
  latitude?: string
  longitude?: string
  liste_enseignes?: string[] | null
  nom_commercial?: string | null
  activite_principale?: string
  etat_administratif?: string
}

async function sirene(params: Record<string, string>, home: Home | null): Promise<Candidate[]> {
  const qs = new URLSearchParams({ ...params, etat_administratif: 'A', per_page: '8' })
  const res = await fetch(`https://recherche-entreprises.api.gouv.fr/search?${qs}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null)
  if (!res?.ok) return []
  const rows = ((await res.json().catch(() => null))?.results ?? []) as SireneRow[]
  const out: Candidate[] = []
  for (const r of rows) {
    const etabs = r.matching_etablissements?.length ? r.matching_etablissements.slice(0, 2) : r.siege ? [r.siege] : []
    for (const e of etabs) {
      if (e.etat_administratif === 'F' || !e.adresse || /NON-DIFFUSIBLE/i.test(e.adresse)) continue
      const name = e.liste_enseignes?.[0] || e.nom_commercial || r.nom_complet
      out.push({
        name: title(name.replace(/\s*\(.*\)\s*$/, '')),
        address: title(e.adresse),
        activity: e.activite_principale ?? r.activite_principale ?? '',
        km: home && e.latitude && e.longitude ? km(home.point, [Number(e.latitude), Number(e.longitude)]) : null,
      })
    }
  }
  return out
}

async function photon(q: string, home: Home | null): Promise<Candidate[]> {
  const bias = home ? `&lat=${home.point[0]}&lon=${home.point[1]}&location_bias_scale=0.3` : ''
  const res = await fetch(`https://photon.komoot.io/api/?limit=4&lang=fr&bbox=-5.5,41.2,9.8,51.2${bias}&q=${encodeURIComponent(q)}`, {
    signal: AbortSignal.timeout(8000),
  }).catch(() => null)
  if (!res?.ok) return []
  const feats = ((await res.json().catch(() => null))?.features ?? []) as { properties: Record<string, string>; geometry: { coordinates: [number, number] } }[]
  return feats
    .filter((f) => f.properties.name && f.properties.type === 'house')
    .map((f) => {
      const p = f.properties
      return {
        name: p.name,
        address: [[p.housenumber, p.street].filter(Boolean).join(' '), [p.postcode, p.city].filter(Boolean).join(' ')].filter(Boolean).join(', '),
        activity: p.osm_value ?? '',
        km: home ? km(home.point, [f.geometry.coordinates[1], f.geometry.coordinates[0]]) : null,
      }
    })
}

/** Lieu précis proposé par l'IA, ou null si rien de fiable n'a été trouvé. */
export async function refinePlace(text: string, taskId: string, invoke: Invoke, home: Home | null): Promise<PlaceMatch | null> {
  const context = home?.label ?? ''
  const plan = await invoke<PlanResult>({ action: 'resolve_place', step: 'plan', task_id: taskId, text, context })
  const naf = NAF[plan.tag] ?? ''
  const dep = plan.departement || home?.departement || ''
  const commune = plan.commune ? await ban(plan.commune, '&type=municipality').catch(() => null) : null
  const citycode = commune && commune.properties.score >= 0.5 ? commune.properties.citycode : ''

  const q = plan.name || (plan.kind === 'business' ? text : '')
  const searches: Promise<Candidate[]>[] = []
  if (q) {
    if (citycode) searches.push(sirene({ q, code_commune: citycode }, home))
    if (dep && naf) searches.push(sirene({ q, departement: dep, activite_principale: naf }, home))
    if (dep) searches.push(sirene({ q, departement: dep }, home))
    searches.push(photon([q, plan.commune].filter(Boolean).join(' '), home))
  }
  // Texte tel que saisi (« Depann'loisirs 87 »), partout en France.
  if (plan.kind !== 'place') searches.push(sirene({ q: text }, home))
  // Mot distinctif + activité (« Duval » + garage) dans le département.
  if (plan.keyword && naf) searches.push(sirene({ q: plan.keyword, activite_principale: naf, ...(dep ? { departement: dep } : {}) }, home))
  // « Le garage de Saint-Léonard » : toutes les entreprises de l'activité dans la commune.
  if (citycode && naf) searches.push(sirene({ activite_principale: naf, code_commune: citycode }, home))
  if (!searches.length) return null

  const seen = new Set<string>()
  const list = (await Promise.all(searches))
    .flat()
    .filter((c) => {
      const k = fold(c.name) + '|' + fold(c.address)
      return !seen.has(k) && seen.add(k)
    })
    .slice(0, 15)
  if (!list.length) return null

  const pick = await invoke<{ choice: number | null; reason: string }>({
    action: 'resolve_place', step: 'pick', task_id: taskId, text, context, candidates: list,
  })
  if (pick.choice == null) return null
  const c = list[pick.choice]
  return { name: c.name, address: c.address, role: plan.tag_label, km: c.km, reason: pick.reason }
}
