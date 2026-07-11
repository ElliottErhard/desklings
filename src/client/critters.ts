// Re-export the shared roster so existing client imports keep working, plus a
// random pick used for non-counting "practice" hunts.
export * from '../shared/daily';
import { SPECIES, Species } from '../shared/daily';

export function pickRandomSpecies(): Species {
  const total = SPECIES.reduce((sum, s) => sum + s.weight, 0);
  let roll = Math.random() * total;
  for (const s of SPECIES) {
    roll -= s.weight;
    if (roll <= 0) return s;
  }
  return SPECIES[0]!;
}
