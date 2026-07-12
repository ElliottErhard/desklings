# Night-desk look pass (2026-07-12)

Polish-only pass, 3 days before the Jul 15 deadline. No new systems, no gameplay
rules changed. Goal: the desk should look like a *deliberately lit late-night
desk*, not a dim room, and the frame should be full of props instead of empty
desk slab.

Hearts/lives stay exactly as they are (they are an intentional feature — an
earlier note in CLAUDE.md wrongly claimed they were removed; `loseLife()` is
live).

## 1. Camera — closer + lower

`camBasePos` `(0, 9.0, 11.4)` → `(0, 5.8, 8.4)`; `camBaseLook` `(0, -0.3, -0.3)`
→ `(0, 0.55, -1.3)`. The desk surface then runs edge-to-edge and the dead
foreground/floor band leaves the frame.

- `resize()` (the portrait pull-back) must be rebased on the new numbers.
- The parallax multipliers in `update()` must come DOWN (a closer camera turns
  the same roam into a much larger angular sweep, which would let the player
  peek behind cover and break the rummage): `1.8→1.1`, `0.7→0.5`, `3.4→2.0`,
  `2.0→1.3`.
- Side effect to watch: a lower angle means tall props occlude MORE, so hiding
  gets harder. Compensate via `DIFF` / hint timing only if a fresh hunt proves
  unfair — do not pre-emptively nerf.

## 2. Lighting — three sources, no fake sun

The `DirectionalLight(0xfff2dd, 2.1)` currently acts as a sun from above-right;
it is what flattens night into murk. Restructure:

- **Lamp is the hero.** Its `PointLight` gets brighter with a longer reach so it
  throws a real warm pool across the right of the desk.
- **The key light becomes the lamp's shadow-caster**, not a sun: repositioned to
  the lamp's side, recolored warm, lowered in intensity. This gives correctly
  *directed* warm shadows falling away from the lamp without paying for a
  point-light cube shadow map (which would be a mobile perf risk).
- **Cool counter-color:** the monitor's existing cool `PointLight` and the
  window moonlight stay, and become the visible cool side of the contrast.
- **Hemi/fill drop near zero**, with a warm ground bounce so shadowed props read
  as dark-warm rather than crushing to black.
- Bloom strength/threshold nudged so the bulb and screen actually glow against
  the darker room; exposure trimmed.
- Lamp-off (`lightLevel → 0`) must now go properly dark: the key's floor term
  drops so only moon + screen remain. This makes the light-switch interaction
  and the `dark` clue meaningful.

## 3. Palette — a story instead of a scatter

In `palette.ts` (cheap to re-roll):

- Desk wood desaturated + darkened (it is currently the loudest object in frame).
- Outliers pulled into a set that sits comfortably under warm lamplight: the
  cyan bottle → muted teal, the powder-blue tissue box → cream, the primary
  books → muted, terracotta pot warmed down.
- Background/fog darkened to sell the black room.

## 4. Scene craft

- Keyboard shrunk slightly.
- **Papers un-clip from the keyboard**: at `papers z=-0.3 (hz 1.0)` and
  `keyboard z=1.4 (hz 0.75)` the two footprints overlap by a ~0.05 sliver, so
  physics shoves them apart on step 1 and it reads as clipping. Move the papers
  back to clear it.
- Mug moved so it no longer starts interpenetrating the papers.
- Props read as zones: work (center), drink/warm (right, under the lamp),
  books/stationery (left).

## Constraints

- Every clue Category (`dark`/`warm`/`paper`/`green`/`tech`) must keep ≥1
  `canHide` prop, or that clue becomes unsolvable.
- Physics half-extents (`userData.phys`) must be updated alongside any visual
  rescale.
- Props must still settle stable (no explosion/buzz on step 1).

## Verification

- Renders at desktop and portrait.
- A fresh hunt: critter genuinely hidden at start, and findable by rummaging.
- Props settle to rest.
- `npm run type-check`, `npx eslint src --ext .ts`, `npm run build`.
