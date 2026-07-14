# Desklings

A cozy hidden-critter game for Reddit's **Games with a Hook** hackathon (Devpost,
deadline **Jul 15 2026**). Built on the official Reddit Devvit Web template, but
the game is **three.js** (real 3D), not Phaser.

## Daily-post + polish pass (2026-07-13) — spec in docs/superpowers/specs/
Twelve changes; the load-bearing rules each landed with are in their own sections below.
The headlines:
- **The post is a DOOR, not a snapshot.** A `scheduler` cron (`0 0 * * *` in devvit.json →
  `/internal/scheduler/daily-post`) posts a fresh hunt daily, but **every post, old or new,
  opens TODAY's trio** — the game seeds off the current UTC date, never off the post. So
  there is no per-post state, no archive, and no stale post in the feed pointing at a day
  that's over. `posted:{day}` in Redis guards against a double-fired task spamming the sub.
- **"Come back tomorrow" is banned copy.** The reset is UTC midnight — 7pm CDT — so
  "tomorrow" is wrong for most of the player's day. Every screen counts down to the real
  reset instead (`msUntilNextDay` → `untilReset()` in ui.ts, re-rendered once a second by a
  single shared `countdown()` timer that every screen change cancels).
- **The clocks are 120 / 90 / 60** (Common/Rare/Legendary) and the size ramp is UNCHANGED
  (0.46 / 0.40 / 0.34). The user chose the full difficulty stack deliberately, knowing a
  60-second one-shot Legendary with no hint means most players never fill that row. **If
  playtesting says it's too brutal, raise `Legendary.scale` before you touch the clock.**
- **The hint pin is GONE** and must not come back as an anti-frustration feature. See the
  countdown section.
- **The boot gate.** `#intro` used to ship visible with empty markup, so the first moment of
  every session showed dead, clickable cards. Everything starts hidden behind `#boot`; the
  intro is revealed only by `ui.ready()`, after the state is in, the desk is built and a
  frame has rendered. `showIntro` can populate the intro WITHOUT showing it (the `booted`
  flag) — that's what keeps the gate shut.

## The seeking loop (2026-07-12 rework) — spec in docs/superpowers/specs/
The old hunt was a **lookup, not a search**: the clue named a Category, each
Category held only 2-3 hiding props, so a hunt resolved in ~2 moves — while the
score and the daily leaderboard (ranked on `score: payload.moves`) told the player
to touch the desk as LITTLE as possible, i.e. not to use the physics the game is
built on. The rework:

- **36 props with real stacks.** Books and loose sheets are individual bodies you
  excavate a layer at a time (they used to be one welded blob each).
- **Clues name a REGION** (`left`/`middle`/`right`, `regionOf(x)`), not a category.
  Categories are now flavour only. Spoiler-proof as before: the region is a fixed
  species property (`haunt`) so the daily clue is shared, while the exact spot is
  per-player random, landing in-region ~84% of the time.
