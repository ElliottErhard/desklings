# Desklings overhaul design — 2026-07-11

Pre-deadline (Jul 15) polish pass. Approved by Elliot 2026-07-11, plus license to
improve prop/critter models where it helps. Work top-down so the highest-impact
items land first if time runs out.

## Constraints (unchanged)

- All geometry and textures authored in code. `CanvasTexture` drawn in code is
  allowed; external model/image/audio files are not (slop-proof rule).
- No type casts; `exactOptionalPropertyTypes` is on.
- `npm run build`, `npm run type-check`, `npx eslint src` stay green.
- Screenshot-verify every visual step (serve `dist/client`, port 8099).

## 1. Room grounding

The desk currently floats in a black void. Add: back wall (deep muted plum,
inside the existing fog), floor plane, dim window off-left spilling cool night
light, one wall poster with a critter silhouette (code-drawn CanvasTexture).
Dim + desaturated: the lamplit desk stays the hero. No physics bodies.

## 2. Lamp fix

Lamp currently reads as a broken glow blob behind the books. Reposition clear of
the book stack (part of the composition pass), reduce bulb emissive + point light
so it reads as a warm pool on the desk, not a flare.

## 3. Living monitor

Code-drawn CanvasTexture desktop: soft wallpaper + deskling silhouette, taskbar,
and a sticky-note app showing today's clue (diegetic; HUD keeps the clue too).
Drawn once per hunt — static texture, no per-frame cost.

## 4. Critter aliveness + model upgrades

Procedural idle: breathing squash, antenna sway, occasional blink; tiny emissive
pupil glint so eyes read in shadow. Amplitudes tiny — nothing telegraphs through
cover. Per-species silhouette features (ears/horns/tail variants) so the Dex
feels like different creatures, not palette swaps. On catch: squash-and-stretch
bounce. Also upgrade any prop models that look weak while in there.

## 5. Audio — `src/client/audio.ts`

All WebAudio-synthesized (no files): grab rustle (filtered noise burst),
velocity-scaled drop thock, catch chime arpeggio, heart-loss sting, very quiet
ambient room hum. AudioContext unlocks on first pointerdown. Mute toggle in HUD
corner, persisted in localStorage.

## 6. Catch celebration

Confetti burst in species colors, critter bounce, small camera ease toward the
critter, "Gotcha!" pop animation, then the journal enters. Payoff moment — gets
the budget.

## 7. Rating + personal best

Moves-based rating title on journal + share text: 1–2 "Eagle-eyed", 3–4 "Sharp",
5–8 "Thorough", 9+ "Demolition crew". Personal best (fewest moves, fastest time)
in localStorage, shown on the journal.

## 8. Onboarding

First-run only (localStorage flag): two non-blocking coach lines at hunt start
("Drag things aside" / "Spot it? Tap it"), fade after the first drag.
`pointer-events: none` — never traps input.

## 9. Composition + physics feel

Break the tidy back-row prop lineup into staggered depth pockets (better hiding
spots). Re-verify every clue category keeps ≥1 `canHide` spot. Tune physics:
interpenetration, drag velocity gain, drop-off sensitivity; confirm no startup
explosion.

## 10. Mobile check

390×844 devtools pass: HUD scaling, touch-drag path, perf with bloom.

## Out of scope

UGC layer, weekly meta, critter chase behavior (all deliberately parked).
