// Turn a walkthrough into a finished floor, on the phone, with no AI.
//
// Applies what was logged on site to the draft graph (the same rules the
// builder prompt's Stage 2 describes), works out plaque positions, checks the
// map's scale against counted steps and the plan's north against the compass,
// and returns the files for the building folder plus a plain-language report.
// Anything that needs judgment (free-text notes, photos) is listed in the
// report and left for a person or the AI to apply later.
import type { GraphEdge, GraphNode, NavGraph } from '../graph/types.ts'
import type { BuildingManifest } from '../buildings/registry.ts'
import type { PlaqueInfo } from '../locate/plaques.ts'
import type { Ev, Facing, Session } from './store.ts'

export interface Finalized {
  manifest: BuildingManifest
  floorId: string
  graphFile: string
  graph: NavGraph
  plaquesFile: string | null
  plaques: PlaqueInfo[]
  report: string[]   // what changed, in plain words
  problems: string[] // things that block or that someone should look at
}

const FACE: Record<Facing, [number, number]> = { N: [0, 1], E: [1, 0], S: [0, -1], W: [-1, 0] }
const r2 = (v: number) => Math.round(v * 100) / 100
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)

export function finalize(s: Session, today: string): Finalized {
  const g: NavGraph = structuredClone(s.graph)
  const F = s.floor
  const report: string[] = [], problems: string[] = []
  const N = new Map(g.nodes.map((n) => [n.id, n]))
  const removed = new Set<string>()
  const ekey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)
  const edgeOf = (a: string, b: string) => g.edges.find((e) => ekey(e.a, e.b) === ekey(a, b))
  const neighbors = (id: string) => g.edges.filter((e) => e.a === id || e.b === id).map((e) => ({ e, o: N.get(e.a === id ? e.b : e.a)! }))
  const counter: Record<string, number> = {}
  const newId = (p: string) => {
    if (counter[p] === undefined) counter[p] = Math.max(0, ...g.nodes.filter((n) => n.id.startsWith(`${F}-${p}`)).map((n) => Number(n.id.slice(F.length + 2)) || 0))
    return `${F}-${p}${String(++counter[p]).padStart(3, '0')}`
  }
  const addNode = (n: Omit<GraphNode, 'floor'>) => { const m = { ...n, floor: F, x: r2(n.x), y: r2(n.y) } as GraphNode; g.nodes.push(m); N.set(m.id, m); return m }
  const addEdge = (a: GraphNode, b: GraphNode, kind: GraphEdge['kind'], extra: Partial<GraphEdge> = {}) => {
    if (a.id === b.id || edgeOf(a.id, b.id)) return
    g.edges.push({ a: a.id, b: b.id, length: r2(dist(a, b)), kind, ...extra })
  }
  const nearest = (p: { x: number; y: number }, types: GraphNode['type'][], max = Infinity) => {
    let best: GraphNode | null = null, bd = max
    for (const n of N.values()) if (types.includes(n.type) && !removed.has(n.id)) { const d = dist(n, p); if (d < bd) { bd = d; best = n } }
    return best
  }
  const live = (id: string | null | undefined) => (id && !removed.has(id) ? N.get(id) ?? null : null)
  const count: Record<string, number> = {}
  const plaqueEvs = new Map<string, Extract<Ev, { type: 'plaque' }>>()

  for (const e of s.events) {
    count[e.type] = (count[e.type] ?? 0) + 1
    switch (e.type) {
      case 'checkin': { const n = live(e.node); if (n) { delete n.inferred; n.verified = today } break }
      case 'missing': {
        const n = live(e.node)
        if (!n) break
        const corr = neighbors(n.id).filter(({ o }) => o.type === 'corridor').map(({ o }) => o)
        g.edges = g.edges.filter((x) => x.a !== n.id && x.b !== n.id)
        if (n.type === 'corridor' && corr.length === 2) addEdge(corr[0], corr[1], 'corridor') // keep the hallway continuous
        removed.add(n.id)
        if (e.note) problems.push(`${label(n)} was marked "not here": ${e.note}`)
        break
      }
      case 'closed': {
        const ed = edgeOf(e.a, e.b)
        if (!ed) break
        if (e.status === 'open') { delete ed.closed; delete ed.note } else { ed.closed = e.status; if (e.note) ed.note = e.note }
        break
      }
      case 'rename': { const n = live(e.node); if (n) { if (e.room) { if (n.type === 'door') n.rooms = [e.room]; else n.room = e.room } if (e.name) n.name = e.name } break }
      case 'landmark': { const n = live(e.node); if (n) n.landmark = e.text.replace(/^by\s+/i, '').trim() || undefined; break }
      case 'connect': {
        const a = live(e.a), b = live(e.b)
        if (a && b) addEdge(a, b, e.kind === 'doorway' && a.type !== 'door' && b.type !== 'door' ? 'corridor' : e.kind)
        break
      }
      case 'plaque': {
        plaqueEvs.set(e.room, e)
        for (const id of [e.node, e.door]) { const n = live(id); if (n) { delete n.inferred; n.verified = today } } // seen on site
        break
      }
      case 'walked': for (const id of e.nodes) { const n = live(id); if (n) { delete n.inferred; n.verified = today } } break
      case 'add': applyAdd(e); break
      case 'photo': break
      case 'note': if (e.note) problems.push(`Note${e.node && N.get(e.node) ? ` at ${label(N.get(e.node)!)}` : ''}: ${e.note}`); break
    }
  }

  function applyAdd(e: Extract<Ev, { type: 'add' }>) {
    const p = { x: e.x, y: e.y }
    const num = e.label.match(/\b([A-Z]?\d{2,4}[A-Z]?)\b/i)?.[1]?.toUpperCase()
    const hall = nearest(p, ['corridor'])
    if (e.kind === 'landmark') {
      const c = nearest(p, ['corridor'], 5)
      if (c && e.label) c.landmark = e.label.replace(/^by\s+/i, '')
      else problems.push(`Landmark "${e.label}" wasn't near a hallway point, so it was skipped`)
      return
    }
    if (e.kind === 'hallway') {
      const c = addNode({ id: newId('C'), x: p.x, y: p.y, type: 'corridor', inferred: true })
      if (hall) addEdge(c, hall, 'corridor')
      problems.push(`New hallway point ${c.id} (${e.label || 'no label'}) is joined to its nearest neighbor only. Check it in the editor.`)
      return
    }
    if (e.kind === 'door') {
      const d = addNode({ id: newId('D'), x: p.x, y: p.y, type: 'door', inferred: true, ...(num ? { rooms: [num] } : {}) })
      if (hall) addEdge(d, hall, 'doorway')
      const room = (num && [...N.values()].find((n) => n.room === num && !removed.has(n.id))) || nearest(p, ['room', 'restroom', 'space'], 8)
      if (room) addEdge(d, room, 'room')
      return
    }
    if (e.kind === 'other') { problems.push(`Pinned "${e.label || 'something'}" (other) wasn't added. Add it in the editor if it matters.`); return }
    // room / restroom / stairs / elevator: a node at the pin, reached through a door
    const type = e.kind as GraphNode['type']
    const prefix = type === 'stairs' ? 'S' : type === 'elevator' ? 'E' : 'R'
    const n = addNode({ id: newId(prefix), x: p.x, y: p.y, type, inferred: true, room: num ?? (type === 'restroom' ? `${F}RR${(count.add ?? 1)}` : type === 'room' ? undefined : `${F}${prefix}${count.add ?? 1}`), name: e.label || undefined })
    if (type === 'room' && !n.room) problems.push(`Pinned room "${e.label}" has no number; give it one in the editor`)
    let d = nearest(p, ['door'], 4)
    if (!d && hall) {
      const k = Math.min(1, dist(p, hall)) / (dist(p, hall) || 1)
      d = addNode({ id: newId('D'), x: hall.x + (p.x - hall.x) * k, y: hall.y + (p.y - hall.y) * k, type: 'door', inferred: true })
      addEdge(d, hall, 'doorway')
    }
    if (d) addEdge(d, n, type === 'room' || type === 'restroom' ? 'room' : 'doorway', type === 'stairs' ? { stairs: true } : {})
  }

  g.nodes = g.nodes.filter((n) => !removed.has(n.id))

  // ---- scale check from steps
  const checkins = s.events.filter((e): e is Extract<Ev, { type: 'checkin' }> => e.type === 'checkin')
  const pairs: { ratio: number; from: string; to: string; walked: number; mapped: number }[] = []
  for (const c of checkins) {
    if (!c.from || c.steps === null || c.steps < 10 || !N.has(c.from) || !N.has(c.node) || removed.has(c.from) || removed.has(c.node)) continue
    const path = shortest(g, c.from, c.node)
    if (!path || path.length < 3) continue
    const walked = c.steps * s.stride
    pairs.push({ ratio: walked / path.length, from: c.from, to: c.node, walked, mapped: path.length })
  }
  if (pairs.length) {
    const ratios = pairs.map((p) => p.ratio).sort((a, b) => a - b)
    const med = ratios[Math.floor(ratios.length / 2)]
    const sameSide = ratios.filter((r) => (r > 1) === (med > 1)).length / ratios.length
    if (pairs.length >= 5 && Math.abs(med - 1) > 0.08 && sameSide >= 0.7) {
      for (const n of g.nodes) { n.x = r2(n.x * med); n.y = r2(n.y * med) }
      report.push(`Scale: the walk says the map was ${Math.round(Math.abs(med - 1) * 100)}% too ${med > 1 ? 'small' : 'big'} (${pairs.length} stretches), so the map was rescaled.`)
    } else report.push(`Scale: ${pairs.length} walked stretch${pairs.length === 1 ? '' : 'es'} agree with the map to within ${Math.round(Math.abs(med - 1) * 100)}%${pairs.length < 5 ? ' (too few to rescale)' : ''}.`)
    for (const p of pairs) if (Math.abs(p.ratio - med) / med > 0.3) problems.push(`Between ${p.from} and ${p.to} you walked about ${Math.round(p.walked)} m but the map says ${Math.round(p.mapped)} m. A shortcut may be missing or a point may be wrong.`)
  } else report.push('Scale: not checked (step counting was off or there were no long stretches between check-ins).')

  // ---- plan north from compass headings along straight stretches
  let planNorth: number | null = null
  const offs: number[] = []
  for (const c of checkins) {
    if (!c.from || c.walkHeading === null || !N.has(c.from) || !N.has(c.node)) continue
    const path = shortest(g, c.from, c.node)
    if (!path || path.length < 8 || !straight(path.nodes.map((id) => N.get(id)!))) continue
    const a = N.get(c.from)!, b = N.get(c.node)!
    const bearing = (Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI
    offs.push((((c.walkHeading - bearing) % 360) + 360) % 360)
  }
  if (offs.length >= 3) {
    const sx = offs.reduce((t, o) => t + Math.sin((o * Math.PI) / 180), 0) / offs.length
    const cx = offs.reduce((t, o) => t + Math.cos((o * Math.PI) / 180), 0) / offs.length
    const spread = (Math.sqrt(-2 * Math.log(Math.max(1e-9, Math.hypot(sx, cx)))) * 180) / Math.PI
    if (spread < 20) { planNorth = Math.round((((Math.atan2(sx, cx) * 180) / Math.PI + 360) % 360) * 10) / 10; report.push(`Compass: "up" on the plan points ${planNorth}° from north (${offs.length} straight stretches).`) }
    else report.push(`Compass: readings disagreed by about ${Math.round(spread)}°, so north wasn't set. The app will learn it from plaque scans.`)
  }

  // ---- recompute lengths, rooms, pois
  for (const e of g.edges) { const a = N.get(e.a)!, b = N.get(e.b)!; e.length = r2(dist(a, b)) }
  g.rooms = {}
  for (const n of g.nodes) if ((n.type === 'room' || n.type === 'restroom') && n.room) g.rooms[n.room] = { node: n.id, name: n.name ?? '', floor: F }
  g.pois = g.nodes.filter((n) => n.type === 'stairs' || n.type === 'elevator' || n.type === 'restroom').map((n) => ({ node: n.id, type: n.type as 'stairs' | 'elevator' | 'restroom', name: n.name ?? n.type }))
  g.generated = today
  g.todo = [...(g.todo ?? []).filter((t) => !/check|walk/i.test(t)), ...problems.map((p) => p.slice(0, 200))]

  // ---- plaques
  const plaques: PlaqueInfo[] = []
  for (const [room, e] of plaqueEvs) {
    const roomNode = live(e.node) ?? [...N.values()].find((n) => n.room === room && !removed.has(n.id))
    if (roomNode && roomNode.type !== 'room' && roomNode.type !== 'restroom') continue // elevator/stair signs: position fixes only
    let door = live(e.door)
    if (!door || door.type !== 'door') {
      const doors = roomNode ? neighbors(roomNode.id).map(({ o }) => o).filter((o) => o.type === 'door') : []
      door = doors.find((d) => neighbors(d.id).some(({ o, e: ed }) => ed.kind === 'doorway' && dirOf(d, o) === e.faces)) ?? doors[0] ?? null
    }
    if (!door) { problems.push(`Plaque ${room}: couldn't find its door, so it was skipped`); continue }
    if (!g.rooms[room]) problems.push(`Plaque ${room} isn't a room on the map. Add or rename the room, then log it again.`)
    const [fx, fy] = FACE[e.faces]
    plaques.push({ room, faces: e.faces, door: door.id, x: door.x, y: door.y, stand: { x: r2(door.x + fx), y: r2(door.y + fy) }, photo: !!e.photo } as PlaqueInfo)
  }

  // ---- reachability
  const unreachable = reachCheck(g)
  if (unreachable.length) problems.push(`Can't be reached from the main hallways: ${unreachable.slice(0, 12).join(', ')}${unreachable.length > 12 ? '…' : ''}`)

  // ---- manifest
  const base = (s.manifest ?? {}) as Partial<BuildingManifest>
  const graphFile = s.graphFile
  const plaquesFile = plaques.length ? graphFile.replace('.graph.json', '.plaques.json') : null
  const floors = [...(base.floors ?? []).filter((f) => f.id !== F), { id: F, label: `Floor ${F}`, graph: graphFile, ...(plaquesFile ? { plaques: plaquesFile } : {}) }]
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
  const manifest: BuildingManifest = {
    id: s.building.id, name: s.building.name, campus: s.building.campus ?? base.campus,
    status: base.status === 'beta' || base.status === 'live' ? base.status : 'walked',
    updated: today, defaultFloor: base.defaultFloor && floors.some((f) => f.id === base.defaultFloor) ? base.defaultFloor : F,
    floors, planNorthDeg: planNorth ?? base.planNorthDeg ?? null, devPlan: base.devPlan ?? null,
    notes: [base.notes, `Floor ${F} walked ${today}${s.walker ? ` by ${s.walker}` : ''}.`].filter(Boolean).join(' '),
  }

  const tv = s.graph.nodes.filter((n) => n.type !== 'room' && n.type !== 'space').length
  const verified = g.nodes.filter((n) => n.verified === today).length
  report.unshift(
    `${verified} of ${tv} points checked on site, ${count.closed ?? 0} doors/hallways marked closed, ${plaques.length} plaques, ${g.nodes.filter((n) => n.landmark).length} landmarks.`,
    ...(removed.size ? [`Removed ${removed.size} point${removed.size === 1 ? '' : 's'} that weren't really there.`] : []),
    ...(count.add ? [`Added ${count.add} thing${count.add === 1 ? '' : 's'} the draft missed.`] : []),
  )
  return { manifest, floorId: F, graphFile, graph: g, plaquesFile, plaques, report, problems }
}

