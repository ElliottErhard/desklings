# Desklings

**Something is hiding on your desk. Find it.**

![Tonight's hunt — three clue cards over a lamp-lit 3D desk](docs/media/intro.jpeg)

A daily hidden-object hunt for Reddit, built on
[Devvit](https://developers.reddit.com/). Every day, three desklings — one
Common, one Rare, one Legendary — burrow into a cluttered 3D workstation. You get
a one-line clue about *where* on the desk each one is lurking. Everything else is
your problem.

The hook: **you have to actually rummage.** The desk is a real physics toy. Books
stack, mugs tip and spill, papers slide, a shoved bottle skitters into its
neighbours. The critter is hidden by genuine 3D occlusion — no outline, no
telegraph, no shimmer — and it takes on the colour of whatever it's hiding behind.
The only way to find it is to pick things up and put them somewhere else. Spot it,
click it, catch it.

Knock something off the desk and it costs you a heart — three hearts, and the
clock never stops. The desk lamp is a real switch, and turning it off is a real
tactic: in the dark, a deskling's eyes give it away.

![Mid-hunt: the desk half dug through, pen cup spilled, clue pinned above](docs/media/hunt.jpeg)

## The daily

- **Three critters a day**, shared by everyone, seeded from the date. Rarer ones
  are smaller, blend in harder, and get less clock — the Legendary is a 60-second,
  one-shot hunt. Miss it and it's gone until the reset.
- **Spoiler-proof:** the critter and its clue are the same for everyone, but the
  exact hiding spot is rolled per-player — so you can't be told the answer in the
  comments.
- **Streak** on your first catch of the day, an **index** of all fifteen species,
  and a **per-species daily ranking on time** — how many of today's successful
  hunters you beat.
- Caught all three? Practice mode reshuffles the desk as many times as you like.

## Built with

- [Devvit](https://developers.reddit.com/) — Reddit's developer platform
- [three.js](https://threejs.org/) — the 3D desk, rendered in a webview
- [cannon-es](https://pmndrs.github.io/cannon-es/) — rigid-body physics for every
  prop on the desk
- [Hono](https://hono.dev/) + Redis — the daily state, streaks, Dex, and ranking
- [Vite](https://vite.dev/) and [TypeScript](https://www.typescriptlang.org/)

Every object on the desk is **authored in code** — there are no external models,
textures, or images anywhere in this project. The whole scene is geometry and
canvas-drawn textures, and all the sound is synthesized in WebAudio at runtime.

## Running it

Requires Node 22+.

```sh
npm install
npm run login     # connect the CLI to your Reddit account
npm run dev       # devvit playtest against your test subreddit
```

To play the game loop locally without Devvit — the webview is plain three.js, and
the client falls back to `localStorage` when there's no server:

```sh
npm run build
cd dist/client && python -m http.server 8099   # then open /game.html
```

## Commands

- `npm run build` — build the client and server
- `npm run dev` — playtest live on Reddit
- `npm run deploy` — type-check, lint, and upload a new version
- `npm run launch` — deploy and publish for review
- `npm run type-check` — `tsc --build`

## License

BSD-3-Clause.
