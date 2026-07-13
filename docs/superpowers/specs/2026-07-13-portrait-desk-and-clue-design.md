# Portrait desk + the always-on clue (2026-07-13)

Two problems, found by playtesting the real build at 390x844 and 1366x768.

## 1. The mobile clue is DEAD — a cascade bug

`game.css` sets `#clue { display: block }` inside the `max-width: 560px` media query, and
then sets the base `#clue { display: none }` **after it**, at the bottom of the file. Same
specificity, later rule wins: the media query never applies and `#clue` is hidden at EVERY
width.

The consequence is the exact failure the code comment was written to prevent: on a phone the
sticky note is an illegible smudge AND the HUD fallback is suppressed, so **the hunt starts
with no clue at all**.

The clue is also hard to read on a laptop — it's a texture on a 3D monitor, so its
legibility scales with how many pixels the monitor happens to occupy, and a Reddit embed is
much smaller than a browser window.

**Decision (user): the HUD clue is ON AT ALL WIDTHS.** The sticky note stays as flavour. We
accept the sentence appearing twice on a wide screen — a duplicated clue is strictly better
than an unreadable one, and the diegetic-only rule was written before we knew the game would
be judged inside a small iframe.

## 2. Portrait is unplayable — and it is a SHAPE problem, not a camera problem

Measured at 500x828 (real props, real corners, the same points `fitCamera` solves against):

- props fill **84% of the width but only 35% of the height**
- camera has retreated to **(0, 13.3, 15.3)** vs the authored close-up `(0, 5.8, 8.4)`
- 65% of a phone frame is dead wall and floor

**Prop on-screen size is bound entirely by the WIDTH of the prop band**, because the width is
what sets the camera distance. Letterboxing the canvas does not help (measured: prop pixel
size is flat-to-worse as the canvas shortens). The only lever on prop size is a narrower band
— and 36 props cannot fit in a narrow band on a desk that is only 7.2 deep. So the DESK has
to change shape.

### The measured sweet spot

Simulated re-spaces, re-running the real `fitCamera` each time, at 500x828:

| KX / KZ | prop px | fill W | fill H | cam z |
|---|---|---|---|---|
| **0.58 / 1.3 (current)** | 171 | 0.84 | **0.35** | 15.3 |
| **0.45 / 1.9 (chosen)** | **253** | 0.92 | **0.71** | **10.9** |
| 0.35 / 2.4 | 235 | 0.69 | 0.76 | 12.2 |
| 0.30 / 2.8 | 209 | 0.54 | 0.75 | 13.9 |
| 0.45 / 1.0 (no extra depth) | 255 | 0.92 | 0.52 | 10.0 |

Three findings, and they are the whole design:

1. **Prop size comes from KX (narrowing x), not from depth.** Rows 2 and 5 have nearly
   identical prop size (253 vs 255); they differ only in vertical fill.
2. **Depth is what fills the tall frame, and it is nearly free.** KZ 1.0 -> 1.9 takes the
   height fill from 0.52 to 0.71 and costs 2px of prop size.
3. **Over-narrowing BACKFIRES.** Past ~0.45 the numbers get worse, because a deeper desk
   swings the front row toward the camera, and **front-of-desk props project widest** (the
   rule already in CLAUDE.md). The camera has to retreat to hold them, undoing the squeeze.
   This is why "as narrow as possible" is wrong and there is a genuine optimum.

## The change

**Portrait gets its own desk shape.** Landscape is untouched (KX/KZ = 1), so the desktop
view cannot regress.

- Desk half-extents become orientation-dependent: landscape `8 x 3.6` (16 x 7.2), portrait
  approximately `5.4 x 7.0` (11 x 14) — deeper than it is wide.
- Everything welded to the desk's shape has to move with it, or physics and framing lie:
  the **static desk body**, the four **edge lips**, the **mat** (collider AND mesh), the
  visual **top/edge**, and the **cabinet/legs/pedestal** underneath.
- `relayout()` KX 0.58 -> **0.45**, KZ 1.3 -> **1.9**, with `LIM_X`/`LIM_Z` derived from the
  CURRENT desk dims rather than hardcoded, so the clamp can never contradict the desk.
- A desk reshape is a layout change, so it obeys the existing rule: **never mid-hunt.** It
  lands at the next `start()`, with the pending/applied flags that already exist
  (`portraitLayout` vs `layoutApplied`) — the critter is hidden relative to a prop, and
  moving the desk under it would expose or swallow it.

### What is SAFE (checked, not assumed)

- **The lamp's `PointLight` is a child of the lamp group** (`buildLamp`), so it travels with
  the lamp prop under the re-space automatically. The clue landmarks survive: the lamp is a
  prop and moves inward with KX, the monitor is a prop and stays middle, the window is
  scenery off-left and stays left. **The clue set does not start lying.**
- `region` is derived from the AUTHORED `baseX` and never recomputed, so props cannot drift
  across the left/middle/right boundaries and misdirect the day's clue.

### What must be re-verified (all of it, BOTH orientations)

The layout rules in CLAUDE.md are load-bearing and were each learned by breaking something:

1. Zero collider overlaps at rest (against **real collider shapes**, not `hx/hz` footprints).
2. Settle drift < 0.3 (healthy ~0.05), zero moving bodies after ~3s.
3. Zero `canHide` props off-frame across the whole camera roam envelope.
4. No prop straddling the mat's edge.
5. Hiding spots still verify as occluded (`isOccluded`) across the roam envelope.

The deeper desk changes 1, 3 and 5 the most: front props move toward the camera, and the
back row moves away from it.
