#!/usr/bin/env node
// Check a Novagator building folder before it goes into the app.
//
//   node validate-building.mjs path/to/<building-id>
//   npm run validate-building -- src/buildings/<building-id>
//   node validate-building.mjs --all src/buildings      (every building; used by npm test)
//
// No dependencies (plain Node 18+), so an AI can run it in its own sandbox.
// Errors = the app will break or route wrongly. Warnings = worth a look.
// Exit code 1 if there are any errors.
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join, basename } from 'node:path'
import { spawnSync } from 'node:child_process'

if (process.argv[2] === '--all') {
  const root = process.argv[3] ?? 'src/buildings'
  let failed = 0
  for (const d of readdirSync(root, { withFileTypes: true }))
    if (d.isDirectory() && existsSync(join(root, d.name, 'building.json')))
      failed += spawnSync(process.execPath, [process.argv[1], join(root, d.name)], { stdio: 'inherit' }).status ? 1 : 0
  process.exit(failed ? 1 : 0)
}

const dir = process.argv[2]
if (!dir) { console.error('usage: node validate-building.mjs <building folder>'); process.exit(2) }
const errors = [], warnings = []
const err = (m) => errors.push(m), warn = (m) => warnings.push(m)
const readJson = (f) => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')) } catch (e) { err(`${f}: can't read (${e.message})`); return null } }

const NODE_TYPES = ['corridor', 'door', 'room', 'restroom', 'space', 'elevator', 'stairs']
const EDGE_KINDS = ['corridor', 'doorway', 'room']
const CLOSED = ['locked', 'no-access', 'staff-only']
const STATUS = ['draft', 'walked', 'beta', 'live']
const FACES = { N: [0, 1], E: [1, 0], S: [0, -1], W: [-1, 0] }
const fin = (v) => typeof v === 'number' && Number.isFinite(v)

// ---------------------------------------------------------------- building.json
const B = readJson('building.json')
if (!B) report()
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(B.id ?? '')) err(`building.json: id "${B.id}" must be lowercase letters, digits and dashes`)
if (basename(dir.replace(/\/+$/, '')) !== B.id) warn(`folder is named "${basename(dir)}" but building.json id is "${B.id}"; they must match inside src/buildings/`)
if (!B.name) err('building.json: name is missing')
if (!STATUS.includes(B.status)) err(`building.json: status must be one of ${STATUS.join(', ')}`)
if (!/^\d{4}-\d{2}-\d{2}$/.test(B.updated ?? '')) err('building.json: updated must be YYYY-MM-DD')
if (!Array.isArray(B.floors) || !B.floors.length) err('building.json: floors must list at least one floor')
if (!(B.planNorthDeg === null || (fin(B.planNorthDeg) && B.planNorthDeg >= 0 && B.planNorthDeg < 360))) err('building.json: planNorthDeg must be null or 0–359.9')
if (!(B.floors ?? []).some((f) => f.id === B.defaultFloor)) err(`building.json: defaultFloor "${B.defaultFloor}" isn't one of the floors`)

const summary = []
for (const F of B.floors ?? []) {
  const tag = `floor ${F.id}`
  if (!/^[A-Z0-9]{1,3}$/.test(F.id ?? '')) err(`${tag}: floor id must be short uppercase/digits like "2", "B", "G"`)
  if (!F.graph || !existsSync(join(dir, F.graph))) { err(`${tag}: graph file "${F.graph}" not found`); continue }
  const g = readJson(F.graph)
  if (!g) continue
  checkGraph(g, F, tag)
  if (F.plaques) {
    if (!existsSync(join(dir, F.plaques))) err(`${tag}: plaques file "${F.plaques}" not found`)
    else checkPlaques(readJson(F.plaques), g, tag)
  }
}
report()

