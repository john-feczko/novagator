# Building kit: how a new building gets into Novagator

Two inputs from you, the floor plan and one walk through the building. The AI does the mapping.

```
floor plan ──► AI + builder prompt ──► draft zip ──► capture app on the iPhone (walk it) ──► walkthrough zip
                    (Stage 1)                                                                     │
                                                                                                  ▼
            the app ◄── push ◄── src/buildings/<id>/ ◄── building zip ◄── AI + builder prompt (Stage 2)
```

## Files here

| File | What it is |
|---|---|
| `NOVAGATOR_BUILDER_PROMPT.md` | **The prompt.** Send it to Claude (or another AI with a code sandbox) with your files. It works with no other context. Generated, don't edit by hand. |
| `prompt-template.md` | The prompt's source text. Edit this, then run `npm run build-prompt`. |
| `example/` | Part of Drosdick floor 3 (graph + plaques), pasted into the prompt as the worked example. |
| `validate-building.mjs` | Checks a building folder. Pasted into the prompt too, so the AI can run it. |
| `build-prompt.mjs` | Puts the three files above together into the prompt. |

## Steps

1. **Draft (Stage 1).** New chat with Claude. Attach `NOVAGATOR_BUILDER_PROMPT.md` (or paste it) and the floor plan PDF(s). You get `<id>-draft.zip` and a picture of the map over the plan. Look at the picture; if something is badly off, say so in the same chat.
2. **Walk.** On the iPhone, open https://novagator.vercel.app/capture.html → **Choose draft files** → the draft zip. Turn on the camera (it also turns on step counting). Then:
   - Tap a point and press **I'm here** at every junction, bend and stair you reach.
   - Locked door or no way through → tap the point and set that connection to **Locked / No access / Staff**.
   - **Plaque** on each room: check the arrow and take the photo straight on.
   - **Landmark** at turns: "the trophy case", "the vending machines".
   - **Not here**, **Wrong number/name**, or tap an empty spot to pin something missing.
   - It saves as you go, so you can close Safari and come back.
   - Menu → **Export zip for the AI**.
3. **Finalize (Stage 2).** New chat. Attach the prompt, the walkthrough zip and the floor plan. You get `<id>.zip`.
4. **Add it.** Unzip into `src/buildings/` (you get `src/buildings/<id>/building.json`), then run `npm test` and `npm run dev` and try some routes. Commit, push, and Vercel deploys it. The building appears on the home page.
5. **More floors:** walk them and repeat step 3, attaching the current `<id>` folder zip too so the AI adds to it.

## Changing the format

The prompt, the validator and the app all have to agree. If you add a field:
1. `src/graph/types.ts` (and whatever reads it),
2. `kit/validate-building.mjs`,
3. `kit/prompt-template.md`, then `npm run build-prompt`,
4. the capture app (`src/capture/`) if the walk should record it.