- **The clue SET (2026-07-13):** 8 lines per region in `CLUES`, written against landmarks
  that are actually in the room — the **window/moon is off-LEFT** (x −9.5), the **monitor is
  the MIDDLE**, the **lamp is RIGHT** (x 5.9). A clue nudges ("Something crossed the cold
  light from the window"), it never points ("It's on the left"). **If you move the window or
  the lamp, the entire clue set silently starts lying** — the wording is the only thing
  mapping a line to a region.
  - **Two of the day's three species can share a `haunt`.** With one line per region they
    printed the IDENTICAL sentence on two cards of the same intro — measured at **303 of 400
    days (~76%)**. `dailyClues(day)` seeds per day+species and **dedupes across the trio**;
    it returns clues in `dailyTrio(day)` order and is the ONLY correct way to get a daily
    clue. `randomClue(sp)` is for practice hunts, which share with nobody.
  - Because a clue is no longer a pure function of the species, **`DeskGame.start(species,
    clue, carryClock)` takes it as an argument**. Don't reintroduce a `clueFor(sp)` call in
    the scene — it would re-derive a line that ignores the day and the dedupe.
- **Camouflage:** the critter blends `CAMO_MIX` toward the colour of the prop it
  hides on (`Prop.tint`). Eyes/glints stay emissive — that's why lamp-off is a real
  tool. **`CAMO_MIX` is the cheapest difficulty dial; turn it down first.**
- **Hiding spots are VERIFIED, never assumed.** `canHide` is not enough: short props
  (a crumpled ball, a roll of tape) leave the critter in plain sight, and a hunt
  that starts with the answer on screen is not a hunt. `start()` raycasts candidate
  spots (`isOccluded`) and rejects any the player could see, then widens the search
  ring (region → whole desk) with jitter retries.
  **`isOccluded` tests the whole camera-ROAM ENVELOPE, not just the resting view** —
  a spot hidden head-on can otherwise be revealed by sweeping the mouse, i.e. found
  with zero rummaging. If you change the roam multipliers in `update()`, change the
  matching offsets in `isOccluded` or this check silently stops meaning anything.
- **Ranked on TIME, never on moves.** **Never score this on moves again** — that was the
  original bug: it crowned whoever touched the desk LEAST, i.e. told the player not to use
  the physics the whole game is built on. The same trap had also crept into the personal
  best (it compared moves first) — **the PB is beaten on time too** (`game.ts`). `moves`
  survives only as flavour (`ratingFor`, an explicitly non-ranking title).

### The percentile, and the four rules that keep it honest (2026-07-13)
**Every species has its OWN board**: `day:{date}:{speciesId}` (zAdd `score: timeMs`) +
`sum:{date}:{speciesId}`, via `standing()` in api.ts. A Rare catch gets a real readout now,
not just the Common. The feature is only worth anything if the number is TRUE, so:
1. **The field is the hunters who CAUGHT it** — the board only ever holds catches (a lost
   hunt returns before the `zAdd`). The copy therefore says "of the N hunters who caught
   today's Ember", NOT "of today's hunters", which would quietly exclude everyone who
   failed and inflate what the number means.
2. **A field of one has nobody to beat.** `pctBeaten` returns **null**, not 100, and the UI
   prints "You're the first hunter to catch it today." Never render a percentile from a null.
3. **The offline localStorage fallback reports no percentile at all** (`SOLO` in net.ts,
   `beatPct: null`). A local preview has no field. Don't re-fake it — the old fallback
   derived a percentile from MOVES, i.e. invented a fact about other people.
4. **Standings are read AFTER the `zAdd`**, so the hunter is counted in their own field.
Also: `/solve` clamps `timeMs` to [1s, 1h]. It's a sanity floor, not anti-cheat — but a
board that can be topped with `timeMs: 0` makes the percentile worthless, and the
percentile is the feature.

### The streak (2026-07-13)
Advances on the **first catch of ANY species that day** — not just the Common. Guarded on
`streak.lastDay !== day`, so catching all three still only ever moves it **by one**, and an
escape never moves it. `SolveResult.streakAdvanced` exists so the journal only celebrates
(+1, `sfx.streakUp`) on the catch that ACTUALLY moved it; catches two and three report the
streak flat. Mirrored in `net.ts` (`lastCommonDay` → `lastDay`, old saves still read).
- **Lives = 3** (`START_LIVES`). Briefly 5 (a crowded desk sheds props off the edge
  more often), set back to 3 by the user 2026-07-12. The HUD renders `max` hearts —
  don't hardcode it again. If playtesting shows the desk is shedding props faster
  than a player can reasonably avoid, the fix is drop-off sensitivity / the edge
  lips, NOT quietly handing back hearts.
- **The clue is in the HUD, AT EVERY WIDTH** (`#clue`, set by `startHud(clue)`) — and NOWHERE
  ELSE. It was diegetic-only for a while (a sticky note on the monitor), which was wrong and
  shipped broken: the note is a TEXTURE on a 3D monitor, so its legibility scales with however
  many pixels the monitor happens to occupy — a smudge on a phone, marginal in a small Reddit
  desktop embed. For a while it was in BOTH places; **the sticky note is now gone entirely**
  (`drawSticky`/`stickyCanvas`/`stickyTex` deleted, 2026-07-13, at the user's request), because
  once the HUD clue is always on, the note is the same sentence printed twice — the second copy
  unreadable. The HUD `#clue` is styled as a torn paper note (parchment, tape strip, slight
  rotation) so the diegetic feel survives without the legibility cost.
  **The cascade bug is the thing to remember:** the rule was `#clue { display: none }` at the
  bottom of game.css plus a `display: block` inside the mobile media query ABOVE it — same
  specificity, later rule wins, so the clue was hidden at EVERY width and phones ran the hunt
  with **no clue at all** for a week. Never re-split `#clue`'s `display` across a media query.

**Editing the layout — two hard rules.** (1) Keep the x-spread tight; and note the
limit TIGHTENS as z grows, because front-of-desk props project widest in portrait
(a box at x -6.2 / z 2.3 fell off a 390x844 frame even though its x was legal).
(2) Footprints must not overlap at rest, or physics violently shoves them apart on
step 1. Verify both by projecting/AABB-checking every prop rather than by eye — a
sliver is enough to break it, and `Prop.hx/hy/hz` (NOT `group.userData.phys`, which
`register()` overwrites) are the extents to check.

## Night-desk look pass (2026-07-12) — spec in docs/superpowers/specs/
The scene now commits HARD to "late-night desk lit by one lamp" instead of a
dim room. Three sources, no fake sun (`addLights()`):
- **The lamp is the hero.** Its `PointLight` (`baseLamp`, distance 11.5, decay 2)
  throws the warm pool. Keep the intensity MODEST: it sits inches from the desk,
  so a high value blows its neighbours to white long before it reaches the far
  side. Reach comes from `distance`; the far side is the fill's job.
- **The "key" `DirectionalLight` is not a sun — it's the lamp's shadow-caster.**
  It sits at the lamp (up/right), is coloured like the bulb, and dies with it
  (`0.04 + 0.96 * L`), so shadows fall away from the lamp and match its pool.
  A `PointLight` shadow would be more physical but costs a 6-face cube shadow
  map — a mobile perf risk we don't need for a fixed camera.
- **Cool counter-colour** (monitor `PointLight` + window moon `fill`) barely
  dims with the lamp. The night reads via warm-vs-cool CONTRAST, not brightness
  — raising ambient to "see better" is exactly what made it murk before. Don't.
- **Lamp off is now a real tool:** the room genuinely goes dark and the monitor
  becomes the only light, which is what makes `toggleLamp` + the `dark` clue
  meaningful (the critter's emissive eye-glints stand out).
- `palette.ts` is desaturated to sit under warm light (walnut desk, muted books,
  teal bottle, cream tissue). Albedo reads much brighter once the lamp hits it —
  when in doubt, go darker.

## Performance: the frame is DRAW-CALL bound (2026-07-13)
Measured on a phone-class profile (390x844 @dpr3, CPU throttled 4x — a stand-in for Reddit's
mobile webview on mid-range hardware). The game ran at **23 FPS with 111 of 116 frames over
33ms**. Where it actually went:

| | |
|---|---|
| `world.step` (all 43 physics bodies) | **1.2ms** |
| main scene render (`RenderPass`) | **33.8ms** |
| `UnrealBloomPass` | 2.1ms |
| `OutputPass` | 0.3ms |

**The physics is not the problem and never was.** The scene was submitting **362 draw calls**
for 272 meshes, and draw-call submission is CPU work — which is exactly what a phone is short
of, and exactly what CPU throttling exposes. (The time is measured around `renderer.render`,
which is CPU submission; GPU work is async and would NOT show up there.)

Two props were burning a quarter of the entire frame:
- **The Rubik's cube built 54 sticker meshes with 54 separate materials** — 55 draw calls for a
  desk toy. Now merged with `mergeGeometries` into **one mesh per colour (6)**. Nothing inside
  it ever moves relative to anything else inside it, so there was never a reason for more.
- **The keyboard built 48 keycap meshes.** They can't be merged, because individual keys depress
  when you type (`typeKeyboard`) and that juice is worth keeping — so they are ONE
  `InstancedMesh`. `keyKeys` is now a plain `Object3D` per key (a transform holder, not a mesh);
  the tweens only ever touch `.position`, so they neither know nor care, and `syncKeys()` copies
  the transforms into the instance matrices. It only runs while something is tweening.

**Result: 362 -> 267 draw calls, 23 -> 32 FPS, frames-over-budget 111/116 -> 34/111.**

**DON'T freeze the shadow map.** It is the obvious next idea (the desk is static most of the
time, so why re-render a 2048² map 60 times a second?) and it was **tried, implemented and
measured: 21.9 FPS frozen vs 23.0 FPS not — no gain at all**, plus a real risk of a shadow left
behind where a prop used to be. It was reverted. The shadow pass is not where the frame goes.
**If you need more, cut draw calls** rather than reaching for a clever render trick. The
follow-ups landed 2026-07-14: tissue was rebuilt at 4 meshes, the plant's leaves are merged
into one mesh per colour INSIDE the sway sub-group (the sway rotates the group, so a merge is
safe — 12 → 4 meshes), and the notebook's 7 spiral rings are one merged mesh (9 → 3). Scene
total 168 → 149 meshes. Remaining multi-mesh props (rubik 7, duck 6, monitor 5) are either
already merged per-colour or have moving/textured parts.

**Measure in a single tab.** An early version of this investigation "proved" the shadow freeze
was worth +34%; it was measuring a browser with a second copy of the game and a live Devvit
webview running in background tabs, all competing for CPU. Also note a backgrounded tab throttles
`requestAnimationFrame` to ~1Hz — if you measure 1 FPS, you are measuring nothing.

## Framing at ANY aspect (2026-07-13) — the camera is SOLVED, not tuned
**Every prop must project inside the frame at every aspect ratio Reddit hands us, across
the whole camera roam.** A prop off-frame is a hiding spot the player cannot see or reach,
i.e. an unwinnable hunt. This is a fairness rule, not a cosmetic one.

It used to be hand-tuned multipliers gated on `narrow = max(0, 1 - aspect)` — which only
did anything in PORTRAIT. **Every aspect from 1.0 to ~1.7 (i.e. most desktop embeds) got no
compensation at all**: measured 13 props off-screen at 1:1, NINE of them hiding spots.

Now `fitCamera()` SOLVES it: it slides the camera along its own view axis until the
outermost prop corner sits inside the frame, evaluated at the four extremes of the roam
envelope plus the resting view. Consequences to respect:
- **`computeFitPoints()` uses the REAL props** (every prop's 8 corners), not a union
  bounding box — a union box has corners no prop occupies and fitting them shoves the
  camera back for nothing. Re-space the desk and the fit follows automatically.
- **`ROAM` is paid for in camera distance.** Every unit of parallax is a unit the camera
  must retreat to keep the edges on screen through the sweep. The old roam forced z≈13 and
  turned a close desk into a diorama. Raising `ROAM` silently shrinks the desk — don't.
- **The live camera in `update()` and the fit MUST use the same `ROAM`/`roamScale`.** If
  they disagree, props slide off the edge exactly where the fit promised they wouldn't.

## Portrait gets its OWN DESK (2026-07-13, second pass — spec in docs/superpowers/specs/)
A phone frame is tall; the desk is wide. Fitting the width shoves the camera back until the
desk is a strip in a sea of dead wall. **No camera setting fixes this — the camera is not the
problem, the SHAPE of what it has to cover is.**

Re-spacing the PROPS was not enough (the first pass at this, x × 0.7 / depth × 1.18, still
left the props filling only **35% of the height** of a phone frame). The props were already
clamped to the desk's own edges, and the desk is 16 wide but only 7.2 deep — **there was no
depth left to spread into.** So portrait now gets a different DESK: `DESK_P` 4.1 x 7.2
half-extents (deeper than it is wide) vs `DESK_L` 8 x 3.6, applied by `applyDeskShape()`,
which moves the static body, the lips, the mat (collider AND mesh) and the visual furniture
together. Landscape is untouched (KX/KZ = 1), so the desktop view cannot regress.

### The two ways a re-shaped desk QUIETLY DISABLES THE LIVES MECHANIC (2026-07-13)
Both of these shipped, both were invisible in a screenshot, and both broke the only way to
lose a hunt. **After changing `DESK_P`, check both.**

1. **The APRON — bare desk between the outermost prop and the edge lip.** `DESK_P.hx` was
   5.0 while the widest prop reached 3.54, leaving **1.46 units of empty desk** ringed by a
   lip you cannot see. You shove something toward the edge and it just… stops, out in the
   middle of nowhere, against an invisible wall. Narrowing `DESK_P.hx` to **4.1** cut the
   apron to **0.56** (measured aprons now 0.56 / 0.70 left/right, 0.35 / 0.30 back/front).
   **The desk's edges belong just outside the outermost prop** — a lip is only honest if
   the player can see what it's the edge OF.
2. **The DRAG CLAMP must come from the LIVE desk, never a literal.** `onMove` clamped the
   drag target to `(-9, 9)` / `(-4.4, 5.2)` — the LANDSCAPE desk's edges, hardcoded. The
   portrait desk runs to z ±7.2, so the front bound at **5.2 stopped every drag two units
   short of the front edge**: carrying a prop off the front — the one deliberate way to
   spend a life — was flat-out IMPOSSIBLE on a phone, and the -4.4 back bound fenced off
   the entire rear third where the monitor and the plant live (you couldn't drag the plant
   back to its own home). Now `±(deskHX + OVER_X)` and `-(deskHZ + OVER_BACK) … deskHZ +
   OVER_FRONT`, which reproduces the old landscape numbers EXACTLY (verified: 9 / -4.4 /
   5.2) and follows the desk. The front overhang is the biggest because that's the edge you
   drop things off; the back is stingiest because a 1.4-tall WALL stands there.
   **Verify by actually dragging one off** — the settle checks will not catch this. (Live
   test: mug carried to z 8.8, released, fell, heart lost.)

**THE PORTRAIT DESK IS AUTHORED (`PORTRAIT_POS`), NOT SCALED.** Scaling the landscape desk by
(KX, KZ) keeps every prop's relative ORDER but destroys what the arrangement MEANS: the mouse
(authored x 2.9) lands at 1.3, *inside* the keyboard's own footprint (the keyboard is 3.9 wide
and centred), so the relaxation flings it somewhere arbitrary; the whole left column collapses
in under the monitor. It produced a heap, not a workstation. So portrait is a SECOND authored
layout — three columns (stationery / workstation / warm lamp corner), each spread down the
DEPTH axis, which is both the axis a tall frame has spare and the axis a real desk is organised
along. The monitor sits at the back (z −4.3) and the keyboard+mouse at the front (z +2.8), with
the mat under both. `PORTRAIT_KX/KZ` survive only as the FALLBACK for a prop with no entry in
the table, so adding a prop degrades gracefully instead of teleporting it.

Three rules bind every entry in that table:
- **TALL PROPS OCCLUDE EACH OTHER, and the lamp is the one that matters.** Moving the monitor
  forward pushed the lamp back to z −5.04, BEHIND the tall speaker at −3.27 — and the speaker
  ate the bulb, so **the hero light's warm glow vanished from the frame entirely.** The whole
  look is "late-night desk lit by one lamp"; if you can't see the lamp, the scene is just dark.
  The right column is now ordered plant (−6.4) → speaker (−5.2) → **lamp (−3.4), IN FRONT of
  the speaker** → clock → mug. This is the same low camera angle that makes the hiding work, so
  it will bite any tall prop you put behind another one. Screenshot after moving one.
- **A prop must stay in its REGION.** `region` comes from the AUTHORED LANDSCAPE x and is never
  recomputed, and the day's clue points at a region through a landmark ("the cold light from the
  window" = left). Put a left-region prop on the right of the portrait desk and **the clue
  silently starts lying.** Left props keep x <= −1.2, right props x >= +1.2. There is a check
  for this in the verification script — run it.
- **Keep |x| + hx <= ~3.4.** The WIDEST prop sets the camera distance for the whole desk, so one
  prop reaching out shrinks everything. The **books** (hx 1.3) are the binding constraint and
  nothing else is close. Overlapping them with the headphones in z was enough for the relaxation
  to resolve sideways and drag them out to 3.96 — which cost every prop on the desk ~15% of its
  size. They are now separated in DEPTH for exactly that reason.

**The two scale dials, and why they are not interchangeable** (measured — do not eyeball these):
- **`PORTRAIT_KX` (0.45) is the PROP-SIZE dial.** The WIDTH of the prop band is the only thing
  that sets the camera distance, so narrowing x is the only thing that makes props bigger.
- **`PORTRAIT_KZ` (1.9) is the FRAME-FILL dial**, and it is nearly free: it takes the height
  fill from 0.52 to 0.71 and costs ~2px of prop size.
- **Narrowing KX further BACKFIRES.** Past ~0.45 the measurements get worse, not better: a
  deeper desk swings the front row toward the camera, front-of-desk props project WIDEST, and
  the fit retreats to hold them. (KX 0.35 → 235px/69% width; KX 0.30 → 209px/54%.)

Result at 500x828: props **84% x 35% → 84% x 61%** of the frame, **~24% bigger**, camera z
15.3 → 12.7.

**THE RE-SPACE IS ONLY AS GOOD AS THE AXIS IT SPENDS.** Two passes inside `relayout()` both
defaulted to "resolve along the SHORTEST move", and in portrait that is exactly backwards —
the shallow axis is x, which is the one the whole squeeze exists to save. Both quietly gave
most of the squeeze back, and both are now cost-weighted toward depth:
- **`Z_BIAS` (1.6) in the relaxation.** At bias 1 the props reached 4.04 in x when the squeeze
  asked for 3.63. **1.6 is a measured optimum with a cliff right past it:** at 2.5 overlaps
  appear and at 3 there are THIRTEEN — pushed too hard, the relaxation drives props into each
  other in z, spawns new collisions and oscillates instead of converging. Don't raise it.
- **`X_ESCAPE_COST` (3) in the un-straddle pass.** ONE prop straddling the mat's left edge was
  escaping sideways (1.05 units) instead of backing out in depth (~1.9), landing at x −3.75
  when it was asked for −2.70. Every other prop was exactly where it was put — but the fit has
  to hold the WIDEST one, so a single prop was shrinking the entire desk. This pass is a
  single pass, not an iterative solve, so a strong preference is safe here.

**The mat is authored too (`MAT_P`), and it is sized to hold the keyboard AND the mouse, and
nothing else.** Every other prop is placed clear of that box on purpose, so the un-straddle pass
has nothing to do. Do not inflate it: a prop half-on the mat balances on a 0.06 step and rolls
off, and the escape that fixes it spends the x axis.

**Three things make this safe, and all three were learned by breaking it:**
1. **Relax against the REAL COLLIDER SHAPES** (`colliderBoxes`), never `hx/hz`. The footprint
   lies: the pencils, the mug handle and the monitor housing all reach outside it. Relaxing
   on footprints left real shapes interpenetrating and the solver ejected them — drift 1.37,
   a prop launched 1.2 units, the speaker riding on its neighbour.
2. **The Y test in the relaxation is load-bearing.** Books and sheets are separate bodies
   STACKED on each other, so they overlap in x/z by design. Relax without checking height
   and you blow every pile apart, destroying the excavate-a-layer-at-a-time hunt.
3. **No prop may STRADDLE THE MAT'S EDGE.** The mat is a real 0.06-tall collider and
   `touchesMat` raises anything overlapping it onto its top — so a half-on prop balances on
   a step with nothing under its outer half, and a round one rolls off (the bottle rolled 1.2
   units). Straddlers are nudged clear, then relaxed AGAIN, then re-seated (`deskY` + the mat
   lift, recomputed — never baked in, because the re-space moves props on and off the mat).

**Centring the desk in the frame uses a projection VIEW OFFSET, not a new `lookAt`.** The desk
sat low (27% dead wall above it, 10% floor below). Re-aiming the camera to fix that would change
its PITCH — and the pitch is load-bearing: a low angle is what makes tall props occlude, and
`isOccluded` verifies every hiding spot against the camera's actual pose, so a cosmetic nudge
would quietly change which spots are hidden. `camera.setViewOffset` slides the frustum instead:
the camera does not move, occlusion is untouched, and `fitCamera` still sees the shift because it
projects through the same matrix. Now 22% / 15%. Cleared in landscape (`clearViewOffset`).

A re-space NEVER happens mid-hunt (`layoutApplied` vs `portraitLayout`): the critter is
hidden relative to a prop, so moving the props under it would expose or swallow it. A pending
change lands at the next `start()`, before the hiding spot is chosen. `region` is derived
from the AUTHORED `baseX` and never recomputed, or props would drift across the
left/middle/right boundaries on a phone and the day's clue would point at the wrong end.

**Verify after ANY layout change** (all of these, on both orientations): zero collider
overlaps at rest, settle drift < 0.3 (healthy ~0.05), zero moving bodies, and zero `canHide`
props off-frame across the roam envelope.

## Visual style (2026-07-11 upgrade; overhauled same day)
Cohesive **stylized workstation** (Route A: upgraded in-code, NOT external models
— user chose this to stay slop-proof). Realistic layout: monitor center (glowing
screen), keyboard + mouse on a mat up front, mug, potted plant, books, papers, pen
holder, headphones, warm desk lamp. Rendering: `RoundedBoxGeometry` for soft edges,
per-material shading (matte/plastic/metal/wood/ceramic/glow), `ACESFilmicToneMapping`,
soft PCF shadows (2048, radius), and a subtle `UnrealBloomPass` (`EffectComposer`)
on the emissive screen + lamp bulb. **Tuning knobs** if it looks off: bloom
strength/threshold in the constructor, `toneMappingExposure`, lamp bulb
`emissiveIntensity` + its `PointLight` intensity (over-bright = blowout).

## Overhaul pass (2026-07-11, spec in docs/superpowers/specs/)
- **Room set dressing** (`buildRoom()`, no physics): wall/floor/rug, moonlit
  window off-left (+ cool `PointLight`), code-drawn **"HAVE YOU SEEN IT?"
  poster** (CanvasTexture, needs `emissiveMap` ~0.34 or it reads black on the
  unlit wall side), floating shelf. Lamp moved right-back; bulb emissive 0.16.
- **Living monitor** (`drawScreen(clue)`): CanvasTexture desktop — wallpaper,
  moon, tiny deskling, taskbar, **sticky note showing the daily clue**
  (diegetic). Redrawn once per `start()`. Screen mat: color black +
  emissiveMap trick.
- **Critter aliveness**: idle breathe/antenna-sway/blink (tiny amplitudes; refs
  `critterBody/critterAntennae/critterEyes`), emissive pupil glints,
  **per-species silhouettes** in `addSpeciesFeatures()` (fluff/clip-loops/
  crumb-horns/ink-tail/gem/flame). Catch = confetti (`confetti()`), hop tweens,
  camera ease toward `focus` (found-state lerp in `update()`), status pop CSS.
- **Audio** (`audio.ts`): all WebAudio-synthesized (no files). Grab rustle,
  velocity-scaled `knock` wired to cannon `collide` events (>1.6 m/s, 80ms
  throttle), catch arpeggio, lose stings, quiet ambient hum. Unlocks on first
  pointerdown; mute persists in localStorage.
  **Updated 2026-07-13:**
  - New one-shots: `select` (intro card), `huntStart`, `tick(left)` (last 10s),
    `timeout` (**deliberately NOT `fail()`** — running the clock out and wrecking the desk
    are different mistakes, and the lose screen names which; the audio must not blur what
    the copy separates), `reveal`, `streakUp`, `newBest`, `page` (index).
    `streakUp`/`newBest` fire **only when they're true** — a reward sound for something that
    didn't happen is how a game teaches players to distrust it.
  - **Music** (`startMusic`): generative late-night bed on its own `musicGain` bus — a
    four-chord minor-7th pad, sparse pentatonic bells, brushed pulse, scheduled a bar ahead
    so it never loops audibly and needs no asset. `MUSIC_LEVEL` is deliberately LOW (0.14):
    the game's whole sensory job is letting you hear a knock and spot a critter.
  - **THERE IS NO ON-SCREEN MUTE, AND NO HINT OF ONE.** `#mute-btn` was removed at the
    user's request (it floated over the desk, which is the game), and the `M mutes.` line in
    the intro footer was removed too (2026-07-13). `M` still toggles sound; it is simply not
    advertised. **Known, accepted cost: Reddit mobile has no way to mute at all** — which is
    exactly why `MUSIC_LEVEL` must stay unobtrusive. Don't raise it casually.
- **Rating + PB**: `ratingFor(moves)` in ui.ts (Eagle-eyed ≤5 / Sharp ≤12 /
  Thorough ≤22 / Demolition crew) — a flavour title, NOT a ranking. PB stored as
  `"moves|ms"` string in localStorage (`desklings-best`, no JSON casts) — daily
  hunts only, and **beaten on time** (see the ranking note above).
- **Onboarding**: `#coach` marks on first hunt, fade on first move,
  `desklings-coached` flag.
- **Drag feel / "real + chaotic" physics** (2nd pass): (a) **real colliders** —
  round props (mug/bottle/canister/pen-cup/plant+cactus pots) use `Cylinder`/
  `Sphere`/compound shapes via `makeShape()` + `PhysSpec.cols` (authored in the
  same local frame as the visual builders; cannon-es Cylinders are **Y-axis**,
  no rotation needed — verified props rest upright, max tilt ~5°). Boxy props
  fall back to the single-box path. (b) **livelier contacts** — restitution 0.16,
  friction 0.42, body `linearDamping 0.15 / angularDamping 0.25` so struck props
  tumble/roll/skitter; `SplitSolver(GSSolver 20)` + stiffness 1e8 so piles rest
  solid (verified: settles to zero motion, no buzz). (c) **hybrid grab** —
  `update()` primes the held KINEMATIC body's velocity BEFORE `world.step` (so
  the solve transfers real momentum → neighbours scatter) then snaps its
  position back onto the bounded target AFTER the step (so the held object
  renders dead-steady; verified held-error 0 mid-shove, ~6 props scatter).
  Bounded ≤15 u/s prevents tunnelling. (d) **edge lips** — desk walls lowered to
  0.5-tall lips (front/sides) + 1.4 back wall, so a hard shove can knock a prop
  off (costs a life) but rummaging keeps things on.
- **Portrait phones**: `resize()` widens FOV + pulls `camBasePos` back by
  aspect deficit.
- **Debug**: `game.html?debug` exposes `window.desklings = { game, ui }` for
  playtesting (used to verify the catch flow end-to-end).

## Camera (2026-07-12)
Close and low — `camBasePos (0, 5.8, 8.4)`, `camBaseLook (0, 0.55, -1.3)` — so
the desk surface fills the frame and props read big and tactile. The low angle
also makes tall props occlude MORE, which serves the hiding.

It's a **damped parallax that eases toward the cursor** (`aimX/aimY` →
`curX/curY` in `update()`). Roam is **capped** so it glimpses but never peeks
fully behind cover (would break the rummage), and **frozen while dragging**.
Mobile has no hover, so on `pointerType:'touch'` the camera follows the finger
during a drag and **recenters on release**. Because the camera is now close, the
roam multipliers are deliberately SMALL (`*1.1 / *0.5 / *2.0 / *1.3`) — at this
distance a little camera travel is a lot of angular sweep, and raising them lets
the player peek behind cover without moving anything.

