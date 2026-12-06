import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { ChevronRight, Loader2, MapPin } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { DueBadge } from '@/features/tasks/DueBadge'
import { useTasks } from '@/features/tasks/api'
import { PRIORITY_DOT, STATUS_LABEL } from '@/features/tasks/meta'
import { useTaskUi } from '@/features/tasks/TaskUiContext'
import { qk } from '@/lib/queryClient'
import { supabase, unwrap } from '@/lib/supabase'
import type { Task, TaskListItem, TaskPlace } from '@/types/domain'
import { geocodeAll, type Point } from './geocodeCache'

/** Tâches situées au même endroit (une épingle). */
interface Spot {
  key: string
  point: Point
  items: { task: TaskListItem; address: string }[]
}

const PIN_COLOR: Record<number, string> = { 1: '#94a3b8', 2: '#38bdf8', 3: '#f59e0b', 4: '#ef4444' }
const canHover = () => window.matchMedia('(hover: hover) and (pointer: fine)').matches

/** Carte des tâches qui ont un lieu ; survol (PC) ou appui (téléphone) = aperçu. */
export function MapPage() {
  const ui = useTaskUi()
  const { data: tasks } = useTasks()
  const { data: places } = useQuery({
    queryKey: qk.allPlaces,
    queryFn: async () => unwrap<Pick<TaskPlace, 'task_id' | 'address'>[]>(await supabase.from('task_places').select('task_id, address')),
  })
  // Tâches terminées depuis plus de 30 jours : absentes de la liste, chargées ici si elles ont un lieu.
  const { data: archived } = useQuery({
    queryKey: ['places', 'archived'],
    queryFn: async () =>
      unwrap<Task[]>(await supabase.from('tasks').select('*').is('deleted_at', null).neq('address', '')).map(
        (t): TaskListItem => ({ ...t, subtask_total: 0, subtask_done: 0, subtask_dues: [], tag_ids: [] }),
      ),
  })
  const [withDone, setWithDone] = useState(true)

  // Lieux à afficher : adresse principale + lieux supplémentaires de chaque tâche.
  const located = useMemo(() => {
    const byId = new Map((tasks ?? []).map((t) => [t.id, t]))
    for (const t of archived ?? []) if (!byId.has(t.id)) byId.set(t.id, t)
    const rows: { task: TaskListItem; address: string }[] = []
    for (const t of byId.values()) if (t.address.trim()) rows.push({ task: t, address: t.address.trim() })
    for (const p of places ?? []) {
      const t = byId.get(p.task_id)
      if (t && p.address.trim()) rows.push({ task: t, address: p.address.trim() })
    }
    return rows.filter((r) => withDone || r.task.status !== 'done')
  }, [tasks, archived, places, withDone])

  const addresses = useMemo(() => [...new Set(located.map((r) => r.address))].sort(), [located])
  const { data: coords, isFetching } = useQuery({
    queryKey: ['places-geo', addresses],
    queryFn: () => geocodeAll(addresses),
    enabled: addresses.length > 0,
    staleTime: Infinity,
  })

  const { spots, missing } = useMemo(() => {
    const m = new Map<string, Spot>()
    const lost: string[] = []
    for (const r of located) {
      const p = coords?.[r.address]
      if (!p) {
        if (coords) lost.push(r.address)
        continue
      }
      const key = `${p[0].toFixed(4)},${p[1].toFixed(4)}`
      const s = m.get(key) ?? { key, point: p, items: [] }
      if (!s.items.some((i) => i.task.id === r.task.id)) s.items.push(r)
      m.set(key, s)
    }
    return { spots: [...m.values()], missing: [...new Set(lost)] }
  }, [located, coords])

  // ---------- Carte Leaflet ----------
  const boxRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const layerRef = useRef<L.LayerGroup | null>(null)
  const [sel, setSel] = useState<Spot | null>(null)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const hideTimer = useRef<number>(0)
  const fitted = useRef(false)

  useEffect(() => {
    const map = L.map(boxRef.current!, { zoomControl: true, attributionControl: true }).setView([46.6, 2.4], 6)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map)
    layerRef.current = L.layerGroup().addTo(map)
    map.on('click', () => setSel(null))
    mapRef.current = map
    // Panneau de détail ouvert/fermé, rotation : la carte suit la taille de son cadre.
    const ro = new ResizeObserver(() => map.invalidateSize())
    ro.observe(boxRef.current!)
    return () => {
      ro.disconnect()
      map.remove()
      mapRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    layer.clearLayers()
    for (const s of spots) {
      const open = s.items.filter((i) => i.task.status !== 'done')
      // Gris : uniquement des tâches terminées.
      const color = open.length ? PIN_COLOR[Math.max(...open.map((i) => i.task.priority))] : '#9ca3af'
      const late = s.items.some((i) => i.task.status !== 'done' && i.task.due_at && new Date(i.task.due_at) < new Date())
      const icon = L.divIcon({
        className: '',
        iconSize: [30, 40],
        iconAnchor: [15, 40],
        html: `<div class="map-pin${late ? ' map-pin-late' : ''}" style="--pin:${color}"><span>${s.items.length > 1 ? s.items.length : ''}</span></div>`,
      })
      const marker = L.marker(s.point, { icon, keyboard: true }).addTo(layer)
      marker.on('click', (e) => {
        L.DomEvent.stopPropagation(e)
        setSel(s)
      })
      if (canHover()) {
        marker.on('mouseover', () => {
          window.clearTimeout(hideTimer.current)
          setSel(s)
        })
        marker.on('mouseout', () => {
          hideTimer.current = window.setTimeout(() => setSel(null), 400)
        })
      }
    }
    if (!fitted.current && spots.length) {
      fitted.current = true
      map.fitBounds(L.latLngBounds(spots.map((s) => s.point)), { padding: [40, 40], maxZoom: 14 })
    }
  }, [spots])

  // Position de l'aperçu au-dessus de l'épingle, suivie pendant les déplacements.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !sel) return setPos(null)
    const place = () => {
      const p = map.latLngToContainerPoint(sel.point)
      setPos({ x: p.x, y: p.y })
    }
    place()
    map.on('move zoom', place)
    return () => {
      map.off('move zoom', place)
    }
  }, [sel])

  const width = boxRef.current?.clientWidth ?? 0
  const cardW = Math.min(300, width - 16)
  const below = pos ? pos.y < 230 : false

  return (
    <>
      <PageHeader
        title="Carte"
        actions={
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={withDone} onChange={(e) => setWithDone(e.target.checked)} className="size-5 accent-[var(--color-accent)]" />
            Terminées
          </label>
        }
      />
      <div className="space-y-3 p-4">
        {/* isolate : les calques Leaflet (z-index 400 à 1000) restent sous la barre d'onglets. */}
        <div className="relative isolate h-[calc(100dvh-14.5rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))] min-h-72 overflow-hidden rounded-xl border border-line lg:h-[calc(100dvh-7rem)]">
          <div ref={boxRef} className="size-full" />
          {(isFetching || !tasks) && (
            <div className="absolute top-3 left-1/2 z-[500] inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-surface px-3 py-1.5 text-sm shadow">
              <Loader2 className="size-4 animate-spin" /> Placement des lieux…
            </div>
          )}
          {tasks && !located.length && (
            <div className="absolute inset-x-4 top-4 z-[500] rounded-xl bg-surface p-3 text-sm shadow">
              Aucune tâche avec un lieu. Ajoutez un lieu dans le détail d'une tâche pour la voir ici.
            </div>
          )}
          {sel && pos && (
            <div
              className="absolute z-[600] rounded-xl border border-line bg-surface shadow-lg"
              style={{
                width: cardW,
                left: Math.min(Math.max(pos.x - cardW / 2, 8), width - cardW - 8),
                top: below ? pos.y + 8 : undefined,
                bottom: below ? undefined : (boxRef.current?.clientHeight ?? 0) - pos.y + 46,
              }}
              onMouseEnter={() => window.clearTimeout(hideTimer.current)}
              onMouseLeave={() => canHover() && (hideTimer.current = window.setTimeout(() => setSel(null), 400))}
            >
              <ul className="max-h-64 divide-y divide-line overflow-y-auto">
                {sel.items.map(({ task: t, address }) => (
                  <li key={t.id}>
                    <button type="button" onClick={() => ui.openTask(t.id)} className="flex w-full items-start gap-2 p-3 text-left">
                      <span className={`mt-1.5 size-2.5 shrink-0 rounded-full ${PRIORITY_DOT[t.priority]}`} aria-hidden />
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className={`block font-semibold ${t.status === 'done' ? 'text-muted line-through' : ''}`}>{t.title}</span>
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
                          <DueBadge due_at={t.due_at} hasTime={t.due_has_time} done={t.status === 'done'} />
                          {t.status !== 'todo' && <span>{STATUS_LABEL[t.status]}</span>}
                          {t.subtask_total > 0 && <span>{t.subtask_done}/{t.subtask_total} sous-tâches</span>}
                        </span>
                        <span className="flex items-start gap-1 text-sm text-muted">
                          <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden /> {address}
                        </span>
                        {t.description && <span className="line-clamp-2 block text-sm">{t.description}</span>}
                      </span>
                      <ChevronRight className="mt-1 size-5 shrink-0 text-accent" aria-label="Ouvrir la tâche" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        {missing.length > 0 && (
          <p className="text-sm text-muted">
            Lieu{missing.length > 1 ? 'x' : ''} non trouvé{missing.length > 1 ? 's' : ''} sur la carte : {missing.join(' · ')}
          </p>
        )}
      </div>
    </>
  )
}
