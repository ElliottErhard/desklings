// Shared between client and server so the "daily critter" is identical for
// everyone on a given day and the server can validate the collection.

export type Rarity = 'Common' | 'Uncommon' | 'Rare';
export type Category = 'dark' | 'warm' | 'paper' | 'green' | 'tech';

export type Species = {
  id: string;
  name: string;
  rarity: Rarity;
  color: number;
  shade: number;
  weight: number;
  likes: Category;
  blurb: string;
};

export const SPECIES: Species[] = [
  { id: 'dustling', name: 'Dustling', rarity: 'Common', color: 0xbcae97, shade: 0x968970, weight: 30, likes: 'paper', blurb: 'A shy ball of desk fluff. Sneezes glitter.' },
  { id: 'clipling', name: 'Clipling', rarity: 'Common', color: 0x9fb0bd, shade: 0x788894, weight: 30, likes: 'dark', blurb: 'Woven from tangled paperclips. Always a little cold.' },
  { id: 'crumbz', name: 'Crumbz', rarity: 'Uncommon', color: 0xd0954f, shade: 0xa5723a, weight: 20, likes: 'warm', blurb: 'Lives off forgotten snacks. Insufferably smug.' },
  { id: 'inkwisp', name: 'Inkwisp', rarity: 'Uncommon', color: 0x6f7bd6, shade: 0x515bb0, weight: 12, likes: 'tech', blurb: 'A spilled thought that learned how to run.' },
  { id: 'glimmer', name: 'Glimmer', rarity: 'Rare', color: 0x54d3c2, shade: 0x2fa091, weight: 5, likes: 'green', blurb: 'Hums faintly. Your lost things gather where it sleeps.' },
  { id: 'ember', name: 'Ember', rarity: 'Rare', color: 0xff9a52, shade: 0xe06f2f, weight: 3, likes: 'warm', blurb: 'Warm to the touch. Naps in the steam off your coffee.' },
];

export const RARITY_HEX: Record<Rarity, string> = {
  Common: '#b9ad97',
  Uncommon: '#7fd0a0',
  Rare: '#ffcf6b',
};

export const CLUE: Record<Category, string> = {
  dark: 'It only stirs somewhere dark and shut away.',
  warm: 'You can hear it purring near something warm.',
  paper: 'It likes to nest in paper and stationery.',
  green: "It's drawn to the one green thing on the desk.",
  tech: 'It hides where the machines hum.',
};

export function speciesById(id: string): Species {
  return SPECIES.find((s) => s.id === id) ?? SPECIES[0]!;
}

export function clueFor(sp: Species): string {
  return CLUE[sp.likes];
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

// The one critter everyone hunts on a given day.
export function dailySpecies(day: string): Species {
  const rng = mulberry32(hashStr(`deskling:${day}`));
  const total = SPECIES.reduce((sum, s) => sum + s.weight, 0);
  let roll = rng() * total;
  for (const s of SPECIES) {
    roll -= s.weight;
    if (roll <= 0) return s;
  }
  return SPECIES[0]!;
}