## Physics (2026-07-11, cannon-es — "scoped physics")
The 36 props are **cannon-es rigid bodies** (pure JS, no wasm — chosen over Rapier
to avoid wasm-bundling risk in the Devvit webview). They collide (no clipping), get
shoved, and can be knocked/dragged off the desk. Design:
- Each `build*()` sets `group.userData.phys = {hx,hy,hz,mass}`. **The body origin is
  the prop's CENTRE; the visual group's origin is its BASE.** `register()` therefore
  re-centres the colliders (`- hy`) and spawns the body at `baseY + hy`, and the mesh
  sync in `update()` walks back down `hy` **along the prop's own up axis** (rotated —
  a prop on its side is offset sideways, not down).
  **Do not "simplify" this by offsetting the shapes up so body origin == group origin.**
  That was the old design (it claimed "bottom-heavy = stable") and it is a BUG:
  cannon-es has no centre-of-mass offset — the body origin IS the centre of mass — so
  stacking the shapes above it puts all the mass at the prop's base and makes every
  prop a weeble. Tilt one and gravity generates a restoring torque that stands it back
  up; knocked-over props (worst on tall round ones — the bottle, the cactus) visibly
  popped upright. Fixed 2026-07-12. Desk = one STATIC box (half 8/0.25/3.6), top at
  y=0.25 (`DESK_TOP`).
