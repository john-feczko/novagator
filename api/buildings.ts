// GET /api/buildings: buildings published from the capture app.
import { json, storedBuildings } from './_blob.js'

export async function GET() {
  try {
    return json(await storedBuildings(), 200, { 'cache-control': 'public, s-maxage=10' })
  } catch (e) {
    return json({ error: (e as Error).message }, 500)
  }
}
