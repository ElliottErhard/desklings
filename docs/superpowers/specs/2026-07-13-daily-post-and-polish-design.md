# Daily-post fit + polish pass — design (2026-07-13)

Twelve changes, agreed with the user. Ordering below is implementation order, not priority.

## 1. Boot gate
`#intro` ships visible in `game.html`, so its un-populated markup is on screen and clickable
before `main()` has fetched state or wired handlers — clicking a card in that window does
nothing. Every screen starts `hidden`; a `#boot` screen holds until state is fetched, the
scene is built, and one frame has rendered.

## 2. Timers: 120 / 90 / 60
`DIFF.limit` = Common 120s, Rare 90s, Legendary 60s (was 90/120/150). The size ramp
(0.46 / 0.40 / 0.34) stays: the user explicitly chose to keep the full difficulty stack,
accepting that most players will never fill the Legendary row.

## 3. The hint pin is deleted
The gold pin floated in at `DIFF.hint` and defused the countdown — if the game shows you
where it is, running the clock out costs nothing. `maybeHint`/`hintDelay`/`DIFF.hint` go.
`markCritter` survives ONLY for the defeat x-ray (`revealDefeat`), which is a different
feature: it teaches you where it was AFTER you have already lost.

## 4. "Missed today" on the index
The index badges all three of today's species "On the desk today" regardless of outcome, so
a species that already got away still reads as available. Three states now:
- **On the desk today** — unsettled, still huntable.
- **Caught today** — `done && !failed`.
- **Got away — back tomorrow** — `failed` (a one-shot Rare/Legendary that escaped).
The dex therefore needs the full `Target[]`, not just the ids.

## 5. Mute icon removed
`#mute-btn` (bottom-left) is gone from HTML/CSS/`game.ts`. `M` toggles sound and raises a
status toast. Known cost, accepted by the user: Reddit mobile then has no mute control, so
the music must stay quiet by design.

## 6. Audio
Everything stays code-synthesized (no asset files — project rule).
New SFX: card select, hunt start, per-second **tick under the last 10s**, timeout sting
(distinct from the wreck sting), defeat reveal, streak advance, new personal best, index
open/close. New **music**: a generative late-night bed (slow minor-7th pad progression,
sparse pentatonic bells, brushed noise pulse, low gain) plus a tension layer that fades in
under 15s remaining.

## 7. New clue set — diegetic, oblique, deduped
Today there are exactly three clue lines (one per region), so two same-region species print
the **same sentence** on the same intro. New system:
- ~8 lines per region, written against landmarks that are actually in the room — the
  moonlit **window is off-left** (x −9.5), the **monitor is the middle**, the **lamp is
  right-back** (x 5.9). A clue nudges ("Something crossed the cold light from the window")
  and never points ("It's on the left").
- Seeded on `day + speciesId`, so the clue is identical for everyone (shareable,
  spoiler-proof) — and **deduped within the day's trio**: no two cards can share a line.
- The region remains the ground truth the hiding-spot search uses (`haunt`), so fairness is
  unchanged; only the wording gets subtler.
Because the clue is no longer a pure function of the species, `DeskGame.start()` takes the
clue text as an argument (the sticky note and the monitor render it).

## 8. Honest per-species percentiles
Per-species boards: `day:{date}:{speciesId}` (zAdd `score: timeMs`) + `sum:{date}:{speciesId}`.
Honesty rules, all load-bearing:
- The field is **hunters who CAUGHT that species today** — the copy says exactly that, because
  a percentile over "everyone who tried" is not what this measures.
- Escaped/lost hunts never enter a board (`caught: false` returns early).
- Practice never submits (unchanged).
- A field of one reports "first hunter on the desk today" — never a fabricated 100%.
- The offline localStorage fallback keeps reporting no percentile (`SOLO`). Don't re-fake it.
Key shape changes, so existing `day:{date}` playtest data is orphaned. Harmless.

## 9. The daily post
A `scheduler` cron (`0 0 * * *`, supported in devvit.json 0.13.7) posts a fresh hunt daily.
**Every post — old or new — is a portal to TODAY's trio.** No per-post day freezing, no
archive, no stale posts, no per-post state. The game stays seeded by UTC date.
Consequence for copy: the reset is UTC midnight (7pm CDT), not "tomorrow", so all
"come back tomorrow" text becomes a **live countdown** ("A new trio surfaces in 6h 12m"),
ticking on the intro, the journal and the index footer.

## 10. Models
- **Tissue box**: recessed slit, printed band, a proper crumpled tissue peak instead of one
  white cube.
- **Pen holder hitbox**: the collider is only the cup (`cyl r0.34 h0.82`), so the pencils —
  visual-only geometry standing 1.2 units above it — are phased through. Add a slim cylinder
  collider over the bundle. It sits above `MAX_CARRY_Y`, so `supportHeight()` will still
  ignore it and nothing starts stacking on the pencil tips.
  `hx/hy/hz` stay the FOOTPRINT (they are the body-centring bookkeeping — changing them
  offsets the prop); only `cols` gains a shape.

## 11. Streak on any catch, once a day
Streak advances on the first catch of ANY of the three species that day, not just the Common.
Guarded on `lastDay !== today`, so three catches still only ever advance it by one. An escape
never advances it. Mirrored in `net.ts` (`lastCommonDay` → `lastDay`, tolerating old saves).
`SolveResult.streakAdvanced` lets the journal say "+1" only when it actually moved.

## Verification
`npm run build`, `npm run type-check`, `npx eslint src --ext .ts` (the template's lint glob is
broken on Windows), then ONE headless pass through boot → intro → hunt → catch → journal →
index, checking the countdown, the badges and the percentile copy. Keep browser tooling to
that single pass.
