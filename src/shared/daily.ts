// Shared between client and server so the "daily critter" is identical for
// everyone on a given day and the server can validate the collection.

export type Rarity = 'Common' | 'Rare' | 'Legendary';
// `Category` is now FLAVOUR ONLY (blurbs, species character). It used to drive
// the hiding spot, but each category held just 2-3 props, so naming one in the
// clue collapsed the search to a couple of objects — a lookup, not a hunt.
export type Category = 'dark' | 'warm' | 'paper' | 'green' | 'tech';
// The clue now names a REGION of the desk instead: a neighbourhood of ~10 props
// to rummage through rather than a pair to check.
export type Region = 'left' | 'middle' | 'right';

// The three tiers, in display order.
export const TIERS: Rarity[] = ['Common', 'Rare', 'Legendary'];

export type Species = {
  id: string;
  name: string;
  rarity: Rarity;
  color: number;
  shade: number;
  weight: number;
  likes: Category;
  // Where on the desk this species tends to lurk. Fixed per species, so the
  // daily clue is the same for everybody (shareable, spoiler-proof) while the
  // exact hiding spot stays per-player random within that region.
  haunt: Region;
  blurb: string;
};

// The roster is the RETENTION SPINE. Only three species surface on a given day (one
// per tier, `dailyTrio`), and a species is only catchable on a day it surfaces — so
// completing the index is necessarily a many-day job, and the daily trio is a reason
// to come back rather than a task to grind out in one sitting. Adding species makes
// the chase longer; it does not make any single day longer.
//
// Every species needs a silhouette in `addSpeciesFeatures()` (scene.ts) or it ships as
// a palette swap of the base blob, which defeats the point of collecting it.
export const SPECIES: Species[] = [
  // Common — the accessible daily anchor.
  { id: 'dustling', name: 'Dustling', rarity: 'Common', color: 0xbcae97, shade: 0x968970, weight: 30, likes: 'paper', haunt: 'left', blurb: 'A shy ball of desk fluff. Sneezes glitter.' },
  { id: 'clipling', name: 'Clipling', rarity: 'Common', color: 0x9fb0bd, shade: 0x788894, weight: 30, likes: 'dark', haunt: 'middle', blurb: 'Woven from tangled paperclips. Always a little cold.' },
  { id: 'crumbz', name: 'Crumbz', rarity: 'Common', color: 0xd0954f, shade: 0xa5723a, weight: 25, likes: 'warm', haunt: 'right', blurb: 'Lives off forgotten snacks. Insufferably smug.' },
  { id: 'smudge', name: 'Smudge', rarity: 'Common', color: 0xc3b3ce, shade: 0x8f819c, weight: 26, likes: 'paper', haunt: 'middle', blurb: 'Eraser dust that learned to sulk. Leaves grey fingerprints.' },
  { id: 'sprout', name: 'Sprout', rarity: 'Common', color: 0x9dc98a, shade: 0x6d9a5c, weight: 24, likes: 'green', haunt: 'right', blurb: 'Drops a leaf every time you startle it. It has many leaves.' },
  // Rare — a tougher bonus chase.
  { id: 'inkwisp', name: 'Inkwisp', rarity: 'Rare', color: 0x6f7bd6, shade: 0x515bb0, weight: 15, likes: 'tech', haunt: 'middle', blurb: 'A spilled thought that learned how to run.' },
  { id: 'glimmer', name: 'Glimmer', rarity: 'Rare', color: 0x54d3c2, shade: 0x2fa091, weight: 12, likes: 'green', haunt: 'right', blurb: 'Hums faintly. Your lost things gather where it sleeps.' },
  { id: 'sparkfly', name: 'Sparkfly', rarity: 'Rare', color: 0x5ad0e0, shade: 0x2f9fb0, weight: 12, likes: 'tech', haunt: 'left', blurb: 'A loose spark that never found its wire.' },
  { id: 'staplet', name: 'Staplet', rarity: 'Rare', color: 0xc2cad2, shade: 0x88919b, weight: 11, likes: 'tech', haunt: 'right', blurb: 'Bites once, then spends the rest of the day regretting it.' },
  { id: 'lampmoth', name: 'Lampmoth', rarity: 'Rare', color: 0xe8d7a8, shade: 0xb5a074, weight: 10, likes: 'warm', haunt: 'left', blurb: 'Circles the lamp all night and calls it a career.' },
  // Legendary — small, well-hidden, hints latest.
  { id: 'ember', name: 'Ember', rarity: 'Legendary', color: 0xff9a52, shade: 0xe06f2f, weight: 5, likes: 'warm', haunt: 'right', blurb: 'Warm to the touch. Naps in the steam off your coffee.' },
  { id: 'aurora', name: 'Aurora', rarity: 'Legendary', color: 0x8affc8, shade: 0x3fd0a0, weight: 4, likes: 'green', haunt: 'left', blurb: 'Sheds a soft light. Only the patient ever meet it.' },
  { id: 'nocturne', name: 'Nocturne', rarity: 'Legendary', color: 0x9a86e0, shade: 0x6a56b0, weight: 4, likes: 'dark', haunt: 'middle', blurb: 'A pocket of midnight. Blinks with borrowed stars.' },
  { id: 'quill', name: 'Quill', rarity: 'Legendary', color: 0xd9aee4, shade: 0xa276b0, weight: 4, likes: 'paper', haunt: 'middle', blurb: 'Writes one true sentence a year and hides until it comes.' },
  { id: 'glitch', name: 'Glitch', rarity: 'Legendary', color: 0x7ce0ff, shade: 0x36a3c8, weight: 3, likes: 'tech', haunt: 'left', blurb: 'Lives in the monitor. Sometimes forgets to stay there.' },
];

export const RARITY_HEX: Record<Rarity, string> = {
  Common: '#b9ad97',
  Rare: '#6fc0ff',
  Legendary: '#ffb44a',
};

// Deliberately vague: a region, not an object. It should send you rummaging
// through a corner of the desk, not point at the one green thing.
export const CLUE: Record<Region, string> = {
  left: 'Something shifted over in the clutter on the left.',
  middle: "It's holed up in the mess in the middle, near the screen.",
  right: 'You keep catching a rustle away to the right.',
};

export function speciesById(id: string): Species {
  return SPECIES.find((s) => s.id === id) ?? SPECIES[0]!;
}

export function clueFor(sp: Species): string {
  return CLUE[sp.haunt];
}

// UTC calendar day, e.g. "2026-07-10".
export function dayKey(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Pick one species of a given tier, weighted, seeded per day+tier so every
// player gets the same trio on the same day.
function pickTier(day: string, tier: Rarity): Species {
  const pool = SPECIES.filter((s) => s.rarity === tier);
  const rng = mulberry32(hashStr(`deskling:${day}:${tier}`));
  const total = pool.reduce((sum, s) => sum + s.weight, 0);
  let roll = rng() * total;
  for (const s of pool) {
    roll -= s.weight;
    if (roll <= 0) return s;
  }
  return pool[0]!;
}

// The three critters everyone hunts on a given day — one per tier.
export function dailyTrio(day: string): Species[] {
  return TIERS.map((t) => pickTier(day, t));
}
