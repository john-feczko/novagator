// Run with: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { plaqueView, HeadOnShape } from './plaque.ts'

/** Glyph boxes for a 3-digit number seen at `deg` off straight-on, with the
 *  plaque's right side `nearer` the camera. Simple pinhole projection. */
function glyphs(deg: number, nearer: 'left' | 'right' = 'right', h = 60, w = 37, gap = 8) {
  const t = (deg * Math.PI) / 180
  const parts = []
  for (let i = 0; i < 3; i++) {
    const c = (i - 1) * (w + gap)                  // glyph center along the plaque (px at 1:1)
    const depth = 1 - (nearer === 'right' ? 1 : -1) * (c / 600) * Math.sin(t) // nearer = less depth
    const gh = h / depth, gw = (w * Math.cos(t)) / depth
    const x = 300 + c * Math.cos(t)
    parts.push({ x0: x - gw / 2, x1: x + gw / 2, y0: 100 - gh / 2, y1: 100 + gh / 2 })
  }
  return { parts }
}

test('a plaque seen straight on is head-on', () => {
  const v = plaqueView(glyphs(0), 37 / 60)!
  assert.ok(v.headOn, JSON.stringify(v))
  assert.equal(v.side, null)
})

test('a plaque seen from down the hall is not head-on, and the near side is found', () => {
  const r = plaqueView(glyphs(60, 'right'), 37 / 60)!
  assert.ok(!r.headOn, JSON.stringify(r))
  assert.ok(r.angleDeg > 45 && r.angleDeg < 75, String(r.angleDeg))
  assert.equal(r.side, 'right')
  assert.equal(plaqueView(glyphs(60, 'left'), 37 / 60)!.side, 'left')
})

test('thin "1"s are ignored when measuring the squish', () => {
  const g = glyphs(0)
  g.parts[0] = { ...g.parts[0], x0: 300 - 45 - 4, x1: 300 - 45 + 4 } // make the first glyph a bar
  assert.ok(plaqueView(g, 37 / 60)!.headOn)
})

test('learns the head-on shape from the widest readings', () => {
  const s = new HeadOnShape(0.5)
  for (const a of [0.3, 0.35, 0.4, 0.6, 0.61, 0.62, 0.45, 0.5, 0.33, 0.6]) s.add(a)
  assert.ok(Math.abs(s.value - 0.61) < 0.02, String(s.value))
})

import { matchSign, signPhrases } from './plaque.ts'
test('elevator and stair signs match their names, spelled either way', () => {
  const signs = [
    { node: 'E1', phrases: signPhrases('Elevator Two') },
    { node: 'E2', phrases: signPhrases('Elevator One') },
    { node: 'E3', phrases: signPhrases('Elevator Three') },
    { node: 'S1', phrases: signPhrases('Stair 1') },
  ]
  assert.equal(matchSign('ELEVATOR TWO', signs)?.node, 'E1')
  assert.equal(matchSign('ELEVAT0R ONE', signs)?.node, 'E2')   // OCR misread
  assert.equal(matchSign('ELEVATOR 3', signs)?.node, 'E3')
  assert.equal(matchSign('STAIR ONE', signs)?.node, 'S1')
  assert.equal(matchSign('ELEVATOR', signs), null)            // which one? not sure, so no answer
})