- A **grabbed** prop still eases upright while you drag it (the slerp in `update()`),
  because the kinematic drag pins it to a fixed height on the desk plane. That's
  deliberate: picking a thing up and setting it down straightens it. Props knocked
  over by *other* props stay down.
- **Grab = kinematic**: on grab the body becomes KINEMATIC and is slid on the desk
  plane at y=`DESK_TOP` (pushes dynamic neighbours); on release → DYNAMIC (settles).
  Drag is clamped to just past the desk edges so you *can* drop things off.
- **Lives ARE a feature — do not "clean them up".** Knocking a prop off the desk
  costs a life (`loseLife()`, 3 hearts in the HUD); at 0 the hunt soft-resets.
  What changed on 2026-07-11 was only the *respawn*: a fallen prop is no longer
  popped back onto the desk — a static physics floor at y=-3.7 catches it and it
  **stays down** for the rest of the hunt. (The commit message said "remove the
  lives system", which is wrong and has already misled one agent into proposing
  we delete the hearts. The hearts are intentional.) Each `Prop` stores
  `homeRotY` (its placement yaw, captured at `register()` time) so `start()`
  resets orientation from that on a NEW hunt, NOT from the tumbled
  `group.rotation.y`.
- Critter is **NOT** a physics body — still a non-physics occluder that stays put;
  rummaging the physics props exposes it, then click to catch (raycast).
