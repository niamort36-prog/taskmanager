/**
 * Coordonnées des lieux, gardées dans le navigateur (une recherche par lieu) :
 *  - Base Adresse Nationale pour une vraie adresse ou une commune ;
 *  - sinon OpenStreetMap (Photon) pour un nom d'établissement (« Depann'loisirs 87 »),
 *    retenu seulement si son nom reprend bien les mots saisis (pas d'à-peu-près).
 */
export type Point = [number, number]

const KEY = 'geo:v2'
const norm = (a: string) => a.trim().replace(/\s+/g, ' ').toLowerCase()
const words = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1)

function load(): Record<string, Point | null> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}')
  } catch {
    return {}
  }
}

async function ban(q: string): Promise<Point | null> {
  const res = await fetch(`https://api-adresse.data.gouv.fr/search/?limit=1&q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(8000) })
  if (!res.ok) throw new Error(`BAN ${res.status}`)
  const f = (await res.json())?.features?.[0]
  if (!f || (f.properties?.score ?? 0) < 0.6) return null
  const [lon, lat] = f.geometry.coordinates
  return [lat, lon]
}

async function photon(q: string): Promise<Point | null> {
  const res = await fetch(`https://photon.komoot.io/api/?limit=5&lang=fr&bbox=-5.5,41.2,9.8,51.2&q=${encodeURIComponent(q)}`, {
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`Photon ${res.status}`)
  const asked = words(q)
  if (!asked.length) return null
  for (const f of (await res.json())?.features ?? []) {
    const p = f.properties ?? {}
    const known = new Set(words([p.name, p.street, p.city, p.postcode, p.county].filter(Boolean).join(' ')))
    // Au moins 3 mots sur 4 retrouvés (« Hôtels » en trop toléré, « Saint Léonard » ≠ « Saint-Junien »).
    if (asked.filter((w) => known.has(w)).length / asked.length >= 0.75) {
      const [lon, lat] = f.geometry.coordinates
      return [lat, lon]
    }
  }
  return null
}

async function fetchPoint(address: string): Promise<Point | null> {
  const q = address.slice(0, 200)
  return (await ban(q)) ?? (await photon(q))
}

/**
 * Coordonnées de chaque adresse (null si introuvable), 4 recherches à la fois.
 * Objet simple (pas de Map) : le cache hors ligne de l'app le conserve tel quel.
 */
export async function geocodeAll(addresses: string[]): Promise<Record<string, Point | null>> {
  const cache = load()
  const out: Record<string, Point | null> = {}
  const todo = [...new Set(addresses.map((a) => a.trim()).filter(Boolean))]
  const missing = todo.filter((a) => !(norm(a) in cache))
  let i = 0
  const worker = async () => {
    while (i < missing.length) {
      const a = missing[i++]
      // Échec réseau : on ne mémorise rien, on réessaiera à la prochaine ouverture.
      const p = await fetchPoint(a).catch(() => undefined)
      if (p !== undefined) cache[norm(a)] = p
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  try {
    localStorage.setItem(KEY, JSON.stringify(cache))
  } catch {
    // Stockage plein : tant pis, la carte reste juste.
  }
  for (const a of todo) out[a] = cache[norm(a)] ?? null
  return out
}
