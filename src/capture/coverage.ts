// A walking route that covers every hallway on the floor, for the walkthrough.
//
// Walking every hallway once means passing every door and plaque. Finding the
// shortest such walk exactly (the "route inspection" problem) isn't worth it
// here; a greedy walk is close enough and easy to redo whenever something
// changes: keep going straight down unwalked hallway if you can, otherwise take
// the shortest way to the nearest unwalked hallway. Re-planned after every
// plaque fix and every "Locked".
import type { GraphNode, NavGraph } from '../graph/types.ts'

export const ekey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

export interface Plan {
  path: string[]          // node ids, starting where you are
  length: number          // meters
  unreachable: number     // hallway stretches that can't be reached from here (closed off)
}

/** Plan a walk from `start` over every hallway edge not in `done`, never using `closed` edges. */
export function planCoverage(g: NavGraph, start: string, done: Set<string>, closed: Set<string>): Plan {
  const N = new Map(g.nodes.map((n) => [n.id, n]))
  const adj = new Map<string, { to: string; len: number }[]>()
  const todo = new Set<string>()
  for (const e of g.edges) {
    if (e.kind !== 'corridor' || e.closed || closed.has(ekey(e.a, e.b))) continue
    ;(adj.get(e.a) ?? adj.set(e.a, []).get(e.a)!).push({ to: e.b, len: e.length })
    ;(adj.get(e.b) ?? adj.set(e.b, []).get(e.b)!).push({ to: e.a, len: e.length })
    if (!done.has(ekey(e.a, e.b))) todo.add(ekey(e.a, e.b))
  }
  const totalTodo = todo.size
  // If you're at a door or room, step out to the nearest hallway point first.
  let cur = start
  const path = [start]
  let length = 0
  if (!adj.has(cur)) {
    const s = N.get(cur)
    const near = s ? [...adj.keys()].map((id) => N.get(id)!).sort((a, b) => d(a, s) - d(b, s))[0] : undefined
    if (!near) return { path, length: 0, unreachable: totalTodo }
    length += d(near, s!); cur = near.id; path.push(cur)
  }
  let heading: number | null = null
  while (todo.size) {
    // 1. An unwalked hallway right here: take the one that turns least.
    const here = (adj.get(cur) ?? []).filter((x) => todo.has(ekey(cur, x.to)))
    if (here.length) {
      const c = N.get(cur)!
      const turn = (x: { to: string }) => (heading === null ? 0 : Math.abs(angleDiff(bearing(c, N.get(x.to)!), heading)))
      const next = here.sort((a, b) => turn(a) - turn(b))[0]
      todo.delete(ekey(cur, next.to))
      heading = bearing(c, N.get(next.to)!)
      length += next.len; cur = next.to; path.push(cur)
      continue
    }
    // 2. Otherwise go to the nearest point that has an unwalked hallway.
    const way = nearestWith(cur, adj, (id) => (adj.get(id) ?? []).some((x) => todo.has(ekey(id, x.to))))
    if (!way) break
    for (let i = 1; i < way.nodes.length; i++) {
      todo.delete(ekey(way.nodes[i - 1], way.nodes[i])) // walking it covers it too
      path.push(way.nodes[i])
    }
    if (way.nodes.length > 1) heading = bearing(N.get(way.nodes[way.nodes.length - 2])!, N.get(way.nodes[way.nodes.length - 1])!)
    length += way.length; cur = way.nodes[way.nodes.length - 1]
  }
  return { path, length, unreachable: todo.size }
}

function nearestWith(from: string, adj: Map<string, { to: string; len: number }[]>, ok: (id: string) => boolean) {
  const dist = new Map([[from, 0]]), prev = new Map<string, string>(), done = new Set<string>()
  while (true) {
    let u: string | null = null, best = Infinity
    for (const [k, v] of dist) if (!done.has(k) && v < best) { best = v; u = k }
    if (u === null) return null
    if (u !== from && ok(u)) {
      const nodes = [u]
      while (nodes[0] !== from) nodes.unshift(prev.get(nodes[0])!)
      return { nodes, length: best }
    }
    done.add(u)
    for (const { to, len } of adj.get(u) ?? []) if (best + len < (dist.get(to) ?? Infinity)) { dist.set(to, best + len); prev.set(to, u) }
  }
}

const d = (a: GraphNode, b: GraphNode) => Math.hypot(a.x - b.x, a.y - b.y)
const bearing = (a: GraphNode, b: GraphNode) => (Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI
const angleDiff = (a: number, b: number) => ((a - b + 540) % 360) - 180

export interface NextStep { text: string; to: string; meters: number }

/** The next instruction along a planned path: walk straight to the next turn,
 *  then say which way to turn. Rooms passed on the way are named so you can
 *  tell you're on track. */
export function nextStep(g: NavGraph, path: string[]): NextStep | null {
  if (path.length < 2) return null
  const N = new Map(g.nodes.map((n) => [n.id, n]))
  const P = path.map((id) => N.get(id)!)
  let i = 1, meters = d(P[0], P[1])
  // Keep going while the hallway runs on the same way. Jogs in the first
  // few meters (stepping out of a doorway) don't count as turns.
  while (i < P.length - 1 && (meters < 3 || Math.abs(angleDiff(bearing(P[i], P[i + 1]), bearing(P[i - 1], P[i]))) < 30)) { meters += d(P[i], P[i + 1]); i++ }
  const ft = Math.max(5, Math.round((meters * 3.281) / 5) * 5)
  const end = P[i]
  // A room by the end of this stretch, to aim for.
  const doorRooms = g.edges.filter((e) => e.kind === 'doorway' && (e.a === end.id || e.b === end.id))
    .map((e) => N.get(e.a === end.id ? e.b : e.a)!).flatMap((dn) => dn.rooms ?? g.edges.filter((e) => e.kind === 'room' && (e.a === dn.id || e.b === dn.id)).map((e) => N.get(e.a === dn.id ? e.b : e.a)!.room).filter((r): r is string => !!r))
  const by = doorRooms.length ? ` to Room ${doorRooms[0]}` : ''
  if (i === P.length - 1) return { text: `Walk ${ft} ft${by}. That's the last hallway.`, to: end.id, meters }
  const t = angleDiff(bearing(P[i], P[i + 1]), bearing(P[i - 1], P[i]))
  const turn = Math.abs(t) > 150 ? 'turn around' : t > 0 ? (t > 60 ? 'turn right' : 'bear right') : t < -60 ? 'turn left' : 'bear left'
  return { text: `Walk ${ft} ft${by}, then ${turn}.`, to: end.id, meters }
}
