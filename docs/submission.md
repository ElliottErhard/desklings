# Devpost submission draft — Desklings

Paste-ready copy for the Devpost form. Edit freely; every claim below is true of the
shipped build (verified 2026-07-14). The judging criteria this is written against:
**the hook**, retention mechanics, polish, and Devvit integration.

---

## Elevator pitch (the one-liner field)

> Three critters hide on a lamp-lit 3D desk every day. You get one oblique clue each —
> then you dig. Real physics, real occlusion, no highlights, no telegraphs. Spot it,
> tap it, catch it.

## Inspiration

Hidden-object games usually cheat: the "hidden" thing shimmers, or a hint arrow solves
the puzzle for you. We wanted the honest version — a thing that is genuinely concealed
by real 3D occlusion, behind objects you have to actually move. The fantasy is simple
and universal: *something just scurried behind your coffee mug.*

## What it does

Every day at UTC midnight, three desklings — one Common, one Rare, one Legendary —
hide on a cluttered late-night desk. Everyone on Reddit gets the same trio and the
same three clues, seeded from the date. Then it stops being fair:

- **You have to rummage.** ~36 props are cannon-es rigid bodies. Books stack and are
  excavated a layer at a time, mugs tip and spill, a shoved bottle skitters into its
  neighbours. The critter hides behind things, camouflaged toward the colour of
  whatever it's hiding on. Nothing points it out.
- **The desk lamp is a tool.** Turn it off and the room goes genuinely dark — and the
  deskling's emissive eyes give it away.
- **Stakes.** Knock three things off the desk and it escapes. The clock ramps *down*
  with rarity (120/90/60s), and the Legendary is one-shot: lose it and it's gone until
  the reset. Losing shows you where it was — through the clutter — so a loss teaches.

### The hook / retention spine

- **Daily trio** shared by everyone — but **spoiler-proof**: the clue is shared, the
  exact hiding spot is rolled per player, so the comments can't spoil the hunt (and
  results ARE comparable there — the share text is dated, Wordle-style).
- **Streak** on your first catch of the day. It can never die to a physics accident —
  the Common is retryable, but retries carry the clock, and the day is ranked on time.
- **A 15-species index** that can only be filled by daily catches (three surface per
  day), so completing it is necessarily a many-day chase.
- **An honest percentile.** Per-species daily boards, ranked on time. The field is the
  hunters who *caught* it; if you're the only one, it says "you're the first" instead
  of inventing "faster than 100%". Offline play never fakes a number.
- **The post is a door, not a snapshot.** A scheduler cron posts daily, but every
  Desklings post — old or new — opens *today's* hunt. There is no stale post in the
  feed pointing at a day that's over, and every screen counts down to the real reset.

## How we built it

- **Devvit Web** (Reddit's developer platform): webview client, Hono server, Redis for
  streaks / index / per-species daily leaderboards, scheduler for the daily post.
- **three.js** for the desk; **cannon-es** for rigid-body physics (pure JS — no wasm
  bundling risk inside the Reddit webview).
- **Everything is authored in code.** No external models, textures, or images — the
  whole scene is geometry plus canvas-drawn textures, and every sound (including the
  generative late-night music bed) is synthesized in WebAudio at runtime. The shipped
  asset payload is zero files.

## Challenges

- **Hiding spots are verified, never assumed.** A spot is only legal if raycasts prove
  the critter is invisible from the *entire* camera-roam envelope — otherwise sweeping
  the mouse finds it with zero rummaging.
- **Phones get their own desk.** A wide desk in a tall frame becomes a strip in a sea
  of wall — no camera setting fixes the *shape* of the problem. Portrait gets a second
  authored layout (deeper than it is wide), and the camera solves its own fit so every
  prop stays reachable at any aspect ratio Reddit embeds us at. An off-screen hiding
  spot is an unwinnable hunt, so this is fairness, not cosmetics.
- **The frame is draw-call bound on phones**, not physics-bound (measured: 43 bodies
  step in 1.2ms; 362 draw calls was the real cost). Merged the Rubik's cube's 54
  sticker meshes to one per colour, instanced the 48 keycaps, merged plant foliage and
  notebook rings — 23 → 32+ FPS on a throttled phone-class profile.
- **Scoring that doesn't fight the game.** The first leaderboard ranked on fewest
  moves — which crowned whoever touched the physics toy *least*. The day is ranked on
  time now; moves survive only as a flavour title.

## Accomplishments

The thing we set out to prove: a hunt with **no telegraphs at all** — no shimmer, no
outline, no hint pin — can still be fair, because the fairness lives in verified
occlusion, an honest clue, and stakes that teach instead of punish.

## What's next

Community hides (players stash a deskling for their subreddit to find), weekly meta,
more species — the roster and daily-trio design scale without making any single day
longer.

## For judges: fastest way to see it

1. Open a Desklings post → **How to play** is one screen → pick the **Common** card.
2. Dig. Try tipping the mug, typing on the keyboard, tapping the phone — the desk is
   alive. Turn the lamp off.
3. Catch it (or lose — the defeat reveal is worth seeing). Check the **Deskling
   index** for the collection/retention loop.
