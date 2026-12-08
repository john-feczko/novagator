// POST /api/publish: save a finished floor from the capture app.
// Body: { manifest, floorId, graphFile, graph, plaquesFile, plaques, code? }
// If the NOVAGATOR_PUBLISH_CODE environment variable is set on Vercel, the
// body's code must match it.
import { put } from '@vercel/blob'
import { FLOOR, ID, json, storedBuildings } from './_blob.js'

const MAX = 3_000_000

export async function POST(request: Request) {
  const text = await request.text()
  if (text.length > MAX) return json({ error: 'Too big' }, 413)
  let b: any
  try { b = JSON.parse(text) } catch { return json({ error: 'Not JSON' }, 400) }
  const need = process.env.NOVAGATOR_PUBLISH_CODE
  if (need && b.code !== need) return json({ error: 'Wrong publish code', needCode: true }, 403)

  const m = b.manifest, F = b.floorId, g = b.graph
  if (!m || !ID.test(m.id ?? '') || typeof m.name !== 'string') return json({ error: 'Bad building id or name' }, 400)
  if (!FLOOR.test(F ?? '')) return json({ error: 'Bad floor id' }, 400)
  if (!/^floor[A-Z0-9]{1,3}\.graph\.json$/.test(b.graphFile ?? '')) return json({ error: 'Bad graph file name' }, 400)
  if (b.plaquesFile && !/^floor[A-Z0-9]{1,3}\.plaques\.json$/.test(b.plaquesFile)) return json({ error: 'Bad plaques file name' }, 400)
  if (!g || g.version !== 1 || !Array.isArray(g.nodes) || !Array.isArray(g.edges) || g.nodes.length > 8000 || g.edges.length > 20000) return json({ error: 'Bad graph' }, 400)

  // Keep floors published earlier; this floor replaces its old version.
  const existing = (await storedBuildings()).find((s) => s.manifest.id === m.id)?.manifest
  const floor = { id: F, label: `Floor ${F}`, graph: b.graphFile, ...(b.plaquesFile ? { plaques: b.plaquesFile } : {}) }
  const floors = [...((existing?.floors as typeof floor[]) ?? []).filter((f) => f.id !== F), floor]
    .sort((x, y) => x.id.localeCompare(y.id, undefined, { numeric: true }))
  const manifest = { ...existing, ...m, floors, defaultFloor: (existing?.defaultFloor as string) ?? m.defaultFloor ?? F }

  const opts = { access: 'public' as const, addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 60, contentType: 'application/json' }
  const dir = `buildings/${m.id}`
  await put(`${dir}/${b.graphFile}`, JSON.stringify(g), opts)
  if (b.plaquesFile) await put(`${dir}/${b.plaquesFile}`, JSON.stringify({ floor: F, generated: m.updated, note: 'From the walkthrough.', plaques: b.plaques ?? [] }), opts)
  await put(`${dir}/building.json`, JSON.stringify(manifest, null, 2), opts)
  return json({ ok: true, id: m.id, floor: F, url: `/locate.html?b=${m.id}&floor=${F}` })
}
