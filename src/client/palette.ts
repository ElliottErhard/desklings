// Late-night desk palette. Numbers for three.js, strings for the DOM.
//
// The scene is lit by ONE warm lamp against a near-black room, so every surface
// colour here is chosen to sit under warm light: nothing saturated enough to
// shout, and the cool notes (screen, moon) come from the LIGHTS, not the paint.
// Albedo reads much brighter once the lamp hits it — when in doubt, go darker.
export const PAL = {
  bg: 0x0e0c12,

  // Room (set dressing — everything dimmer than the desk).
  wall: 0x211c2b,
  wallTrim: 0x16121d,
  floor: 0x1b1622,
  rug: 0x282031,
  windowFrame: 0x1c1824,
  windowSky: 0x36486b,
  shelfWood: 0x422d1a,

  // Walnut, not orange pine — the desk fills the frame now, so it has to
  // recede instead of dominating.
  deskTop: 0x5e4630,
  deskEdge: 0x402d1e,
  deskMat: 0x1f2229,
  cabinet: 0x4a3220,
  drawerFront: 0x5b3f26,
  drawerInner: 0x2e2116,
  handle: 0x241b14,
  leg: 0x402c1c,

  monitorBody: 0x23252a,
  monitorScreen: 0x3a7ea0,
  keyboardBody: 0x2b2e35,
  keycap: 0xd0d4db,
  mouse: 0x33363d,
  mouseAccent: 0x4a4e57,

  mug: 0xb85446,
  coffee: 0x2f2018,
  book1: 0x99504a,
  book2: 0x496478,
  book3: 0x64815d,
  paper: 0xe4dcc6,

  plantPot: 0x9c6244,
  plant: 0x557f52,
  plantDark: 0x456a43,

  head: 0x2a2d33,
  headPad: 0x3a3e46,

  bottle: 0x4e7f8c,
  bottleCap: 0x27454f,
  tissueBox: 0xc9bda2,

  lampBody: 0x3b4048,
  lampMetal: 0x9aa0a8,
  bulb: 0xffe4b0,

  pen: [0xf2b134, 0x4d7ea8, 0x6b9a6b, 0xc95a54] as number[],
} as const;

export const CSS = {
  text: '#f3ecd8',
  dim: '#b9ad97',
  accent: '#ffcf6b',
  bg: '#14121a',
} as const;