- **Monitor = a COMPOUND collider** (base + neck + screen housing), 2026-07-12. It used
  to be just the stand's narrow box, so props sailed straight through the screen. The
  old reason for the narrow box is still real — a 5.4-wide box at desk level overlaps
  its neighbours' footprints and explodes on step 1 — but that's solved by HEIGHT, not
  width: the housing collider only exists above y≈1.05. Two consequences, both of which
  bit once already:
  - `hx/hy/hz` stay the BASE footprint. They're the bookkeeping extents (support
    raycasts, stacking, off-desk tests) and the screen is an OVERHANG, not a footprint.
  - **`MAX_CARRY_Y` exists because of this.** `supportHeight()` raycasts the physics
    world, so the housing's top face (y≈4.15) and the neck's (1.85) instantly became
    "surfaces" — drag anything into the screen and it climbed the monitor like a ladder
    (verified: a bottle rode to y=2.36 and was still rising). Hits above `MAX_CARRY_Y`
    (`DESK_TOP + 1.05`, just over the book stack and the bottle) are now ignored, so the
    monitor is scenery you collide with, not furniture you stack on.
  A jar at (1.9, −2.6) was 0.92 tall and its top corner sat *inside* the housing volume;
  it always clipped visually, and the new collider shoved it out on step 1. Moved to
  z=−2.9. **Audit tall props against the housing box if you move anything back there.**