// ---------------------------------------------------------------- graph
function checkGraph(g, F, tag) {
  if (g.version !== 1) err(`${tag}: version must be 1`)
  if (g.units !== 'meters') err(`${tag}: units must be "meters"`)
  if (!Array.isArray(g.floors) || !g.floors.includes(F.id)) err(`${tag}: graph.floors must include "${F.id}"`)
  for (const k of ['rooms', 'pois', 'nodes', 'edges', 'todo']) if (g[k] === undefined) err(`${tag}: missing "${k}"`)
  const N = new Map()
  for (const n of g.nodes ?? []) {
    if (N.has(n.id)) err(`${tag}: duplicate node id ${n.id}`)
    N.set(n.id, n)
    if (!NODE_TYPES.includes(n.type)) err(`${tag}: node ${n.id} has unknown type "${n.type}"`)
    if (!fin(n.x) || !fin(n.y)) err(`${tag}: node ${n.id} needs numeric x and y`)
    if (n.floor !== F.id) err(`${tag}: node ${n.id} says floor "${n.floor}"`)
    if (!new RegExp(`^${F.id}-[CDRPSE]\\d{3,}$`).test(n.id)) warn(`${tag}: node id ${n.id} doesn't follow <floor>-<C|D|R|P|S|E><3 digits>`)
    if ((n.type === 'room' || n.type === 'restroom') && !n.room) err(`${tag}: ${n.type} node ${n.id} has no "room" number`)
    if (n.landmark !== undefined && (typeof n.landmark !== 'string' || n.landmark.length > 60 || /^by\s/i.test(n.landmark))) warn(`${tag}: landmark on ${n.id} should be a short phrase that follows "by", e.g. "the trophy case"`)
  }
  const adj = new Map([...N.keys()].map((id) => [id, []]))
  const pairs = new Set()
  for (const e of g.edges ?? []) {
    const a = N.get(e.a), b = N.get(e.b)
    if (!a || !b) { err(`${tag}: edge ${e.a}–${e.b} points to a missing node`); continue }
    if (e.a === e.b) err(`${tag}: edge from ${e.a} to itself`)
    if (!EDGE_KINDS.includes(e.kind)) err(`${tag}: edge ${e.a}–${e.b} has unknown kind "${e.kind}"`)
    if (e.closed !== undefined && !CLOSED.includes(e.closed)) err(`${tag}: edge ${e.a}–${e.b} closed must be one of ${CLOSED.join(', ')}`)
    const key = [e.a, e.b].sort().join('|')
    if (pairs.has(key)) warn(`${tag}: duplicate edge ${e.a}–${e.b}`)
    pairs.add(key)
    const d = Math.hypot(a.x - b.x, a.y - b.y)
    if (!fin(e.length) || Math.abs(e.length - d) > 0.05) err(`${tag}: edge ${e.a}–${e.b} length ${e.length} should be ${d.toFixed(2)} (distance between its nodes)`)
    if (e.kind === 'corridor' && (a.type !== 'corridor' || b.type !== 'corridor')) warn(`${tag}: corridor edge ${e.a}–${e.b} should join two corridor nodes`)
    if (e.kind === 'doorway' && ![a.type, b.type].includes('corridor') && !['space', 'stairs', 'elevator'].some((t) => [a.type, b.type].includes(t))) warn(`${tag}: doorway edge ${e.a}–${e.b} should touch a corridor, space, stairs or elevator node`)
    adj.get(e.a).push({ to: e.b, e }); adj.get(e.b).push({ to: e.a, e })
  }
  for (const n of N.values()) {
    const deg = adj.get(n.id).length
    if (deg === 0) err(`${tag}: node ${n.id} (${n.type}${n.room ? ' ' + n.room : ''}) isn't connected to anything`)
    if (n.type === 'door' && deg < 2) warn(`${tag}: door ${n.id} only connects on one side`)
    if (n.type === 'corridor' && deg === 1 && !adj.get(n.id).some(({ to }) => N.get(to).type === 'corridor')) warn(`${tag}: corridor node ${n.id} hangs off a non-corridor node`)
  }
  // rooms map <-> nodes
  const roomNodes = [...N.values()].filter((n) => n.room && ['room', 'restroom', 'stairs', 'elevator'].includes(n.type))
  for (const [num, r] of Object.entries(g.rooms ?? {})) {
    const n = N.get(r.node)
    if (!n) err(`${tag}: rooms["${num}"] points to missing node ${r.node}`)
    else if (n.room !== num) err(`${tag}: rooms["${num}"] points to ${r.node}, whose room is "${n.room}"`)
    if (r.floor !== F.id) err(`${tag}: rooms["${num}"].floor should be "${F.id}"`)
    if (typeof r.name !== 'string') err(`${tag}: rooms["${num}"].name must be a string ("" if unknown)`)
  }
  for (const n of roomNodes) if (n.type !== 'stairs' && n.type !== 'elevator' && !g.rooms?.[n.room]) err(`${tag}: room ${n.room} (${n.id}) is missing from "rooms"`)
  const poiNodes = new Set((g.pois ?? []).map((p) => p.node))
  for (const n of N.values()) if (['stairs', 'elevator', 'restroom'].includes(n.type) && !poiNodes.has(n.id)) err(`${tag}: ${n.type} ${n.id} is missing from "pois"`)
  for (const p of g.pois ?? []) if (!N.has(p.node)) err(`${tag}: poi ${p.name} points to missing node ${p.node}`)
  // Can every destination be reached from the main hallway network (avoiding closed edges)?
  const comps = components(N, adj, false), main = comps[0] ?? new Set()
  for (const c of comps.slice(1)) {
    const named = [...c].map((id) => N.get(id)).filter((n) => n.room || n.type === 'elevator' || n.type === 'stairs')
    if (!named.length) { warn(`${tag}: ${c.size} stray node(s) not connected to the rest: ${[...c].slice(0, 5).join(', ')}`); continue }
    const viaClosed = components(N, adj, true)[0]
    const locked = named.filter((n) => viaClosed.has(n.id))
    if (locked.length) warn(`${tag}: only reachable through a closed door/hallway: ${locked.map((n) => n.room ?? n.id).join(', ')}`)
    const cut = named.filter((n) => !viaClosed.has(n.id))
    if (cut.length) err(`${tag}: cut off from the rest of the floor: ${cut.map((n) => n.room ?? n.id).join(', ')}`)
  }
  const nInf = [...N.values()].filter((n) => n.inferred).length, nVer = [...N.values()].filter((n) => n.verified).length
  const closed = (g.edges ?? []).filter((e) => e.closed).length, lm = [...N.values()].filter((n) => n.landmark).length
  summary.push(`${tag}: ${N.size} nodes, ${(g.edges ?? []).length} edges, ${Object.keys(g.rooms ?? {}).length} rooms, ${(g.pois ?? []).length} POIs · ${nVer} verified, ${nInf} inferred · ${closed} closed · ${lm} landmarks`)
  void main
}

