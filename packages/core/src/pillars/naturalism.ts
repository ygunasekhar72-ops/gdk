import type { Rule } from '../types.js';

/**
 * NATURALISM — the world feels alive and behaves naturally.
 * Depends on physics + mathematics (roadmap Phase 04): ambient agents are
 * continuous (physics), their decisions are seeded and bounded (maths), and
 * nothing teleports, snaps, or clips.
 */
export const naturalismRules: Rule[] = [
  {
    id: 'NAT.MOTION-CONTINUITY',
    pillar: 'naturalism',
    title: 'Nothing teleports — motion is continuous',
    severity: 'major',
    kind: 'runtime',
    standard:
      'Every agent (ambient and player-driven) moves continuously: per-tick displacement never exceeds the declared max speed for that agent, and heading changes never exceed the declared turn rate. Proven tick-by-tick over long runs, idle and under threats.',
  },
  {
    id: 'NAT.THREAT-RESPONSE',
    pillar: 'naturalism',
    title: 'Ambient agents react to threats — and recover',
    severity: 'major',
    kind: 'runtime',
    standard:
      'Ambient agents respond to declared threats per their behavior spec: inside the threat radius they steer away (velocity has a positive away-component), and once the threat is gone they resume wandering (speed back to the walk band). Both directions are proven headlessly.',
  },
  {
    id: 'NAT.AMBIENT-LIFE',
    pillar: 'naturalism',
    title: 'The world is alive without the player',
    severity: 'major',
    kind: 'runtime',
    standard:
      'With zero player input, ambient agents keep living: over a long idle run each ambient agent travels a real path (no frozen statues), stays inside the world bounds, and the population keeps moving. A dead world is a broken world.',
  },
  {
    id: 'NAT.DAY-CYCLE',
    pillar: 'naturalism',
    title: 'Time passes — deterministic day cycle',
    severity: 'major',
    kind: 'runtime',
    standard:
      'Games with a declared day cycle drive it as a pure function of tick: same tick + seed gives the same lighting state, the period wraps exactly, and every parameter (sun elevation, palette, emissive boost) stays inside its declared band at every tick of the cycle.',
  },
];
