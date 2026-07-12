# Desklings

A cozy hidden-critter game for Reddit's **Games with a Hook** hackathon (Devpost,
deadline **Jul 15 2026**). Built on the official Reddit Devvit Web template, but
the game is **three.js** (real 3D), not Phaser.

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
  pointerdown; mute button `#mute-btn` persists in localStorage.
- **Rating + PB**: `ratingFor(moves)` in ui.ts (Eagle-eyed ≤2 / Sharp ≤4 /
  Thorough ≤8 / Demolition crew); PB stored as `"moves|ms"` string in
  localStorage (`desklings-best`, no JSON casts) — daily hunts only.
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

## Camera (2026-07-11)
Not strictly fixed anymore: a **damped parallax that eases toward the cursor**
(`aimX/aimY` → `curX/curY` in `update()`), on a bigger desk. Roam is **capped** so
it glimpses but never peeks fully behind cover (would break the rummage), and
**reduced to 0.35× while dragging** so manipulating objects stays steady. Mobile
has no hover, so on `pointerType:'touch'` the camera follows the finger during a
drag and **recenters on release**. Tuning: `camBasePos`/`camBaseLook`, the `*1.8/
*0.9/*3.4/*1.4` multipliers, and ease rate `dt*4` in `update()`.

## Physics (2026-07-11, cannon-es — "scoped physics")
The ~17 props are **cannon-es rigid bodies** (pure JS, no wasm — chosen over Rapier
to avoid wasm-bundling risk in the Devvit webview). They collide (no clipping), get
shoved, and can be knocked/dragged off the desk. Design:
- Each `build*()` sets `group.userData.phys = {hx,hy,hz,mass}`; `register()` creates
  a DYNAMIC body with a Box collider **offset up by `hy`** (body origin = desk-contact
  point = the visual group origin, so mesh↔body sync is 1:1 and bodies are bottom-heavy
  = stable). Desk = one STATIC box (half 8/0.25/3.6), top at y=0.25 (`DESK_TOP`).
- **Grab = kinematic**: on grab the body becomes KINEMATIC and is slid on the desk
  plane at y=`DESK_TOP` (pushes dynamic neighbours); on release → DYNAMIC (settles).
  Drag is clamped to just past the desk edges so you *can* drop things off.
- **Lives / fallen props**: `START_LIVES=3` (hearts HUD). A prop dropping below
  `FALL_Y=-0.8` is counted **once** (`prop.fallen` guard) → −1 heart, and then
  **stays where it fell** — a static physics floor at y=-3.7 catches it (no
  respawn). 0 hearts → "It slipped away", soft-reset the hunt (`start()` restores
  every prop). Each `Prop` stores `homeRotY` (its placement yaw, captured at
  `register()` time) so `start()` resets orientation from that, NOT from the
  tumbled `group.rotation.y`.
- Critter is **NOT** a physics body — still a non-physics occluder that stays put;
  rummaging the physics props exposes it, then click to catch (raycast).
- **Monitor collider is narrowed** to its base footprint (`hx:1.2`) so the wide screen
  housing doesn't overlap neighbours and explode on step 1. Watch this for any big prop.
- **Removed the openable drawers** (don't fit rigid-body physics); cabinet is now a
  plain box. **Papers = one physics body** for now (individual-sheet scatter = a TODO).
- `update()` does `world.step(1/60, dt, 3)` then syncs each group pos/quat from its body.

**Known tuning TODO (needs playtest — can't judge feel from screenshots):** prop-vs-prop
push can interpenetrate a bit (mass ratios / contact stiffness); drop-off sensitivity;
grabbed-object velocity feel; papers-scatter.

## Rarity trio (2026-07-11) — three critters/day
The daily is now a **trio**: one **Common**, one **Rare**, one **Legendary**,
picked per tier by `dailyTrio(day)` from a **9-species roster** (3 per tier;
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

## Desk drawer (2026-07-11) — kinematic pull-out hiding spot
A real drawer built into the desk's **front-right apron** (`buildDeskDrawer(3.9)`),
NOT a physics body (that's why the original drawers were removed) — it **slides**
via the tween system. Closed, it tucks under the desktop; open, it pulls forward
(+z) past the front edge to reveal **junk-drawer clutter** (`addDrawerItems`: pens,
eraser, paperclips, battery, coins — visual children that slide with it) and,
sometimes, the critter nestled among them (`cavity`). Clicking it (raycast
`userData.kind==='drawer'` on the group → `toggleDrawer`) slides it open/closed;
first open counts a **move**. **Occlusion trick:** the closed drawer sits *under*
the desktop, so the **desk top mesh is added to `drawerRoots`** (raycast targets) —
it blocks the closed critter; pulling the drawer forward past the front edge
(z>3.6) moves the critter clear of the desktop → visible + catchable. Hiding
parents the critter to the drawer group (`hides:true`, category `'dark'`);
`start()` resets it closed and `critter.removeFromParent()` unparents next hunt.
Verified: closed → ray hits desk/occluded (hidden); open → ray hits critter
(catchable), pulled to z≈3.94.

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
- **Tissue = pop** (`popTissue`): the `tissuePop` mesh springs up.
- **Speaker = thump** (`thumpSpeaker`): the `speakerCones` pulse + a bass thump.
- New SFX in audio.ts: `click/buzz/blip/splash/clack/rustle/pop/thump`. All the
  animatable refs reset in `start()` (typedText, tissue y, foliage rot, cone
  scale, key y). Interactive items now number **7** (monitor/keyboard/phone/lamp/
  tissue/speaker/plant); mug reacts via physics.

## Desk mess (2026-07-11) — rummaging leaves a trail
Each "messy" prop has a signature `messy()` that fires the **first time it's
disturbed** (in `onMove`'s first-drag block, guarded by `prop.messed`). It spills
debris (`spawnMess(kind, at, count)` → `makeDebris`) that bursts out and settles
on the desk, and **stays** (accumulates in `messPile`, non-physics, cleared on
`start()`). So the desk visibly degrades the more you rummage — evidence of your
digging, which pairs with the fewest-moves score. Signatures: pen cup → 5 pens,
papers → 3 sheets, tissue box → 2 tissues, plant → 8 soil crumbs, cactus → 6.
(Mug spills coffee via the physics-tip path instead.) `MessKind = pen|paper|soil|
tissue`. Verified: 5 messy items → 24 debris pieces settle at y≈0.28.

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
  - `ui.ts` — `createUI()`: intro (with streak) / HUD (clue+moves+timer) / Journal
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
- Lint: the template's `npm run lint` glob is quoted for POSIX and fails on
  Windows shells; run `npx eslint src --ext .ts` instead (clean).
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
