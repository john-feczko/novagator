// Run with: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import type { NavGraph } from '../graph/types.ts'
import type { Ev, Session } from './store.ts'
import { finalize, shortest } from './finalize.ts'
import { Router } from '../route/router.ts'

const base: NavGraph = JSON.parse(readFileSync(new URL('../buildings/drosdick/floor3.graph.json', import.meta.url), 'utf8'))
const manifest = JSON.parse(readFileSync(new URL('../buildings/drosdick/building.json', import.meta.url), 'utf8'))
const corr = base.nodes.filter((n) => n.type === 'corridor')
let k = 0
const ev = (e: Record<string, unknown>) => ({ id: `e${k++}`, t: '2026-12-08T12:00:00Z', ...e }) as Ev

function session(events: Ev[], stretch = 1): Session {
  return { id: 's', started: '', walker: 'JF', building: { id: 'test-hall', name: 'Test Hall' }, manifest: { ...manifest, id: 'test-hall', name: 'Test Hall', status: 'draft', devPlan: null },
    floor: '3', graphFile: 'floor3.graph.json', graph: structuredClone(base), extraFiles: {}, stride: 0.72 * stretch, events }
}

/** Check-ins along a long walk, with step counts that match the map. */
function walk(): Ev[] {
  const out: Ev[] = []
  let prev: string | null = null
  const stops = corr.filter((_, i) => i % 9 === 0).slice(0, 12)
  for (const n of stops) {
    const steps = prev ? Math.round((shortest(base, prev, n.id)?.length ?? 0) / 0.72) : null
    out.push(ev({ type: 'checkin', node: n.id, from: prev, steps, walkHeading: null, heading: null }))
    prev = n.id
  }
  return out
}

test('applies a walkthrough and produces a valid building folder', () => {
  const women = base.rooms['385'].node
  const door = base.edges.find((e) => e.a === women || e.b === women)!
  const doorId = door.a === women ? door.b : door.a
  const hallOfDoor = base.edges.find((e) => (e.a === doorId || e.b === doorId) && e.kind === 'doorway')!
  const mid = corr.find((c) => base.edges.filter((e) => (e.a === c.id || e.b === c.id) && e.kind === 'corridor').length === 2 && !base.edges.some((e) => (e.a === c.id || e.b === c.id) && e.kind === 'doorway'))!
  const events = [
    ...walk(),
    ev({ type: 'closed', a: hallOfDoor.a, b: hallOfDoor.b, status: 'locked', note: 'card reader' }),
    ev({ type: 'landmark', node: corr[5].id, text: 'by the blue couches' }),
    ev({ type: 'plaque', node: base.rooms['301'].node, room: '301', door: null, faces: 'S', heading: null }),
    ev({ type: 'missing', node: mid.id }),
    ev({ type: 'add', kind: 'door', x: corr[20].x + 1, y: corr[20].y + 1, near: corr[20].id, label: 'side door' }),
    ev({ type: 'note', node: null, note: 'water fountain by stair 1' }),
  ]
  const r = finalize(session(events), '2026-12-08')
  assert.equal(r.manifest.status, 'walked')
  assert.equal(r.graph.edges.find((e) => e.a === hallOfDoor.a && e.b === hallOfDoor.b)?.closed, 'locked')
  assert.equal(r.graph.nodes.find((n) => n.id === corr[5].id)?.landmark, 'the blue couches')
  assert.ok(!r.graph.nodes.some((n) => n.id === mid.id), 'missing node removed')
  assert.equal(r.plaques.length, 1)
  assert.ok(r.problems.some((p) => p.includes('water fountain')))
  assert.ok(r.report.some((x) => x.startsWith('Scale:') && !x.includes('rescaled')), r.report.join('\n'))
  // The locked restroom can't be routed to, everything else still can.
  const R = new Router(r.graph)
  assert.equal(R.route(base.rooms['301'].node, women), null)
  assert.ok(R.route(base.rooms['301'].node, base.rooms['318'].node))

  // The files pass the same validator the AI uses.
  const dir = join(mkdtempSync(join(tmpdir(), 'nav-')), 'test-hall')
  mkdirSync(dir)
  writeFileSync(join(dir, 'building.json'), JSON.stringify(r.manifest))
  writeFileSync(join(dir, r.graphFile), JSON.stringify(r.graph))
  writeFileSync(join(dir, r.plaquesFile!), JSON.stringify({ floor: '3', generated: '2026-12-08', note: '', plaques: r.plaques }))
  const v = spawnSync(process.execPath, [new URL('../../kit/validate-building.mjs', import.meta.url).pathname, dir], { encoding: 'utf8' })
  assert.equal(v.status, 0, v.stdout)
})

test('rescales the map when the steps say it is too small', () => {
  const r = finalize(session(walk(), 1.25), '2026-12-08')
  assert.ok(r.report.some((x) => x.includes('rescaled')), r.report.join('\n'))
  const a = base.nodes[10], b = r.graph.nodes.find((n) => n.id === a.id)!
  assert.ok(Math.abs(b.x / a.x - 1.25) < 0.05)
})
