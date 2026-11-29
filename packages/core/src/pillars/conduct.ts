import type { Rule } from '../types.js';

/**
 * CONDUCT — Rules and Regulations for agents (roadmap Phase 09).
 * How launched agents behave is enforced, not assumed: gate definitions are
 * locked behind a committed manifest, pass-markers live only where proof is
 * produced, and evidence lines cannot reference rules that do not exist.
 * These rules apply when the gated target IS the toolkit itself — the kit
 * can gate itself (`gdk gates <gdk-repo>` or `gdk selfcheck`).
 */
export const conductRules: Rule[] = [
  {
    id: 'AGENT.GATE-IMMUTABLE',
    pillar: 'conduct',
    title: 'Gate definitions are locked behind a committed manifest',
    severity: 'blocker',
    kind: 'policy',
    standard:
      'The rule catalog (ids, severities, kinds) must match gdk-standards.json exactly. Deleting a rule, downgrading a severity, or softening a kind without regenerating the manifest is a violation — gate changes must be explicit, reviewable manifest diffs, never silent edits. Fix the game, never the gates.',
  },
  {
    id: 'AGENT.MARKER-HYGIENE',
    pillar: 'conduct',
    title: 'Pass markers live only where proof is produced',
    severity: 'blocker',
    kind: 'policy',
    standard:
      'GDK pass markers (GDK:ALL-TESTS-PASS, GDK:NET-SESSION-PASS, GDK:PEAK-SESSION-PASS, GDK:RENDERCHECK-PASS) may appear only inside test/session harnesses. A marker printed by sim, net, or render code is gate-gaming. Template integrity is part of this check: authoritative markers present, session harnesses shipped.',
  },
  {
    id: 'AGENT.EVIDENCE-DELIVERABLE',
    pillar: 'conduct',
    title: 'Evidence lines reference real rules',
    severity: 'major',
    kind: 'policy',
    standard:
      'Every GDK:OK evidence line that names a rule (… (PHY.DETERMINISM)) must reference a rule that exists in the catalog. Evidence invented for rules that do not exist — or rule IDs misspelled in suites — is a conduct violation: honest reports cite real, cataloged rules.',
  },
];
