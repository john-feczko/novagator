# Buildings

Each folder here is one building. The app finds them on its own: add a folder, and it shows up on the home page.

```
src/buildings/
  registry.ts                 loads the folders (no need to edit it)
  <id>/                       one per building; id = lowercase-with-dashes, used in URLs (?b=<id>)
    building.json             manifest: name, floors, status, notes
    floor<F>.graph.json       navigation graph for floor F
    floor<F>.plaques.json     optional: room-number plaques for camera scanning
```

`drosdick/` is the building done by hand, and the worked example for the rest.

## What's in each file

**building.json**: `id`, `name`, `campus`, `status` (`draft` → `walked` → `beta` → `live`), `updated`, `defaultFloor`, `floors` (each with `id`, `label`, `graph`, optional `plaques`), `planNorthDeg` (compass heading of "up" on the plan, or null), `devPlan` (file name pattern for the private floor plan underlay used by `npm run dev`, or null), `notes`.

**floor<F>.graph.json**: the `NavGraph` in `src/graph/types.ts`. Nodes are hallway points, doors, rooms, restrooms, spaces, stairs and elevators, in meters. Edges join them. Fields added for walked buildings: `edge.closed` (`locked` / `no-access` / `staff-only`, which routing skips), `node.landmark` (used in directions: "turn left by the trophy case"), `node.verified`.

**floor<F>.plaques.json**: where each room-number plaque hangs and which way it faces, which is how a scan tells the app where you're standing.

The full rules for all three live in `kit/NOVAGATOR_BUILDER_PROMPT.md`, so the AI that builds a building and the app read the same spec.

## Adding a building

See `kit/README.md`. In short: floor plan + builder prompt → AI draft → walk it with `/capture.html` → walkthrough zip + builder prompt → AI → unzip the folder here → `npm test` → push.

## Checking

```bash
npm run validate-building -- src/buildings/<id>   # one building
npm test                                          # all tests, and every building
```
