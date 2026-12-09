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
| `NOVAGATOR_NEW_FLOOR_PROMPT.md` | **Paste prompt for a new floor.** Draft map + walkthrough page, then the phone publishes it. Generated. |
| `make_walkthrough_page.py` | Makes the walkthrough page (draft packed into the Start button's link). Pasted into the prompts. |
| `novagator-builder.skill` | **The Claude skill.** Add it to Claude once; after that, any chat where you drop in a floor plan or walkthrough zip knows what to do. Generated. |
| `skill/novagator-builder/` | The same skill, unzipped. Generated. |
| `NOVAGATOR_BUILDER_PROMPT.md` | **The prompt**, for AIs that don't take skills. Send it to Claude (or another AI with a code sandbox) with your files. It works with no other context. Generated, don't edit by hand. |
| `prompt-template.md` | The prompt's source text. Edit this, then run `npm run build-prompt`. |
| `example/` | Part of Drosdick floor 3 (graph + plaques), pasted into the prompt as the worked example. |
| `validate-building.mjs` | Checks a building folder. Pasted into the prompt too, so the AI can run it. |
| `build-prompt.mjs` | Builds the prompt and the skill from the template, example and validator (`npm run build-prompt`). |

## Fastest: paste prompt (new floor → live, no git)

1. New Claude chat. Paste `NOVAGATOR_NEW_FLOOR_PROMPT.md` and attach the floor plan PDF. Send.
2. Claude replies with a **walkthrough page** (draft map + **Start walkthrough** button). Open it on the iPhone and tap the button: the capture app opens with the draft loaded.
3. Tap **Start walking**, walk up to any plaque, then follow the planned route through every hallway with the camera on the plaques (they log themselves); tap **🔒 Locked** at a locked door and the route re-plans. Then Menu → **Finish & publish to Novagator**. The floor is live on the home page.

Published floors are stored in Vercel Blob (`api/`), not in the repo. To make one permanent in the repo, download its files from the Blob store into `src/buildings/<id>/`.
To require a code for publishing, set `NOVAGATOR_PUBLISH_CODE` in the Vercel project's environment variables.

## Steps (in Claude, with the skill added)

All in one chat:

1. **Draft.** Drop in the floor plan PDF: "Make a Novagator for this."
2. **Walk** with https://novagator.vercel.app/capture.html (load the draft zip), then Menu → **Share** → **Claude**, back into the same chat.
3. **Finish.** Claude builds the folder. If that chat can write to the GitHub repo, it commits it and Vercel deploys; otherwise you get a zip to unzip into `src/buildings/` and push.

## Steps (any AI, with the prompt)

1. **Draft (Stage 1).** New chat. Attach `NOVAGATOR_BUILDER_PROMPT.md` (or paste it) and the floor plan PDF(s). You get `<id>-draft.zip` and a picture of the map over the plan. Look at the picture; if something is badly off, say so in the same chat.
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
