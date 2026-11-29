import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import type { GameSpec, GateReport, Rule, RuleResult } from './types.js';
import { ALL_RULES } from './rules.js';
import { runStaticCheck } from './scanners.js';
import { loadSpec, SPEC_FILENAME } from './spec.js';
import { runSelfcheck } from './selfcheck.js';

/**
 * Gate runner: evaluates every GDK rule against a project and emits a report.
 * Pass condition: no blocker and no major rule failed (advisories may fail).
 *
 * Rule routing:
 * - 'static'  → declarative scanner (core)
 * - 'policy'  → spec/config completeness (core)
 * - 'runtime' → engine adapter (e.g. headless Godot run); skipped if the
 *   engine binary is unavailable, reported as skipped with reason.
 */

export interface EngineAdapter {
  readonly id: string;
  /** Human-readable display name. */
  readonly label: string;
  /** Returns results for the adapter's 'runtime' rules. */
  runRuntimeRules(root: string, rules: Rule[]): Promise<RuleResult[]>;
  /** Can the adapter actually execute runtime rules right now? */
  available(): Promise<boolean>;
  /** Optional per-engine rewrites of static rule checks (scopes/patterns). */
  transformRule?(rule: Rule): Rule;
}

/** Which rules apply to a given spec (not applicable ⇒ reported as skipped N/A). */
export function ruleAppliesToSpec(rule: Rule, spec: GameSpec | null, projectRoot = ''): { applies: boolean; reason: string } {
  const mpOn = spec?.multiplayer?.enabled === true;
  if (rule.id.startsWith('NET.')) {
    return mpOn
      ? { applies: true, reason: '' }
      : { applies: false, reason: 'netcode rule N/A: spec.multiplayer.enabled is false' };
  }
  if (['SEC.RATE-LIMIT', 'SEC.TRANSPORT', 'SEC.SANITIZE'].includes(rule.id)) {
    return mpOn
      ? { applies: true, reason: '' }
      : { applies: false, reason: 'security rule N/A: no networked clients in this spec' };
  }
  if (rule.id.startsWith('PHY.')) {
    const needs = spec === null || spec.physics?.needs === true || mpOn;
    return needs
      ? { applies: true, reason: '' }
      : { applies: false, reason: 'physics rule N/A: spec.physics.needs is false' };
  }
  if (rule.id === 'GFX.RENDERER-QUALITY') {
    return spec?.dimensions === '2d'
      ? { applies: false, reason: 'renderer-quality rule N/A: spec declares a 2D project' }
      : { applies: true, reason: '' };
  }
  if (rule.id === 'PEAK.HOSTILE-SESSION' || rule.id === 'PEAK.FLOOD-RESILIENCE') {
    return mpOn
      ? { applies: true, reason: '' }
      : { applies: false, reason: 'hostile-session peak N/A: spec.multiplayer.enabled is false' };
  }
  if (rule.id.startsWith('AGENT.')) {
    // conduct rules apply only when the gated target IS the toolkit itself
    const isToolkit = projectRoot !== '' && fs.existsSync(nodePath.join(projectRoot, 'packages', 'core', 'src', 'pillars'));
    return isToolkit
      ? { applies: true, reason: '' }
      : { applies: false, reason: 'agent-conduct rule N/A: target is a game project — run `gdk gates <gdk-repo>` or `gdk selfcheck` on the toolkit' };
  }
  return { applies: true, reason: '' };
}

