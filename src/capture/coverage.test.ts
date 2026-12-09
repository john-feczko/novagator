// Run with: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { NavGraph } from '../graph/types.ts'
import { ekey, nextStep, planCoverage } from './coverage.ts'

const g: NavGraph = JSON.parse(readFileSync(new URL('../buildings/drosdick/floor3.graph.json', import.meta.url), 'utf8'))
const hall = g.edges.filter((e) => e.kind === 'corridor')
const total = hall.reduce((a, e) => a + e.length, 0)
const start = g.nodes.find((n) => n.type === 'corridor')!.id

test('the planned walk covers every hallway, without too much doubling back', () => {
  const p = planCoverage(g, start, new Set(), new Set())
  const walked = new Set(p.path.slice(1).map((id, i) => ekey(p.path[i], id)))
  for (const e of hall) assert.ok(walked.has(ekey(e.a, e.b)), `missed ${e.a}-${e.b}`)
  assert.equal(p.unreachable, 0)
  assert.ok(p.length < total * 2, `${Math.round(p.length)} m to cover ${Math.round(total)} m`)
  console.log(`  covers ${Math.round(total)} m of hallway in a ${Math.round(p.length)} m walk`)
})

test('a locked hallway is never used, and walked hallways are skipped', () => {
  const lock = hall[10]
  const p = planCoverage(g, start, new Set(hall.slice(0, 20).map((e) => ekey(e.a, e.b))), new Set([ekey(lock.a, lock.b)]))
  const used = new Set(p.path.slice(1).map((id, i) => ekey(p.path[i], id)))
  assert.ok(!used.has(ekey(lock.a, lock.b)))
  const full = planCoverage(g, start, new Set(), new Set())
  assert.ok(p.length < full.length)
})

test('gives a plain next instruction', () => {
  const p = planCoverage(g, start, new Set(), new Set())
  const s = nextStep(g, p.path)!
  assert.match(s.text, /^Walk \d+ ft/)
})
