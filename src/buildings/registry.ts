// Every building Novagator knows about. Two sources, same format:
//  - bundled: folders in src/buildings/ (each with a building.json), shipped with the site;
//  - published: buildings saved from the capture app's "Finish & publish", served
//    by /api/buildings from Vercel Blob (see api/).
// A published building with the same id as a bundled one adds or replaces floors.
// Floor data is loaded only for the building and floor being viewed.
import type { NavGraph } from '../graph/types.ts'
import type { PlaqueFile, PlaqueInfo } from '../locate/plaques.ts'

export interface FloorEntry {
  id: string            // "3", "B", "G"…
  label?: string        // "Floor 3"
  graph: string         // file in the building folder
  plaques?: string      // optional: plaque positions for scanning
  /** Set at runtime for published floors: file name -> URL. */
  urls?: Record<string, string>
}

export interface BuildingManifest {
  id: string            // folder name, lowercase-with-dashes; used in URLs (?b=)
  name: string
  campus?: string
  status: 'draft' | 'walked' | 'beta' | 'live'
  updated: string       // YYYY-MM-DD
  defaultFloor: string
  floors: FloorEntry[]
  /** Compass heading (deg clockwise from magnetic north) of "up" on the plan
   *  sheet, if known. The locate page learns it from plaque scans either way. */
  planNorthDeg: number | null
  /** Dev-only floor plan underlay in private/floorplans/, "{floor}" is replaced. */
  devPlan?: string | null
  notes?: string
}

const manifests = import.meta.glob<BuildingManifest>('./*/building.json', { eager: true, import: 'default' })
const files = import.meta.glob<unknown>('./*/*.json', { import: 'default' })

/** Buildings shipped with the site. */
export const bundled: BuildingManifest[] = Object.values(manifests).sort((a, b) => a.name.localeCompare(b.name))

interface Published { manifest: BuildingManifest; files: Record<string, string> }
let published: Promise<Published[]> | null = null
function fetchPublished(): Promise<Published[]> {
  published ??= (async () => {
    try {
      const ctl = new AbortController()
      const t = setTimeout(() => ctl.abort(), 5000)
      // Right after publishing, skip the CDN cache so the new floor shows up at once.
      let fresh = 0
      try { fresh = Number(localStorage.getItem('novagator.published') ?? 0) } catch { /* private mode */ }
      const r = await fetch(Date.now() - fresh < 5 * 60_000 ? `/api/buildings?t=${Date.now()}` : '/api/buildings', { signal: ctl.signal })
      clearTimeout(t)
      return r.ok ? ((await r.json()) as Published[]) : []
    } catch { return [] } // offline, or the dev server (no API)
  })()
  return published
}

/** Bundled and published buildings, merged by id. */
export async function allBuildings(): Promise<BuildingManifest[]> {
  const out = new Map(bundled.map((b) => [b.id, structuredClone(b)]))
  for (const { manifest: m, files } of await fetchPublished()) {
    const floors = m.floors.map((f) => ({ ...f, urls: files }))
    const old = out.get(m.id)
    out.set(m.id, old
      ? { ...old, ...m, devPlan: old.devPlan, floors: [...old.floors.filter((f) => !floors.some((n) => n.id === f.id)), ...floors].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })) }
      : { ...m, floors })
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export async function getBuilding(id: string | null | undefined) {
  return (await allBuildings()).find((b) => b.id === id) ?? null
}

/** Read one of a floor's files (graph or plaques), wherever it lives. */
export async function loadFloorFile(b: BuildingManifest, f: FloorEntry, name: string): Promise<unknown> {
  const url = f.urls?.[name]
  if (url) return (await fetch(`${url}?v=${encodeURIComponent(b.updated)}`)).json()
  const fn = files[`./${b.id}/${name}`]
  if (!fn) throw new Error(`${b.id}/${name} is listed in building.json but the file is missing`)
  return fn()
}

const STORE = 'novagator.building'
export const rememberBuilding = (id: string) => { try { localStorage.setItem(STORE, id) } catch { /* private mode */ } }
export const lastBuilding = () => { try { return localStorage.getItem(STORE) } catch { return null } }

export interface Loaded {
  building: BuildingManifest
  floor: FloorEntry
  graph: NavGraph
  plaques: PlaqueInfo[]
}

/** URL for a page of the app with the building (and floor) in it. */
export function pageUrl(page: 'locate' | 'route' | 'graph' | 'capture', b: string, floor?: string) {
  const u = new URLSearchParams({ b })
  if (floor) u.set('floor', floor)
  return `./${page}.html?${u}`
}

/** Load the building and floor named in the page's URL (?b=…&floor=…). With no
 *  building, or an unknown one, sends the person back to the building picker. */
export async function loadFromUrl(): Promise<Loaded> {
  const p = new URLSearchParams(location.search)
  const building = await getBuilding(p.get('b'))
  if (!building) {
    location.replace('./')
    return new Promise(() => { /* navigating away */ })
  }
  rememberBuilding(building.id)
  const floor = building.floors.find((f) => f.id === p.get('floor')) ?? building.floors.find((f) => f.id === building.defaultFloor) ?? building.floors[0]
  const load = (name: string) => loadFloorFile(building, floor, name)
  const graph = (await load(floor.graph)) as NavGraph
  const plaques = floor.plaques ? ((await load(floor.plaques)) as PlaqueFile).plaques : []
  return { building, floor, graph, plaques }
}

/** Header bit shared by the pages: building name, floor (a picker if there are
 *  several) and a link back to the building list. */
export function buildingBar(L: Loaded, page: 'locate' | 'route' | 'graph'): string {
  const fl = L.building.floors.length > 1
    ? `<select class="flsel" aria-label="Floor" onchange="location.href='${pageUrl(page, L.building.id)}&floor='+this.value">${L.building.floors.map((f) => `<option value="${f.id}"${f.id === L.floor.id ? ' selected' : ''}>${f.label ?? `Floor ${f.id}`}</option>`).join('')}</select>`
    : `<span class="fl">${L.floor.label ?? `Floor ${L.floor.id}`}</span>`
  return `<a class="bldg" href="./" title="Choose a different building">${esc(L.building.name)} ▾</a> ${fl}`
}

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