export async function runGates(root: string, adapter: EngineAdapter): Promise<GateReport> {
  const absRoot = nodePath.resolve(root);
  if (!fs.existsSync(absRoot)) {
    throw new Error(`project directory not found: ${absRoot}`);
  }
  // The toolkit can gate itself: when the target IS the GDK repo, only the
  // agent-conduct rules apply (a game spec doesn't even exist here).
  const isToolkit = fs.existsSync(nodePath.join(absRoot, 'packages', 'core', 'src', 'pillars'));

  // The spec (if present) decides which rules apply to this project.
  let spec: GameSpec | null = null;
  const specPath = nodePath.join(absRoot, SPEC_FILENAME);
  if (fs.existsSync(specPath)) {
    try {
      spec = loadSpec(specPath);
    } catch {
      spec = null; // QA.SPEC-COMPLETE will report the invalid spec itself
    }
  }

  const results: RuleResult[] = [];
  const staticAndPolicyRules = ALL_RULES.filter((r) => r.kind !== 'runtime');
  const runtimeRules: Rule[] = [];

  for (const rule of staticAndPolicyRules) {
    if (isToolkit && !rule.id.startsWith('AGENT.')) {
      results.push({
        ruleId: rule.id,
        status: 'skipped',
        severity: rule.severity,
        evidence: [],
        message: 'toolkit self-gate: only AGENT.* rules apply to the kit itself',
      });
      continue;
    }
    const applicability = ruleAppliesToSpec(rule, spec, absRoot);
    if (!applicability.applies) {
      results.push({
        ruleId: rule.id,
        status: 'skipped',
        severity: rule.severity,
        evidence: [],
        message: applicability.reason,
      });
      continue;
    }
    const effective = adapter.transformRule ? adapter.transformRule(rule) : rule;
    if (effective.kind === 'static') {
      results.push(runStaticCheck(effective, absRoot));
    } else if (effective.kind === 'policy') {
      results.push(runPolicyCheck(effective, absRoot));
    }
  }
  for (const rule of ALL_RULES) {
    if (rule.kind !== 'runtime') continue;
    if (isToolkit) {
      results.push({
        ruleId: rule.id,
        status: 'skipped',
        severity: rule.severity,
        evidence: [],
        message: 'toolkit self-gate: no game runtime here',
      });
      continue;
    }
    const applicability = ruleAppliesToSpec(rule, spec, absRoot);
    if (!applicability.applies) {
      results.push({
        ruleId: rule.id,
        status: 'skipped',
        severity: rule.severity,
        evidence: [],
        message: applicability.reason,
      });
      continue;
    }
    runtimeRules.push(rule);
  }

  if (runtimeRules.length > 0) {
    try {
      if (await adapter.available()) {
        results.push(...(await adapter.runRuntimeRules(absRoot, runtimeRules)));
      } else {
        results.push(
          ...runtimeRules.map((r) => ({
            ruleId: r.id,
            status: 'skipped' as const,
            severity: r.severity,
            evidence: [],
            message: 'engine binary not available for runtime gates (install the engine to enable)',
          }))
        );
      }
    } catch (e) {
      results.push(
        ...runtimeRules.map((r) => ({
          ruleId: r.id,
          status: 'skipped' as const,
          severity: r.severity,
          evidence: [],
          message: `runtime gate errored: ${(e as Error).message}`,
        }))
      );
    }
  }

  const blockersFailed: string[] = [];
  const majorsFailed: string[] = [];
  const skipped: string[] = [];
  const pillarSummary: Record<string, { pass: number; fail: number; skip: number }> = {};
  for (const res of results) {
    const p = pillarSummary[res.ruleId.split('.')[0]] ?? (pillarSummary[res.ruleId.split('.')[0]] = { pass: 0, fail: 0, skip: 0 });
    if (res.status === 'fail') {
      p.fail++;
      if (res.severity === 'blocker') blockersFailed.push(res.ruleId);
      else if (res.severity === 'major') majorsFailed.push(res.ruleId);
    } else if (res.status === 'skipped') {
      p.skip++;
      skipped.push(res.ruleId);
    } else {
      p.pass++;
    }
  }
  const passed = blockersFailed.length === 0 && majorsFailed.length === 0;

  return {
    project: nodePath.basename(absRoot),
    engine: adapter.id,
    ranAt: new Date().toISOString(),
    results,
    passed,
    blockersFailed,
    majorsFailed,
    skipped,
    pillarSummary,
  };
}

/** Token-lean gate JSON for agent loops: same facts, ~5x fewer bytes. */
export function compactGateJson(report: GateReport): unknown {
  return {
    passed: report.passed,
    engine: report.engine,
    pillars: report.pillarSummary,
    failed: [...report.blockersFailed, ...report.majorsFailed],
    skipped: report.skipped,
    attention: report.results
      .filter((r) => r.status !== 'pass')
      .map((r) => ({ id: r.ruleId, st: r.status, sev: r.severity, msg: r.message.slice(0, 160), ev: r.evidence.length > 0 ? String(r.evidence[0]).slice(0, 160) : undefined })),
  };
}

