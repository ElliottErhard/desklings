// Cozy, cohesive workstation palette. Numbers for three.js, strings for the DOM.
export const PAL = {
  bg: 0x14121a,

  // Room (set dressing — everything dimmer than the desk).
  wall: 0x262032,
  wallTrim: 0x191521,
  floor: 0x211b28,
  rug: 0x2e2537,
  windowFrame: 0x1c1824,
  windowSky: 0x36486b,
  shelfWood: 0x50361f,

  deskTop: 0x7d5836,
  deskEdge: 0x5a3d24,
  deskMat: 0x24272f,
  cabinet: 0x5a3d24,
  drawerFront: 0x6d4c2e,
  drawerInner: 0x38281b,
  handle: 0x2a2018,
  leg: 0x4e3620,

  monitorBody: 0x23252a,
  monitorScreen: 0x3a7ea0,
  keyboardBody: 0x2b2e35,
  keycap: 0xd0d4db,
  mouse: 0x33363d,
  mouseAccent: 0x4a4e57,

  mug: 0xcf5a4e,
  coffee: 0x2f2018,
  book1: 0xc25a4f,
  book2: 0x4d7ea8,
  book3: 0x6f9a6b,
  paper: 0xf0e9d6,

  plantPot: 0xb5714a,
  plant: 0x5f9a5a,
  plantDark: 0x4d8149,

  head: 0x2a2d33,
  headPad: 0x3a3e46,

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
