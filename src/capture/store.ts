// Keeps the walkthrough on the phone (IndexedDB) so a refresh, a dead battery
// or Safari reloading the tab doesn't lose it. One session at a time, plus its
// photos stored as JPEG blobs.
import type { NavGraph } from '../graph/types.ts'

export type ClosedStatus = 'locked' | 'no-access' | 'staff-only' | 'open'
export type Facing = 'N' | 'E' | 'S' | 'W'
export type AddKind = 'door' | 'hallway' | 'room' | 'restroom' | 'stairs' | 'elevator' | 'landmark' | 'other'

interface Base { id: string; t: string; photo?: string; note?: string }
export type Ev = Base & (
  | { type: 'checkin'; node: string; from: string | null; steps: number | null; walkHeading: number | null; heading: number | null }
  | { type: 'missing'; node: string }
  | { type: 'closed'; a: string; b: string; status: ClosedStatus }
  | { type: 'plaque'; node: string; room: string; door: string | null; faces: Facing; heading: number | null; auto?: boolean; view?: 'head-on' | 'angled'; angleDeg?: number }
  /** Hallway walked between two automatic plaque fixes (the shortest path between them). */
  | { type: 'walked'; from: string; to: string; nodes: string[] }
  | { type: 'landmark'; node: string; text: string }
  | { type: 'rename'; node: string; room?: string; name?: string }
  | { type: 'add'; kind: AddKind; x: number; y: number; near: string | null; label: string }
  | { type: 'connect'; a: string; b: string; kind: 'corridor' | 'doorway' }
  | { type: 'photo'; node: string | null; x?: number; y?: number }
  | { type: 'note'; node: string | null; x?: number; y?: number }
)
export type EvType = Ev['type']

export interface Session {
  id: string
  started: string
  walker: string
  building: { id: string; name: string; campus?: string }
  manifest: unknown | null            // the draft's building.json, if one came with it
  floor: string
  graphFile: string                   // e.g. floor2.graph.json
  graph: NavGraph                     // the draft being checked
  extraFiles: Record<string, string>  // other draft files, passed through to the export untouched
  stride: number
  events: Ev[]
}

const DB = 'novagator-capture'
function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1)
    r.onupgradeneeded = () => { r.result.createObjectStore('session'); r.result.createObjectStore('photos') }
    r.onsuccess = () => res(r.result)
    r.onerror = () => rej(r.error)
  })
}
async function tx<T>(store: 'session' | 'photos', mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open()
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode)
    const req = fn(t.objectStore(store))
    t.oncomplete = () => res(req ? req.result : undefined)
    t.onerror = () => rej(t.error)
  })
}

export const loadSession = () => tx<Session>('session', 'readonly', (s) => s.get('current')).catch(() => undefined)
export const saveSession = (x: Session) => tx('session', 'readwrite', (s) => { s.put(x, 'current') })
export async function clearSession() {
  await tx('session', 'readwrite', (s) => { s.clear() })
  await tx('photos', 'readwrite', (s) => { s.clear() })
}
export const savePhoto = (id: string, blob: Blob) => tx('photos', 'readwrite', (s) => { s.put(blob, id) })
export const getPhoto = (id: string) => tx<Blob>('photos', 'readonly', (s) => s.get(id))
export const deletePhoto = (id: string) => tx('photos', 'readwrite', (s) => { s.delete(id) })