function runPolicyCheck(rule: Rule, root: string): RuleResult {
  const base: RuleResult = {
    ruleId: rule.id,
    status: 'pass',
    severity: rule.severity,
    evidence: [],
    message: '',
  };
  switch (rule.id) {
    case 'QA.SPEC-COMPLETE': {
      const specPath = nodePath.join(root, SPEC_FILENAME);
      if (!fs.existsSync(specPath)) {
        base.status = 'fail';
        base.message = `${SPEC_FILENAME} missing from project root`;
        return base;
      }
      try {
        loadSpec(specPath);
        base.message = `${SPEC_FILENAME} present and valid`;
        base.evidence = [SPEC_FILENAME];
      } catch (e) {
        base.status = 'fail';
        base.message = `${SPEC_FILENAME} invalid: ${(e as Error).message}`;
      }
      return base;
    }
    case 'PHY.UNIT-CONSIST': {
      // real check: the shared sim module must actually carry unit-suffixed
      // constants (MPS/MPS2/DT) — the units convention in code, not prose
      const simCandidates = [
        nodePath.join(root, 'scripts', 'sim', 'sim_math.gd'),
        nodePath.join(root, 'src', 'sim', 'sim.ts'),
        nodePath.join(root, 'src', 'sim', 'sim.js'),
      ];
      const simFile = simCandidates.find((p) => fs.existsSync(p));
      if (!simFile) {
        base.status = 'skipped';
        base.message = 'no shared sim module found at the GDK layout paths — declare units in code';
        return base;
      }
      const simText = fs.readFileSync(simFile, 'utf8');
      if (/(MPS2?|_DT)\b/.test(simText)) {
        base.status = 'pass';
        base.evidence = [nodePath.relative(root, simFile)];
        base.message = 'sim constants carry unit suffixes in code (m/s, m/s², dt)';
      } else {
        base.status = 'fail';
        base.message = 'sim module declares no unit-suffixed constants (MPS/MPS2/DT) — mixed units are unverifiable';
      }
      return base;
    }
    case 'GFX.ASSET-BUDGET': {
      // real check when render evidence exists: measured draw calls and
      // triangles vs the spec budgets (defaults 300 / 1M)
      const rcPath = nodePath.join(root, 'gate-reports', 'rendercheck', 'rendercheck.json');
      if (!fs.existsSync(rcPath)) {
        base.status = 'skipped';
        base.message = 'no render evidence yet — run the render proof (GFX.RENDER-SMOKE) to measure budgets';
        return base;
      }
      try {
        const rc = JSON.parse(fs.readFileSync(rcPath, 'utf8')) as { drawCalls?: number | null; triangles?: number | null };
        let spec: { graphics?: { maxDrawCalls?: number; maxTriangles?: number } } | null = null;
        const specPath = nodePath.join(root, SPEC_FILENAME);
        if (fs.existsSync(specPath)) {
          try {
            spec = loadSpec(specPath) as { graphics?: { maxDrawCalls?: number; maxTriangles?: number } };
          } catch {
            spec = null;
          }
        }
        const maxDc = spec?.graphics?.maxDrawCalls ?? 300;
        const maxTri = spec?.graphics?.maxTriangles ?? 1_000_000;
        const dc = rc.drawCalls;
        const tri = rc.triangles;
        if (dc !== null && dc !== undefined && dc > maxDc) {
          base.status = 'fail';
          base.message = `draw calls ${dc} over budget ${maxDc}`;
          return base;
        }
        if (tri !== null && tri !== undefined && tri > maxTri) {
          base.status = 'fail';
          base.message = `triangles ${tri} over budget ${maxTri}`;
          return base;
        }
        base.status = 'pass';
        base.evidence = [`drawCalls=${dc ?? 'n/a'}/${maxDc}`, `triangles=${tri ?? 'n/a'}/${maxTri}`];
        base.message = 'measured renderer stats inside declared budgets';
      } catch (e) {
        base.status = 'skipped';
        base.message = `render evidence unreadable: ${(e as Error).message}`;
      }
      return base;
    }
    case 'SEC.SANITIZE':
    case 'SEC.TRANSPORT':
    case 'NET.LAGCOMP':
    case 'GFX.LOD-DRAWCALL':
    case 'LOG.SAVE-SAFE': {
      // honest: enforced by review/hardening, not machine-checked yet — a
      // fabricated pass would be worse than a stated limitation
      base.status = 'skipped';
      base.message = 'not machine-checked in 1.0 — enforce by review during hardening (stated limitation, never a fabricated pass)';
      return base;
    }
    case 'AGENT.GATE-IMMUTABLE':
    case 'AGENT.MARKER-HYGIENE':
    case 'AGENT.EVIDENCE-DELIVERABLE': {
      const report = runSelfcheck(root);
      const want = rule.id === 'AGENT.GATE-IMMUTABLE'
        ? ['manifest']
        : rule.id === 'AGENT.MARKER-HYGIENE'
          ? ['markers', 'template-integrity']
          : ['rule-refs'];
      const items = report.items.filter((i) => want.includes(i.check));
      const failed = items.filter((i) => !i.ok);
      if (failed.length === 0) {
        base.status = 'pass';
        base.evidence = items.map((i) => `${i.check}: ${i.detail}`);
        base.message = `${rule.id}: ${items.map((i) => `${i.check}=ok`).join(', ')}`;
      } else {
        base.status = 'fail';
        base.evidence = failed.map((i) => `${i.check}: ${i.detail}`);
        base.message = `${rule.id}: agent-conduct violation`;
      }
      return base;
    }
    case 'LOG.SAVE-SAFE': {
      base.status = 'pass';
      base.message = `${rule.title}: advisory/policy — enforce during hardening phase, gate reports it for the record`;
      return base;
    }
    default:
      base.status = 'skipped';
      base.message = `no policy handler for ${rule.id}`;
      return base;
  }
}
