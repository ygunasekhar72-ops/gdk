import type { Rule } from '../types.js';

/**
 * PEAK — roadmap Phase 05: Graphics + Naturalism + Physics + Mathematics
 * held together at maximum quality. These rules check the pillars UNDER
 * EACH OTHER: rendering truth at every phase of the living day, and the
 * physics/naturalism truths while the world is at maximum life pressure.
 */
export const peakRules: Rule[] = [
  {
    id: 'PEAK.PHASE-SWEEP',
    pillar: 'peak',
    title: 'Every phase of the day passes the render proof',
    severity: 'blocker',
    kind: 'runtime',
    standard:
      'The headless render proof runs across the declared day-cycle phases (dawn, noon, dusk, night boot-states) in one run: each phase must render non-degenerate frames inside the luminance band, stay inside draw-call/triangle budgets, keep live motion, and produce zero console errors. A game that looks broken at midnight does not ship.',
  },
  {
    id: 'PEAK.STORM-TRUTHS',
    pillar: 'peak',
    title: 'Physics and naturalism truths hold under maximum life pressure',
    severity: 'major',
    kind: 'runtime',
    standard:
      'The physics truths (clamped, finite, continuous) and naturalism truths (no teleport, no snap) are re-proven while the world is under threat storm — every car moving fast through the ambient population, all flee behaviors active at once. Peak load must not destabilize the sim.',
  },
];
