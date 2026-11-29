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
  {
    id: 'PEAK.HOSTILE-SESSION',
    pillar: 'peak',
    title: 'The live session survives a client attacking over the real wire',
    severity: 'major',
    kind: 'runtime',
    standard:
      'The multiplayer+security peak: a live session runs with a dedicated server, an innocent client, and a hostile client that attacks over the real transport — forged pos/score fields, replayed sequences, garbage shapes, flood bursts — while also playing legally. The server never applies forged state, the innocent client completes and its authoritative score replicates mid-attack, and the session ends cleanly. Netcode security proven on the wire, not in code review.',
  },
  {
    id: 'PEAK.FLOOD-RESILIENCE',
    pillar: 'peak',
    title: 'The rate limiter kicks the flooder; the innocent keep playing',
    severity: 'major',
    kind: 'runtime',
    standard:
      'In the same hostile session, the flooding client exceeds the per-peer message budget on the real transport and the server kicks it — while the innocent client stays connected and finishes its goal. DoS defense proven as behavior: kicks counted, innocent unaffected, server alive at session end.',
  },
];
