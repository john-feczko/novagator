// Shared bits for the building API. Buildings published from the capture app
// live in Vercel Blob under buildings/<id>/, laid out exactly like a folder in
// src/buildings/ (building.json + floor<F>.graph.json + floor<F>.plaques.json).
import { list } from '@vercel/blob'

export const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const FLOOR = /^[A-Z0-9]{1,3}$/

export interface Stored { manifest: Record<string, unknown> & { id: string; floors: { id: string; graph: string; plaques?: string }[] }; files: Record<string, string> }

/** Every published building: its manifest and the URL of each of its files. */
export async function storedBuildings(): Promise<Stored[]> {
  const byId = new Map<string, Record<string, string>>()
  let cursor: string | undefined
  do {
    const page = await list({ prefix: 'buildings/', limit: 1000, cursor })
    for (const b of page.blobs) {
      const [, id, name] = b.pathname.split('/')
      if (!id || !name) continue
      const files = byId.get(id) ?? byId.set(id, {}).get(id)!
      files[name] = b.url
    }
    cursor = page.hasMore ? page.cursor : undefined
  } while (cursor)
  const out = await Promise.all([...byId].map(async ([id, files]) => {
    if (!files['building.json']) return null
    try {
      const manifest = await (await fetch(`${files['building.json']}?t=${Date.now()}`)).json()
      return manifest?.id === id ? { manifest, files } : null
    } catch { return null }
  }))
  return out.filter((x): x is Stored => !!x)
}

export const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...extra } })