- **The pen holder has TWO colliders** (2026-07-13): the cup, AND a slim cylinder over the
  bundle of pencils. The cup used to be the whole hitbox, so the pencils — 1.2 units of
  geometry standing straight out of it — were decoration that every prop phased straight
  through. The bundle collider tops out around y≈1.5, **above `MAX_CARRY_Y`**, so
  `supportHeight()` still ignores it: props collide with the pencils, but nobody starts
  stacking books on the pencil tips. `hx/hy/hz` stay the CUP's footprint — same rule as the
  monitor's screen housing (they're the body-centring bookkeeping; changing them offsets the
  whole prop). Verified after the change: desk settles to maxDrift 0.06, zero moving bodies.
- **The desk mat is a REAL static collider** (`MAT_TOP`), not paint on the desk — paper
  slid straight through it before. Props on it spawn on top of it, and `touchesMat()`
  tests the prop's **FOOTPRINT, not its centre**: the sheet pile's centre is off the mat
  but its body overlaps the edge, so a centre test spawned it 0.06 INSIDE the mat and the
  solver ejected it hard enough to scatter the whole desk (props four units away were
  still drifting metres from home after 3s). An explicit `y` passed to `place()` is
  written relative to the DESK, so it gets lifted by the mat's height too.
- **Held props ignore the edge lips** (`MASK_FREE` / `MASK_PENNED`, collision groups).
  The lips stop ordinary rummaging from sweeping things off the desk, but they must not
  fence in the thing in your HAND — being unable to carry a prop over the side made the
  desk edge feel like an invisible wall. Carrying one out and letting go still drops it
  (and costs a life); the mask is restored on release and on `start()`.
- **Verifying the layout: settle the desk and measure.** Start a hunt, wait ~3s with no
  input, and check every prop's drift from its spawn. A healthy desk settles to
  **maxDrift ≈ 0.03 and zero moving bodies**. Anything above ~0.3 means something is
  interpenetrating at rest, and it cascades — don't eyeball it.