function components(N, adj, includeClosed) {
  const seen = new Set(), out = []
  for (const id of N.keys()) {
    if (seen.has(id)) continue
    const c = new Set([id]), stack = [id]
    seen.add(id)
    while (stack.length) {
      const u = stack.pop()
      for (const { to, e } of adj.get(u)) if ((includeClosed || !e.closed) && !seen.has(to)) { seen.add(to); c.add(to); stack.push(to) }
    }
    out.push(c)
  }
  return out.sort((a, b) => b.size - a.size)
}

// ---------------------------------------------------------------- plaques
function checkPlaques(P, g, tag) {
  if (!P) return
  if (P.floor !== undefined && String(P.floor) !== g.floors?.[0]) warn(`${tag}: plaques file says floor ${P.floor}`)
  if (!Array.isArray(P.plaques)) { err(`${tag}: plaques file needs a "plaques" array`); return }
  const N = new Map(g.nodes.map((n) => [n.id, n])), seen = new Set()
  for (const p of P.plaques) {
    const t = `${tag} plaque ${p.room}`
    if (seen.has(p.room)) warn(`${t}: listed twice`)
    seen.add(p.room)
    if (!g.rooms?.[p.room]) err(`${t}: room isn't in the graph's "rooms"`)
    if (!FACES[p.faces]) err(`${t}: faces must be N, E, S or W`)
    const d = N.get(p.door)
    if (!d) { err(`${t}: door ${p.door} isn't a node`); continue }
    if (d.type !== 'door') warn(`${t}: ${p.door} is a ${d.type}, not a door`)
    if (Math.hypot(d.x - p.x, d.y - p.y) > 0.05) err(`${t}: x/y should be the door's position (${d.x}, ${d.y})`)
    const f = FACES[p.faces]
    if (f && (!p.stand || Math.hypot(p.stand.x - (p.x + f[0]), p.stand.y - (p.y + f[1])) > 0.05)) err(`${t}: stand should be 1 m from the door in the facing direction (${(p.x + f[0]).toFixed(2)}, ${(p.y + f[1]).toFixed(2)})`)
    if (typeof p.photo !== 'boolean') err(`${t}: photo must be true or false`)
  }
  summary.push(`${tag}: ${P.plaques.length} plaques`)
}

function report() {
  console.log(`Novagator building check: ${dir}`)
  for (const s of summary) console.log('  ' + s)
  for (const w of warnings) console.log('  WARNING ' + w)
  for (const e of errors) console.log('  ERROR   ' + e)
  console.log(errors.length ? `${errors.length} error(s), ${warnings.length} warning(s). Fix the errors.` : `OK · ${warnings.length} warning(s).`)
  process.exit(errors.length ? 1 : 0)
}
