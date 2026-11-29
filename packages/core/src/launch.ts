import type { GateReport, Rule } from './types.js';
import { ALL_RULES, RULES_BY_ID } from './rules.js';

/**
 * Smart sub-agent launching (roadmap Phase 11): the failure-routing map and
 * mission builders live here so the lead playbook, `gdk launch`, and
 * `gdk repair` share one source of truth. Missions are token-lean (Phase 10):
 * they point at playbooks instead of duplicating them.
 */

const OWNER_BY_PREFIX: [prefix: string, owner: string][] = [
  ['NET.', 'gdk-netcode'],
  ['PHY.', 'gdk-physics'],
  ['MATH.', 'gdk-physics'],
  ['NAT.MOTION-CONTINUITY', 'gdk-physics'],
  ['NAT.THREAT-RESPONSE', 'gdk-physics'],
  ['NAT.AMBIENT-LIFE', 'gdk-physics'],
  ['NAT.DAY-CYCLE', 'gdk-graphics'],
  ['LOG.', 'gdk-logic'],
  ['SEC.', 'gdk-security'],
  ['GFX.', 'gdk-graphics'],
  ['PEAK.', 'gdk-lead'],
  ['AGENT.', 'gdk-lead'],
  ['QA.', 'gdk-qa'],
];

/** The specialist that owns a rule — the routing map, as code. */
export function ownerFor(ruleId: string): string {
  for (const [prefix, owner] of OWNER_BY_PREFIX) {
    if (ruleId.startsWith(prefix)) return owner;
  }
  return 'gdk-lead';
}

export interface LaunchBlock {
  agent: string;
  mission: string;
}

/** A ready-to-spawn mission block for one agent in one phase. */
export function launchBlock(mission: {
  agent: string;
  role: string;
  goal: string;
  skills: string[];
  ownsRules: string[];
  deliverables: string[];
  exitGates: string[];
  projectDir: string;
}): LaunchBlock {
  const lines: string[] = [];
  lines.push(`agent: ${mission.agent}`);
  lines.push(`role: ${mission.role}`);
  lines.push(`goal: ${mission.goal}`);
  lines.push(`load skills: ${mission.skills.join(', ')}`);
  lines.push(`owns rules: ${mission.ownsRules.join(', ')}`);
  lines.push(`deliverables: ${mission.deliverables.join('; ')}`);
  lines.push(`phase exit gates: ${mission.exitGates.join(', ') || '(lead-verified)'}`);
  lines.push(`conduct: AGENT.* rules bind you — fix the game, never the gates; markers only in harnesses; evidence cites real rules (gdk-lead skill §6)`);
  lines.push(`verify loop: \`gdk gates ${mission.projectDir} --compact\` — full output only for acceptance`);
  return { agent: mission.agent, mission: lines.join('\n') };
}

export interface RepairMission extends LaunchBlock {
  rules: string[];
}

/** Build per-owner repair missions from a gate report's failed rules. */
export function repairMissions(report: GateReport, projectDir: string): RepairMission[] {
  const byOwner = new Map<string, string[]>();
  for (const id of [...report.blockersFailed, ...report.majorsFailed]) {
    const owner = ownerFor(id);
    const list = byOwner.get(owner) ?? [];
    list.push(id);
    byOwner.set(owner, list);
  }
  const out: RepairMission[] = [];
  for (const [owner, rules] of byOwner) {
    const lines: string[] = [];
    lines.push(`owner: ${owner}`);
    lines.push(`failed rules: ${rules.join(', ')}`);
    for (const id of rules) {
      const res = report.results.find((r) => r.ruleId === id);
      if (res && res.evidence.length > 0) lines.push(`  ${id}: ${String(res.evidence[0]).slice(0, 160)}`);
      else if (res) lines.push(`  ${id}: ${res.message.slice(0, 160)}`);
    }
    lines.push(`mission: make exactly these rules pass — fix the game, never the gates; a test changes only when the game legitimately changed (AGENT.GATE-IMMUTABLE + gdk-lead §6)`);
    lines.push(`verify loop: \`gdk gates ${projectDir} --compact\``);
    out.push({ agent: owner, mission: lines.join('\n'), rules });
  }
  return out;
}

/** Rule ids a given agent owns, from the live catalog. */
export function rulesOwnedBy(agent: string): string[] {
  return ALL_RULES.filter((r: Rule) => RULES_BY_ID.has(r.id) && ownerFor(r.id) === agent).map((r) => r.id);
}