function label(n: GraphNode) { return n.room ? `Room ${n.room}` : n.name ?? `${n.type} ${n.id}` }
function dirOf(d: GraphNode, c: GraphNode): Facing { const dx = c.x - d.x, dy = c.y - d.y; return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'E' : 'W') : dy > 0 ? 'N' : 'S' }

/** Shortest open path (Dijkstra); null if none. */
export function shortest(g: NavGraph, from: string, to: string): { length: number; nodes: string[] } | null {
  const adj = new Map<string, { to: string; w: number }[]>()
  for (const e of g.edges) {
    if (e.closed) continue
    ;(adj.get(e.a) ?? adj.set(e.a, []).get(e.a)!).push({ to: e.b, w: e.length })
    ;(adj.get(e.b) ?? adj.set(e.b, []).get(e.b)!).push({ to: e.a, w: e.length })
  }
  const d = new Map([[from, 0]]), prev = new Map<string, string>(), done = new Set<string>()
  while (true) {
    let u: string | null = null, best = Infinity
    for (const [k, v] of d) if (!done.has(k) && v < best) { best = v; u = k }
    if (u === null) return null
    if (u === to) break
    done.add(u)
    for (const { to: v, w } of adj.get(u) ?? []) if (best + w < (d.get(v) ?? Infinity)) { d.set(v, best + w); prev.set(v, u) }
  }
  const nodes = [to]
  while (nodes[0] !== from) nodes.unshift(prev.get(nodes[0])!)
  return { length: d.get(to)!, nodes }
}

