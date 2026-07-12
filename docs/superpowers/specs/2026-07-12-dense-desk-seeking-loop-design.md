# Dense-desk seeking loop (2026-07-12)

Redesign of the search so that rummaging IS the game. No leaderboard in this
iteration (explicit user call).

## The problem being fixed

1. **The clue collapsed the search.** 13 hiding spots, but the clue named a
   *category* and each category held only 2–3 `canHide` props. Optimal play was
   "read clue → move those 2–3 props → done": the average hunt resolved in about
   two moves. A lookup, not a search.
2. **The score punished the best system in the game.** The rating ladder topped
   out at `Eagle-eyed ≤2 moves`, and the daily leaderboard literally ranked on
   `score: payload.moves` (`api.ts`). On a desk built as a physics toy, the
   winner was whoever touched it least.
3. **Stacks were impossible by construction.** A held prop was pinned to
   `DESK_TOP + hy` — a fixed desk-plane height — so grabbing anything teleported
   it down to the desk and dragging plowed it *through* everything at desk level.
   You could not lift a book off a pile, carry it over one, or set it down on one.

## 1. Support-aware grab (prerequisite — everything else depends on it)

Held props no longer pin to the desk plane. Each frame, raycast DOWN from the
drag target and take the highest surface beneath the prop; the held prop eases
toward `supportY + hy`.

- **Sample the footprint, not just the centre** (centre + 4 offsets at ±hx/±hz),
  taking the max hit — otherwise a wide prop (books) balances on whatever single
  point the centre ray happened to find.
- Ignore the held body itself and the critter when raycasting.
- **Ease** the height (don't snap) so a prop climbs onto a pile smoothly.
- **Horizontal motion is unchanged** — the bounded kinematic chase stays, so
  shoving neighbours sideways (the chaos) still works. Only the height is new.
- Release → DYNAMIC, as today: it falls and settles onto whatever is beneath.

This buys all three stack affordances: lift off a pile, carry over a pile, place
onto a pile.

## 2. Denser desk with real piles (~17 → ~35 props)

- **Piles are stacks of separate bodies**, not one welded blob: the paper stack
  splits into individual sheets, the book pile into individual books, plus a junk
  tray of small items. You excavate layer by layer.
- Every clue region ends up with **8–12 hiding spots**, not 2.
- **Respect the mobile rule:** keep `|x| <= 6.5`. Depth (z) is free; width is not
  (see CLAUDE.md — a prop off-frame in portrait is an unreachable hiding spot).
- **Build the pile support FIRST and prove a stack rests solid** before dressing
  the desk with 18 more objects. Stacks are the classic physics-engine failure
  case (jitter, sink, explode). Existing mitigations that matter here:
  `restitution 0`, `SplitSolver(GSSolver 20)`, high contact stiffness, and
  per-body sleeping.

## 3. Critter: smaller + camouflaged

- Scale down across tiers (`DIFF`).
- **Camouflage:** tint the critter's material partway toward the colour of the
  prop it's hiding on/behind, so it reads as clutter until looked at directly.
  Requires storing each prop's dominant colour on `Prop`.
- Counter-tools stay: the emissive eye-glints (strongest with the lamp off) and
  the existing hint timer.

## 4. Vaguer clues: regions, not categories

Replace the category clue ("drawn to the one green thing" — which names two
objects) with a **region**: left / centre / right of the desk.

- Same spoiler-proof machinery as today: the region is a fixed species property
  so the daily clue is shared, while the exact spot stays per-player random and
  weighted toward that region.
- Narrows the field to a neighbourhood (~10 props) instead of a pair.
- Categories may remain for flavour (blurbs) but no longer drive the search.

## 5. Scoring — personal only, NO leaderboard

- **Remove the leaderboard.** Stop writing the `day:*` sorted set; drop the
  "you beat X% of today's hunters" line from the journal. Server endpoints stay
  in place (harmless; easy to re-enable in a later iteration).
- With no ranking, nothing pushes the player to touch the desk as little as
  possible — density is free to be the point.
- Keep: time, moves as a flavour stat, personal best, streak, Dex.
- **Retune the rating titles** for the new move counts (a dense desk means many
  more moves; `Eagle-eyed ≤2` would become unreachable and `Demolition crew`
  universal).

## 6. Lives

On a crowded desk with real stacks, props will tumble off the edge far more
often. 3 hearts will evaporate through no fault of the player. Soften: raise the
count and/or only penalise larger props. Hearts stay a feature (they are
intentional — see CLAUDE.md).

## Risks

- **Stack instability** — mitigated by building/proving the pile first.
- **Perf**: ~35 dynamic bodies on a phone in Reddit's webview is untested.
- **Difficulty overshoot**: smaller + camouflaged + vaguer clue + more clutter all
  push the same direction at once. Verify a fresh hunt is still winnable, and be
  ready to walk back the camouflage strength or clue vagueness first.

## Verification

- A pile rests solid (no jitter/sink/explode) and can be excavated layer by layer.
- A held prop can be lifted off a pile, carried over another prop, and set down
  on top of a pile.
- Toppled props still stay toppled; props still settle to rest at hunt start.
- A fresh hunt: critter hidden, findable, catchable end-to-end.
- Every prop still projects on-screen in portrait (`|ndc.x| < 1`).
- `npm run type-check`, `npx eslint src --ext .ts`, `npm run build`.
