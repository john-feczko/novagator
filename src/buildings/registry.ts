// Every building Novagator knows about. A building is a folder in
// src/buildings/ with a building.json; dropping a new folder in is all it takes
// to add one (see src/buildings/README.md). Floor data is loaded only for the
// building and floor being viewed.
import type { NavGraph } from '../graph/types.ts'
import type { PlaqueFile, PlaqueInfo } from '../locate/plaques.ts'

export interface FloorEntry {
  id: string            // "3", "B", "G"…
  label?: string        // "Floor 3"
  graph: string         // file in the building folder
  plaques?: string      // optional: plaque positions for scanning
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

export const buildings: BuildingManifest[] = Object.values(manifests).sort((a, b) => a.name.localeCompare(b.name))

export const getBuilding = (id: string | null | undefined) => buildings.find((b) => b.id === id) ?? null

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
  const building = getBuilding(p.get('b'))
  if (!building) {
    location.replace('./')
    return new Promise(() => { /* navigating away */ })
  }
  rememberBuilding(building.id)
  const floor = building.floors.find((f) => f.id === p.get('floor')) ?? building.floors.find((f) => f.id === building.defaultFloor) ?? building.floors[0]
  const load = (name: string) => {
    const fn = files[`./${building.id}/${name}`]
    if (!fn) throw new Error(`${building.id}/${name} is listed in building.json but the file is missing`)
    return fn()
  }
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