function straight(pts: GraphNode[]) {
  for (let i = 1; i < pts.length - 1; i++) {
    const a1 = Math.atan2(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y), a2 = Math.atan2(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y)
    let t = Math.abs(a2 - a1) * 180 / Math.PI
    if (t > 180) t = 360 - t
    if (t > 20) return false
  }
  return true
}

function reachCheck(g: NavGraph): string[] {
  const adj = new Map<string, string[]>()
  for (const e of g.edges) { if (e.closed) continue; (adj.get(e.a) ?? adj.set(e.a, []).get(e.a)!).push(e.b); (adj.get(e.b) ?? adj.set(e.b, []).get(e.b)!).push(e.a) }
  const comps: Set<string>[] = [], seen = new Set<string>()
  for (const n of g.nodes) {
    if (seen.has(n.id)) continue
    const c = new Set([n.id]), st = [n.id]; seen.add(n.id)
    while (st.length) for (const v of adj.get(st.pop()!) ?? []) if (!seen.has(v)) { seen.add(v); c.add(v); st.push(v) }
    comps.push(c)
  }
  comps.sort((a, b) => b.size - a.size)
  const lockedOk = new Set<string>() // reachable only through a closed door is fine
  const all = new Map<string, string[]>()
  for (const e of g.edges) { (all.get(e.a) ?? all.set(e.a, []).get(e.a)!).push(e.b); (all.get(e.b) ?? all.set(e.b, []).get(e.b)!).push(e.a) }
  const st = [...(comps[0] ?? [])]; st.forEach((x) => lockedOk.add(x))
  while (st.length) for (const v of all.get(st.pop()!) ?? []) if (!lockedOk.has(v)) { lockedOk.add(v); st.push(v) }
  return g.nodes.filter((n) => n.room && !lockedOk.has(n.id)).map((n) => n.room!)
}
