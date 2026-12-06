/**
 * Coordonnées des adresses (Base Adresse Nationale), gardées dans le
 * navigateur : chaque adresse n'est cherchée qu'une fois.
 */
export type Point = [number, number]

const KEY = 'geo:v1'
const norm = (a: string) => a.trim().replace(/\s+/g, ' ').toLowerCase()

function load(): Record<string, Point | null> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}')
  } catch {
    return {}
  }
}

async function fetchPoint(address: string): Promise<Point | null> {
  const res = await fetch(`https://api-adresse.data.gouv.fr/search/?limit=1&q=${encodeURIComponent(address.slice(0, 200))}`, {
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`BAN ${res.status}`)
  const f = (await res.json())?.features?.[0]
  if (!f || (f.properties?.score ?? 0) < 0.4) return null
  const [lon, lat] = f.geometry.coordinates
  return [lat, lon]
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
