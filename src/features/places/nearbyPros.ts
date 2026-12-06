/**
 * Professionnels proches pour les catégories choisies par l'IA, à partir de
 * données publiques (rien n'est inventé) :
 *  - Annuaire des entreprises (recherche-entreprises.api.gouv.fr, SIRENE) :
 *    entreprises actives par code d'activité (NAF), autour d'un point ;
 *  - OpenStreetMap (Overpass), quand il répond : ajoute téléphones et sites.
 */
import type { Point } from './geocodeCache'
import { osmContact, overpass, type FoundContact } from './placeLookup'

export interface Pro extends FoundContact {
  km: number
  /** Commune, pour chercher le numéro quand l'annuaire n'en donne pas. */
  city: string
}

/** Étiquette OpenStreetMap -> codes d'activité NAF équivalents. */
export const NAF: Record<string, string> = {
  'craft=electrician': '43.21A',
  'craft=plumber': '43.22A',
  'craft=hvac': '43.22B',
  'craft=carpenter': '43.32A,43.91A',
  'craft=joiner': '43.32A',
  'craft=roofer': '43.91B',
  'craft=builder': '43.99C,41.20A,41.20B',
  'craft=stonemason': '23.70Z,43.99C',
  'craft=painter': '43.34Z',
  'craft=tiler': '43.33Z',
  'craft=plasterer': '43.31Z',
  'craft=insulation': '43.29A',
  'craft=glaziery': '43.34Z',
  'craft=window_construction': '43.32A',
  'craft=metal_construction': '25.11Z,43.32B',
  'craft=welder': '25.62B,25.11Z',
  'craft=locksmith': '43.32B',
  'craft=gardener': '81.30Z',
  'craft=scaffolder': '43.99B',
  'craft=upholsterer': '95.24Z,13.92Z',
  'shop=doityourself': '47.52B',
  'shop=hardware': '47.52A',
  'shop=trade': '46.73A,46.73B',
  'shop=electrical': '46.69A',
  'shop=paint': '47.52A',
  'shop=tiles': '46.73A',
  'shop=bathroom_furnishing': '46.73A,47.52B',
  'shop=garden_centre': '47.76Z',
  'shop=agrarian': '46.61Z',
  'shop=rental': '77.32Z,77.39Z',
  'shop=car_repair': '45.20A',
  'shop=car_parts': '45.32Z',
  'shop=tyres': '45.20A,45.32Z',
  'shop=caravan': '45.19Z',
  'shop=motorcycle': '45.40Z',
  'shop=computer': '95.11Z,47.41Z',
  'shop=electronics': '47.43Z,95.21Z',
  'shop=furniture': '47.59A',
  'office=architect': '71.11Z',
  'office=surveyor': '71.12A',
  'office=notary': '69.10Z',
  'office=lawyer': '69.10Z',
  'office=accountant': '69.20Z',
  'office=insurance': '66.22Z',
  'office=estate_agent': '68.31Z',
  'amenity=post_office': '53.10Z',
  'amenity=bank': '64.19Z',
  'amenity=car_rental': '77.11A',
  'amenity=doctors': '86.21Z',
  'amenity=pharmacy': '47.73Z',
  'amenity=veterinary': '75.00Z',
}

const PER_TAG = 5

function km([lat1, lon1]: Point, [lat2, lon2]: Point) {
  const r = Math.PI / 180
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(a))
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')
const title = (s: string) => s.toLowerCase().replace(/(^|[\s'’(-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase())

interface SireneEtab {
  adresse?: string
  latitude?: string
  longitude?: string
  libelle_commune?: string
  liste_enseignes?: string[] | null
  nom_commercial?: string | null
  etat_administratif?: string
}

/** Entreprises actives d'une activité autour du point (10 km, puis 25 km si trop peu). */
async function sirene(naf: string, center: Point): Promise<Pro[]> {
  for (const radius of [10, 25]) {
    const url = `https://recherche-entreprises.api.gouv.fr/near_point?lat=${center[0]}&long=${center[1]}&radius=${radius}&activite_principale=${naf}&etat_administratif=A&per_page=25`
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`Annuaire des entreprises ${res.status}`)
    const rows = ((await res.json())?.results ?? []) as { nom_complet: string; matching_etablissements?: SireneEtab[] }[]
    const pros: Pro[] = []
    for (const r of rows) {
      for (const e of r.matching_etablissements ?? []) {
        if (e.etat_administratif === 'F' || !e.latitude || !e.longitude) continue
        const name = e.liste_enseignes?.[0] || e.nom_commercial || r.nom_complet
        pros.push({
          name: title(name.replace(/\s*\(.*\)\s*$/, '')).slice(0, 120),
          role: '', phone: '', email: '', website: '',
          address: e.adresse ?? '',
          city: title(e.libelle_commune ?? ''),
          km: km(center, [Number(e.latitude), Number(e.longitude)]),
        })
      }
    }
    if (pros.length >= PER_TAG || radius === 25) return pros
  }
  return []
}

/** Établissements OpenStreetMap avec téléphone/site ; null si le service ne répond pas. */
async function osm(tags: string[], center: Point) {
  const parts = tags.map((t) => {
    const [k, v] = t.split('=')
    return `nwr(around:25000,${center[0]},${center[1]})["${k}"="${v}"]["name"];`
  })
  // Overpass est souvent saturé : on ne l'attend pas plus de 8 s.
  const budget = new Promise<null>((r) => setTimeout(() => r(null), 8000))
  return Promise.race([overpass(`[out:json][timeout:8];(${parts.join('')});out center tags 300;`, 8000).catch(() => null), budget])
}

/** Pour chaque catégorie, les plus proches (téléphone repris d'OpenStreetMap quand il existe). */
export async function findPros(tags: string[], center: Point, labels: Record<string, string>): Promise<Record<string, Pro[]>> {
  const valid = tags.filter((t) => /^[a-z_]+=[a-z_]+$/.test(t))
  if (!valid.length) return {}
  const [osmEls, ...official] = await Promise.all([
    osm(valid, center),
    ...valid.map((t) => (NAF[t] ? sirene(NAF[t], center).catch(() => null) : Promise.resolve([] as Pro[]))),
  ])
  if (!osmEls && official.every((o) => o === null)) throw new Error('Annuaires indisponibles, réessayez dans un moment.')

  const out: Record<string, Pro[]> = {}
  valid.forEach((t, i) => {
    const [k, v] = t.split('=')
    const fromOsm: Pro[] = (osmEls ?? [])
      .filter((e) => e.tags[k] === v)
      .map((e) => {
        const at: Point | null = e.lat != null && e.lon != null ? [e.lat, e.lon] : e.center ? [e.center.lat, e.center.lon] : null
        return at ? { ...osmContact(e.tags), city: e.tags['addr:city'] ?? '', km: km(center, at) } : null
      })
      .filter((p): p is Pro => Boolean(p && p.name && (p.phone || p.website || p.email)))
    const byName = new Map<string, Pro>()
    // OpenStreetMap d'abord : il apporte le téléphone ; l'annuaire complète.
    for (const p of [...fromOsm, ...(official[i] ?? [])]) {
      const key = fold(p.name)
      if (key && !byName.has(key)) byName.set(key, { ...p, role: labels[t] ?? '' })
    }
    out[t] = [...byName.values()].sort((a, b) => a.km - b.km).slice(0, PER_TAG)
  })
  return out
}