- **Removed the openable drawers** (don't fit rigid-body physics); cabinet is now a
  plain box. **Papers = one physics body** for now (individual-sheet scatter = a TODO).
- `update()` does `world.step(1/60, dt, 3)` then syncs each group pos/quat from its body.

**Known tuning TODO (needs playtest — can't judge feel from screenshots):** prop-vs-prop
push can interpenetrate a bit (mass ratios / contact stiffness); drop-off sensitivity;
grabbed-object velocity feel; papers-scatter.

## Rarity trio (2026-07-11) — three critters/day
The daily is now a **trio**: one **Common**, one **Rare**, one **Legendary**,
picked per tier by `dailyTrio(day)` from a **15-species roster** (5 per tier;
rarities are `Common | Rare | Legendary`). The intro shows 3 cards (one per tier,
rarity-colored via `RARITY_HEX`); tap one to hunt it; each is huntable once/day.
**Streak** advances only on the **Common** catch (the accessible anchor); the
**leaderboard/percentile** is keyed to the Common hunt too. Rare/Legendary are
bonus Dex chases (journal shows a rarity flourish, no leaderboard). **Difficulty
ramps by tier** (`DIFF` in scene.ts): Common `scale .52/hint 28s`, Rare
`.46/42s`, Legendary `.4/58s` — rarer = smaller + hints later. API: `DailyState`
carries `targets: Target[]` + `commonBeatPct/commonPlayedCount`; `/api/solve`
takes a `speciesId`, records per-species done (`done:{u}:{day}:{id}`), only the
Common touches streak + `day:*` leaderboard. net.ts localStorage fallback mirrors
this (per-day `done` map). New species (`sparkfly/aurora/nocturne`) have silhouette
features in `addSpeciesFeatures`.

## Desk drawer — REMOVED (2026-07-11)
The pull-out desk drawer (and the whole `Drawer`/`drawers`/`drawerRoots`/
`toggleDrawer` system) was removed at the user's request. Hiding spots are now
tall props only (`canHide`). In git history if it's ever wanted back.

## Interactive items + juice (2026-07-11)
Items aren't just draggable clutter now — some can be **used**, and several react.
- **Tap vs drag** (`onDown`/`onMove`/`onUp`): a grab no longer counts a move
  immediately. `onMove` promotes it to a drag (and counts the move) only past a
  7px threshold; `onUp` under threshold = a **tap** → calls `prop.interact?.()`.
  So a tap that moves nothing costs 0 moves (fairer), and taps "use" items.
  `register()`/`place()` now return the `Prop` so specific ones get an `interact`.
- **Lamp = light switch** (`toggleLamp`): eases `lightLevel` 1↔0 in `update()`,
  scaling key/hemi/fill/lamp intensities. Off → moody dark where the critter's
  **emissive eye-glints stand out** (great for the "dark" clue). Light refs +
  base intensities are fields; `start()` resets the lamp on.
- **Phone = notification** (`buzzPhone` + `drawPhone` CanvasTexture screen): tap
  shows a random silly notif + buzz sound + a little hop/spin.
- **Monitor = tap flare** (`tapMonitor`): brief `screenPulse` brightness bump + blip.
- **Mug** (`update` via `uprightness`): tips over → `spillMug` spreads a coffee
  puddle (tracked in `ephemera`, cleared on `start()`); upright → `spawnSteam`
  wisps every 0.5s.
- **Keyboard = type on the monitor** (`typeKeyboard`): a few keycaps depress
  (`keyKeys` refs) + clack, and a letter appends to `typedText` shown in a
  terminal box on the monitor (`drawScreen` renders it; `currentClue` stored so
  the redraw keeps the clue). Also **clacks instead of thuds** on physical bump
  (`keyboardBody` check in the collide handler).
- **Plant = sway** (`swayPlant`): foliage lives in a sub-group (`plantFoliage`,
  not the physics-synced root) so its rotation can wobble + rustle when brushed.
- **Speaker = thump** (`thumpSpeaker`): the `speakerCones` pulse + a bass thump.
- New SFX in audio.ts: `click/buzz/blip/splash/clack/rustle/pop/thump`. Animatable
  refs reset in `start()` (typedText, foliage rot, cone scale, key y). Interactive
  items number **6** (monitor/keyboard/phone/lamp/speaker/plant); mug reacts via
  physics. **The clue sticky note is its own mesh** in front of the screen
  (`drawSticky`/`stickyTex`, fixed emissive) so the monitor tap-flare (`screenPulse`
  on `screenMat`) never washes it out. **Mouse** is placed rotated `π-0.15` so its
  scroll wheel faces the screen.

## The game (a daily hidden-object hunt)
A big 3D workstation with ~17 physics-driven objects. Each day
everyone hunts the same **daily trio** (date-seeded); a one-line **clue** hints
each critter's hiding category ("dark/warm/paper/leafy"). You **drag objects aside and pull
drawers open** to rummage — the critter is small and **hidden by real 3D
occlusion** (no telegraph). You must **spot it and click it** to catch (forgiving
tap target). Score = **fewest objects moved + time**. Then: streak, a collection
Dex, and a community percentile ("beat 28% of today's hunters"). Find-it = done;
perspective locked, critter stays put (no chase — deliberate, 2026-07-11).

**Anti-frustration:** after 35s a gold hint marker floats above the critter's
region. **Spoiler-proof:** the daily *critter+clue* is shared, but the *hiding
spot* is per-player random (weighted 70% toward the clue's category).

**Why this shape:** from the 24 winners of the near-identical Jan 2026 "Daily
Games" hackathon — find-and-catch is an *uncrowded lane*; a tactile 3D rummage is
a stronger "wow"; daily+streak+Dex+percentile is the retention spine. **Tradeoff:
three.js FORFEITS the $5K Best-Phaser prize** (user chose this, 2026-07-10). All
geometry authored in code — no external models — to stay cohesive + slop-proof.

## Scope (Tiers 1-3 DONE; polish remains)
Built & verified: daily seed + clue, drag-rummage, occlusion hiding, spot-and-click
catch, moves+time score, streak, Dex, community percentile, shareable result,
"already done today" → **practice** mode. Server endpoints (`/api/daily-state`,
`/api/solve`) use Redis; the client **degrades to localStorage** when the server
isn't running (so plain local preview still plays).
**Remaining polish (next):** audio/juice (drawer/rustle/catch SFX, catch
celebration), score rating/par + personal best, in-session return pull (countdown,
Dex progress, streak stakes), first-run onboarding, mobile pass. **Parked:**
user-hidden UGC layer, weekly narrative meta.

## What actually ships to Reddit (hygiene pass 2026-07-12)
The template leaves cruft that is invisible locally but LIVE on Reddit — check this
before any `devvit upload`:
- **`devvit.json` menu items are real moderator UI.** The template's "Example form"
  item (+ `forms.ts` + the `forms` block + the `/internal/form` route) shipped a
  literal *"Form says: …"* toast into every installing subreddit. All removed — if
  you add a menu item, it is a user-facing feature, not a debug hook.
- **`public/` is copied into the webview payload.** The template's `snoo.png`,
  `assets/bg.png` and `assets/logo.png` (~330 KB) were referenced by nothing and
  shipping anyway. `public/` is now empty by design — **no external images: all
  geometry and textures are authored in code.**
- **README is the judges' first read.** It was still the Phaser starter's README
  (wrong engine, wrong project, thanking the Phaser team). Rewritten.

## Losing a hunt (2026-07-12) — what's at stake, and what must never be
**Two ways to lose** (`LoseReason`): `wrecked` (out of hearts) and `timeout` (the clock
ran out). Both run `revealDefeat()`. The lose screen names WHICH — "you were careless"
and "you were too slow" are different lessons and a screen that blurs them teaches
neither. Timeout used to just float a gold hint pin over the critter and let you play on
forever; the pin is now only the anti-frustration nudge, and running the clock out is a
real loss.

**TWO CLOCKS, and they must stay separate:**
- `elapsed` — the TOTAL across every attempt. Ranked, reported in the journal, and it
  **carries across retries** (`start(sp, carryClock)`). This is what losing costs you.
- `attempt` — the per-attempt countdown against `DIFF[rarity].limit`. It **always resets
  on retry**, including a carried-clock one.

They cannot be the same clock. If the limit ran off `elapsed`, a carried-over clock would
hand you a retry that was *already expired* — an unwinnable hunt. A retry has to be
playable; it just must not be free.

**The HUD timer counts DOWN** (`setTimer` takes time REMAINING) and goes `.urgent` under
15s. A count-up timer is a stopwatch; a count-down timer is a threat.

**`DIFF.limit` is 120 / 90 / 60s** (Common/Rare/Legendary) — the clock RAMPS DOWN as the
tier goes up, while the critter also gets smaller. Still the #1 tuning knob. If a fair
search turns into a coin-flip, **raise `Legendary.scale` before you touch the clock.**

**THE HINT PIN IS GONE, AND MUST NOT COME BACK (2026-07-13).** A gold pin used to float in
over the critter partway through each hunt as "anti-frustration". It quietly cancelled the
countdown: if the game eventually shows you where it is, running out of time costs nothing
and the timer is decoration. `DIFF.hint`/`hintDelay`/`maybeHint` are deleted. `markCritter`
survives ONLY for `revealDefeat` — showing you the spot AFTER you have lost is teaching;
showing you it DURING is solving the puzzle for the player.
The anti-frustration channel is now **audio**: the music ducks under 15s (`sfx.setUrgent`)
and the clock ticks once a second over the last 10 (`sfx.tick`, `TICK_FROM`). That tells you
you're running out WITHOUT telling you where to look, which is the trade the pin got wrong.

Retrying used to reset the clock, the moves AND the hearts, so **wrecking the desk cost
literally nothing** and the hearts were decoration. Fixed by splitting the two layers:

- **The retention layer (streak + Dex) is never at risk.** You lose by knocking props off
  a desk — a physics accident, often a cascade you didn't intend. Killing a 30-day streak
  over that is unfair, and the player doesn't come back, which is the exact opposite of
  what the app is for. **Do not make the Common hunt fail-terminal.**
- **The competitive layer (time) absolutely is.** `start(species, carryClock)` — a daily
  retry passes `true`, so the clock and moves **keep running across attempts**. The day is
  ranked on time, so a wreck ruins your rank and nothing else. That's the whole cost.
- **The Rare and the Legendary are ONE SHOT a day.** They carry no streak and no rank, so
  a hard fail is safe there — and it's what makes a Legendary catch mean anything. A lost
  one-shot posts `caught: false`, which settles the day for that species and **credits
  nothing**: no Dex entry, no streak, no time on the board (`api.ts` returns early; net.ts
  mirrors it). The intro shows an `escaped` card, not a `done` one — and `Target.done`
  covers escaped too, so **never use `done` to mean "caught"** (it once told players
  they'd caught all three when one had got away).
- **Defeat REVEALS the spot** (`revealDefeat`, state `'revealed'`): the camera eases onto
  the critter and it is **drawn through the clutter** (`depthTest = false`, `renderOrder
  999`). The x-ray is the whole point — just pointing the camera at the spot reveals
  nothing, because the critter is still behind the prop it was hiding behind, so the
  player sees the same speaker they'd been staring at. Drawing it through means you see
  the critter AND its cover together, which is the only way "it was behind the speaker"
  is learnable. (Verified: without depthTest off, the reveal was invisible.)

## Screens (2026-07-12)
Intro / HUD / Journal / **Lose** / **Dex**. The screens **do not paint over the desk** — a
lamp-lit desk at night is the whole game, and the old flat scrim hid it behind a menu.
They use a vignette that crushes the EDGES and leaves the lit middle showing through,
so the UI sits in the lamp's pool of light. Anything that must stay legible over the
desk carries its own `text-shadow`.
- **Intro stays sheer** (mostly big type + cards, which carry their own backgrounds).
  **Journal and Lose take a heavier veil** — they're readouts with real body copy that
  has to survive being read over clutter. That split is deliberate; don't unify them.
- **Rarity is a RAIL down the card's left edge**, not a full outline — the tier is a
  property of the card, and three full outlines just read as three boxes.
- **Lose screen** (`#lose`, `game.onLose` → `ui.showLose`): out of hearts used to
  silently auto-restart after 1.5s, which read as a glitch. It now says what happened,
  shows the spent hearts, and offers Try again / Back to the desk. It renders
  `heartMax` (tracked from `setLives`) — **don't hardcode the heart count.**
- **Deskling index** (`#dex`, opened from the intro): the collection screen, and the
  clearest statement of the retention loop. All **15** species grouped by tier; caught
  ones show a **CSS portrait** built from the species' own `color`/`shade` (the same
  pair the 3D critter uses) plus name + blurb, unfound ones stay `?` silhouettes.
  **Today's trio is badged, in THREE states** (`TodayState`, 2026-07-13): `open` = "On the
  desk today" (the only actionable one, so the only one allowed to glow), `caught` = "Caught
  today", `missed` = "Got away today" (a one-shot that escaped — dimmed, with a countdown to
  when it's back). The badge used to say "On the desk today" for all three regardless of
  outcome, so a species that had already got away still advertised itself as available.
  **A badge is only useful if it tells you what you can still act on** — which needs the full
  `Target[]`, not just the ids. The footer says how many are still hiding and counts down to
  the new trio. It owns its own Back button and re-shows the
  stored intro, so `showIntro`'s signature didn't have to widen.
- **The index PAUSES the desk** (`DeskGame.paused`, raised via `ui.onPause`). It's the
  only screen that scrolls, and the scroll was badly janky: the scene kept stepping 40+
  physics bodies and re-running shadows + the bloom composer every frame, competing with
  the scroll for the same 16ms (measured: **33 of 120 frames over 20ms, worst 83ms**).
  Pausing + the CSS below took that to **0 long frames**. The paused canvas keeps its
  last rendered frame, so the desk is still visible behind the index. `game.ts` still
  advances `last` while paused, so unpausing doesn't hand the physics a giant `dt`.
  Two CSS rules matter and both are load-bearing:
  - The veil is on a **fixed `#dex::before`**, not on `#dex` itself. A big
    radial-gradient painted on the scrolling element is repainted every scroll frame.
  - `#dex` needs **`isolation: isolate`**. Without a stacking context, the `z-index:-1`
    veil escapes to the root layer and paints *behind the WebGL canvas* — it vanishes and
    the desk shows through at full brightness. (Hit this exact bug once.)
- **PRACTICE NEVER TOUCHES THE INDEX OR THE STREAK**, and never did — `game.ts` returns
  before `submitSolve()` on the practice branch. The bug was that nothing SAID so, so a
  practice catch that didn't move the Dex read as broken. The practice journal and the
  Dex footer both state it now. **Don't "fix" this by writing practice catches to the
  collection** — the index is a record of the shared daily hunt, and a reshuffleable
  practice mode that filled it would collapse the whole daily loop into one sitting.
  **New screens must be added to the shared `#intro, #journal, #lose, #dex` flex rule**
  — a `.screen` is only `position:absolute; inset:0`, so one left out of that selector
  silently falls back to block layout and hugs the left edge.
- **Coach marks are built in `showCoach()`**, not in the HTML, because the last line
  quotes the real heart count (`heartMax`). No emoji. They name the stake: knocking
  things off the desk is the only way to lose, and a first-timer has no way to know
  that until it happens. The **second** drop escalates to "One more drop and it
  escapes!" (`loseLife`) — a generic "careful" on every drop never told the player how
  close they were.
- The **clue lives only on the monitor's sticky note**, and the note is set BOLD,
  upright, near-black on a 440x400 canvas. It's read at distance off an angled 3D
  surface under warm light; the old 23px italic Georgia in muted brown was pretty and
  effectively unreadable.

## Layout (Devvit Web template conventions — see AGENTS.md)
- `src/client/` — three.js webview (Vite). Entrypoints per `devvit.json`:
  `splash.html` (inline feed card) + `game.html` (expanded game, has the DOM
  overlay skeleton for Intro/HUD/Journal).
  - `palette.ts` — `PAL` (three.js hex colors) + `CSS` (UI colors).
  - `critters.ts` — re-exports `src/shared/daily`, plus `pickRandomSpecies` (for
    practice hunts).
  - `scene.ts` — `DeskGame`: builds the 3D desk/objects/critter, lighting, the
    drag-rummage + spot-and-click logic (`onDown` decides catch-vs-drag by raycast),
    occlusion hiding, `searching → found` state, hint marker, hand-rolled tweens.
  - `ui.ts` — `createUI()`: intro (with streak) / HUD (moves+timer+hearts) / Journal
    (community stats, streak, Dex, share); daily vs practice variants.
  - `net.ts` — `fetchState`/`submitSolve`; try the server, else localStorage.
  - `game.ts` — bootstraps everything, wires daily vs practice, RAF loop.
- `src/server/routes/api.ts` — `/api/daily-state` + `/api/solve` (Redis: streak,
  `dex:*` collection, `done:*` gate, `day:*` sorted-set leaderboard for percentile).
- `src/shared/daily.ts` — `SPECIES` roster, `dayKey`, seeded `dailySpecies`, clues
  (source of truth shared by client + server). `src/shared/api.ts` — endpoint types.

**HUD is `pointer-events:none`** so taps fall through to the 3D canvas; Intro and
Journal are `pointer-events:auto` and block. Camera is a fixed `PerspectiveCamera`
(no OrbitControls). Renderer fits `#game-container` (full viewport) via `resize()`.

## Commands
- `npm run build` — vite build (client + server). **Passes.**
- `npm run type-check` — `tsc --build`. **Passes clean.**
- `npm run lint` — `eslint src`. **Passes clean.** (The template shipped it as
  `eslint 'src/**/*.{ts,tsx}'`, a POSIX-quoted glob that Windows never expands, so lint
  ALWAYS failed here — and `deploy`/`launch` chain through lint, so **the ship path was
  broken and nobody noticed until we tried to ship.** Fixed 2026-07-13. Don't re-quote it.)
- `npm run login` → `npm run dev` (= `devvit playtest`) — **needs interactive
  Reddit auth + a test subreddit** (must be done by a human, not the agent).

## Verifying gameplay locally without Devvit
`game.html` is pure three.js (only `splash.ts` imports `@devvit/web/client`), and
`net.ts` falls back to localStorage, so the full loop plays offline:
`cd dist/client && python -m http.server 8099` then open `/game.html`.
(Reset local progress with `localStorage.clear()` — otherwise "already done today"
routes you into practice mode.)

## Gotchas
- three.js 0.185. `exactOptionalPropertyTypes` is on: declare fields you assign
  `undefined` to as `T | undefined` (or `onDone?: (() => void) | undefined`), not
  bare `field?: T`. AGENTS.md also forbids type casts — the tween system uses a
  structural `Vec3Like` so it works on both `Vector3` and `Euler` without a cast.
- Use `THREE.PCFShadowMap` (PCFSoftShadowMap logs a deprecation warning here).
- No external models/images by design — all geometry authored in `scene.ts`.
- When a critter hides in a drawer it's `add()`ed as a child of that drawer group;
  on `start()` reset use `critter.removeFromParent()` (not `scene.remove`).
- **Occlusion hiding only works behind TALL objects** (high-front camera). Flat/tiny
  objects (keyboard, mouse, papers) are `canHide:false` in `register()` — draggable
  clutter, but the critter never hides there. Every clue Category must have ≥1
  `canHide` spot (the "tech" category's only one is the movable monitor). Hidden
  critter sits at y≈0.38, tucked `baseZ-0.62` behind its object.
- three.js addons import from `three/examples/jsm/...js` (RoundedBoxGeometry,
  EffectComposer, RenderPass, UnrealBloomPass, OutputPass) — resolve fine via
  `@types/three`. `render()` goes through the composer, not `renderer.render`;
  `resize()` must call `composer.setSize` too.
