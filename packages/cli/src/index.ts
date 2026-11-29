#!/usr/bin/env node
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import {
  loadSpec,
  planTeam,
  runGates,
  runRenderCheck,
  runSelfcheck,
  runDoctor,
  runPlaytest,
  runE2E,
  compactGateJson,
  launchBlock,
  repairMissions,
  godotAdapter,
  adapterForProject,
  ALL_RULES,
  type EngineAdapter,
  type GameSpec,
  type GateReport,
  type Rule,
  type RuleResult,
} from '@gdk/core';

const VERSION = '1.0.0';

function usage(): string {
  return `GDK — Game Development Kit for AI agents (v${VERSION})

USAGE
  gdk new <name> [--dir <path>]          Scaffold a Godot multiplayer arena project from the GDK template
  gdk plan [--spec <file|'-'>]           Print the agent team plan (phases + roster) for a spec
  gdk launch <spec> [--phase n|name]     Ready-to-spawn mission blocks for one phase's agents
                                         [--dir <projectDir>]
  gdk repair <projectDir>                Failed gates → per-owner repair missions (exit 1 if failing)
  gdk gates <projectDir> [--json]        Run all GDK quality gates against a project
                                         [--compact] token-lean output for agent loops
  gdk rendercheck <projectDir> [--json]  Headless render proof (GFX.RENDER-SMOKE): screenshots,
                                         [--url u] [--min-fps n] [--module-path dir]   FPS, draw calls, motion, errors
  gdk selfcheck [gdkRepoDir]             Agent-conduct integrity: gate manifest, marker hygiene,
                                         template integrity, evidence rule-refs (AGENT.* rules)
  gdk doctor                             Environment diagnostic: node/godot/playwright/display/git —
                                         what works on this machine (Linux-first, CI-aware)
  gdk playtest <projectDir> [--json]     An agent PLAYS the built game (keyboard-only bot) and
                                         [--max-seconds n] [--module-path dir]   reports per-pillar gaps: logic/physics/naturalism/
                                         graphics/security — evidence screenshots kept
  gdk e2e <spec> [--dir <freshDir>]      The whole pipeline in one command: plan → scaffold →
                                         [--skip-playtest] [--out report.md]   53 gates → render proof → agent playtest → honest report
  gdk standards [pillar]                 Print rule catalog (all | graphics|physics|naturalism|peak|conduct|logic|multiplayer|security|qa)
                                         [--json]  emit the catalog as JSON (the standards manifest)

EXAMPLES
  gdk new coin-arena --dir ./coin-arena
  gdk plan --spec ./coin-arena/gdk.game.json
  gdk gates ./coin-arena
`;
}

function argValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  if (i < 0) return undefined;
  return args[i + 1];
}

function readSpecArg(args: string[]): GameSpec {
  const specArg = argValue(args, '--spec');
  if (!specArg || specArg === '-') {
    const raw = fs.readFileSync(0, 'utf8');
    return loadSpec(raw);
  }
  return loadSpec(specArg);
}

function renderPlanMarkdown(plan: ReturnType<typeof planTeam>): string {
  const lines: string[] = [];
  lines.push(`# GDK Team Plan — ${plan.project} (${plan.engine})`);
  lines.push('');
  lines.push('## Phases');
  for (const p of plan.phases) {
    lines.push(`### ${p.name}`);
    lines.push(`- **Goal:** ${p.goal}`);
    lines.push(`- **Agents:** ${p.agents.join(', ')}`);
    lines.push(`- **Exit gates:** ${p.exitGates.length > 0 ? p.exitGates.join(', ') : '(none)'}`);
    lines.push('');
  }
  lines.push('## Roster');
  for (const a of plan.roster) {
    lines.push(`### ${a.agent} — ${a.role}`);
    lines.push(`- **Goal:** ${a.goal}`);
    lines.push(`- **Load skills:** ${a.skills.join(', ')}`);
    lines.push(`- **Owns rules:** ${a.ownsRules.join(', ')}`);
    lines.push(`- **Deliverables:** ${a.deliverables.join('; ')}`);
    lines.push('');
  }
  return lines.join('\n');
}

function renderReport(report: GateReport, compact = false): string {
  const lines: string[] = [];
  const icon = (s: string) => (s === 'pass' ? 'PASS' : s === 'fail' ? 'FAIL' : 'SKIP');
  lines.push(`GDK Gate Report — ${report.project} [${report.engine}]`);
  lines.push(`Verdict: ${report.passed ? '✅ PASS' : '❌ FAIL'}`);
  lines.push('');
  const summary = report.pillarSummary ?? {};
  if (Object.keys(summary).length > 0) {
    lines.push('Pillars: ' + Object.entries(summary).map(([p, c]) => `${p}=${c.pass}✓/${c.fail}✗/${c.skip}⚠`).join('  '));
    lines.push('');
  }
  if (compact) {
    // token-lean loop output: only what needs attention, evidence capped
    const attention = report.results.filter((r) => r.status !== 'pass');
    lines.push(`${report.results.length - attention.length} rules green; ${attention.length} need attention:`);
    for (const r of attention) {
      lines.push(`[${icon(r.status)}] ${r.ruleId} ${r.message.slice(0, 140)}`);
      if (r.evidence.length > 0) lines.push(`    ${String(r.evidence[0]).slice(0, 160)}`);
    }
    return lines.join('\n');
  }
  for (const r of report.results) {
    lines.push(`[${icon(r.status)}] ${r.ruleId.padEnd(22)} (${r.severity}) ${r.message}`);
    for (const e of r.evidence.slice(0, 4)) lines.push(`        ${e}`);
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(usage());
    process.exit(0);
  }
  if (cmd === '--version' || cmd === '-v') {
    console.log(VERSION);
    process.exit(0);
  }

  try {
    if (cmd === 'new') {
      const name = args[1];
      if (!name || name.startsWith('--')) {
        console.error('usage: gdk new <name> [--dir <path>]');
        process.exit(2);
      }
      const dirArg = argValue(args, '--dir');
      const dest = nodePath.resolve(dirArg ?? name);
      if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) {
        console.error(`refusing to scaffold into non-empty directory: ${dest}`);
        process.exit(2);
      }
      const res = godotAdapter.scaffoldProject(dest, {
        name,
        genre: 'arena',
        engine: 'godot',
        dimensions: '3d',
        multiplayer: { enabled: true, mode: 'realtime-authoritative', maxPlayers: 8, tickRate: 60 },
        physics: { needs: true, tickRate: 60, gravity: [0, -9.8, 0] },
        graphics: { targetFps: 60, qualityPreset: 'medium' },
        security: { dedicatedServer: true, chat: false, economy: false },
      });
      console.log(`✔ scaffolded ${name} → ${dest} (${res.files} files)`);
      console.log('next: gdk gates ' + dest);
      process.exit(0);
    }

    if (cmd === 'plan' || cmd === 'agents') {
      const spec = readSpecArg(args);
      const plan = planTeam(spec);
      console.log(renderPlanMarkdown(plan));
      process.exit(0);
    }

    if (cmd === 'gates') {
      const dir = args[1];
      if (!dir) {
        console.error('usage: gdk gates <projectDir> [--json]');
        process.exit(2);
      }
      const wantJson = args.includes('--json');
      const compact = args.includes('--compact');
      const resolved = nodePath.resolve(dir);
      // the toolkit gates itself: no game adapter needed, AGENT.* rules only
      const adapter: EngineAdapter = fs.existsSync(nodePath.join(resolved, 'packages', 'core', 'src', 'pillars'))
        ? {
            id: 'toolkit',
            label: 'GDK toolkit (self-gate)',
            available: async () => true,
            runRuntimeRules: async (_root: string, rules: Rule[]): Promise<RuleResult[]> =>
              rules.map((rule) => ({
                ruleId: rule.id,
                status: 'skipped' as const,
                severity: rule.severity,
                evidence: [],
                message: 'toolkit self-gate: no game runtime',
              })),
          }
        : adapterForProject(resolved).adapter;
      const report = await runGates(resolved, adapter);
      if (wantJson) {
        console.log(JSON.stringify(compact ? compactGateJson(report) : report, null, compact ? 0 : 2));
      } else {
        console.log(renderReport(report, compact));
      }
      process.exit(report.passed ? 0 : 1);
      return;
    }

    if (cmd === 'rendercheck') {
      const dir = args[1];
      if (!dir) {
        console.error('usage: gdk rendercheck <projectDir> [--json] [--url <url>] [--module-path <dir>]');
        process.exit(2);
      }
      const wantJson = args.includes('--json');
      const urlArg = argValue(args, '--url');
      const fpsArg = argValue(args, '--min-fps');
      const modulePaths: string[] = [];
      for (let i = 0; i < args.length - 1; i++) {
        if (args[i] === '--module-path') modulePaths.push(args[i + 1]);
      }
      const root = nodePath.resolve(dir);
      const res = await runRenderCheck(root, { url: urlArg, minFps: fpsArg ? Number(fpsArg) : undefined, modulePaths });
      if (wantJson) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        const icon = res.status === 'pass' ? 'PASS' : res.status === 'fail' ? 'FAIL' : 'SKIP';
        console.log(`GDK Rendercheck — ${nodePath.basename(root)} [${icon}]`);
        console.log(res.message);
        if (res.report) {
          const chg = res.report.pixels.changedRatio !== null ? `${(res.report.pixels.changedRatio * 100).toFixed(1)}%` : 'n/a';
          const lum = res.report.pixels.primary ? res.report.pixels.primary.luminanceMean : 'n/a';
          console.log(`  fps=${res.report.fps} p95=${res.report.frameTiming.p95Ms}ms  frameA=${res.report.frameABytes}B  motion-changed=${chg}  lum=${lum}`);
          console.log(`  drawCalls=${res.report.drawCalls ?? 'n/a'}  triangles=${res.report.triangles ?? 'n/a'}  consoleErrors=${res.report.consoleErrors.length}`);
        }
        if (res.outDir) console.log(`  evidence: ${res.outDir}`);
      }
      process.exit(res.status === 'fail' ? 1 : 0);
    }

    if (cmd === 'launch') {
      const positional = args[1];
      const spec = positional && !positional.startsWith('--') ? loadSpec(positional) : readSpecArg(args);
      const plan = planTeam(spec);
      const projectDir = argValue(args, '--dir') ?? `./${spec.name}`;
      const phaseArg = argValue(args, '--phase');
      const phase = phaseArg
        ? plan.phases.find((p) => p.name.toLowerCase().includes(phaseArg.toLowerCase()) || plan.phases.indexOf(p).toString() === phaseArg)
        : plan.phases[0];
      if (!phase) {
        console.error(`unknown phase: ${phaseArg} (phases: ${plan.phases.map((p, i) => `${i}=${p.name}`).join(', ')})`);
        process.exit(2);
      }
      const roster = new Map(plan.roster.map((a) => [a.agent, a]));
      console.log(`# Launch blocks — phase "${phase.name}" (${phase.agents.join(', ')})`);
      for (const agentName of phase.agents) {
        const a = roster.get(agentName);
        if (!a) continue;
        const block = launchBlock({
          agent: a.agent,
          role: a.role,
          goal: a.goal,
          skills: a.skills,
          ownsRules: a.ownsRules,
          deliverables: a.deliverables,
          exitGates: phase.exitGates,
          projectDir,
        });
        console.log('');
        console.log(block.mission);
      }
      process.exit(0);
    }

    if (cmd === 'repair') {
      const dir = args[1];
      if (!dir) {
        console.error('usage: gdk repair <projectDir>');
        process.exit(2);
      }
      const resolved = nodePath.resolve(dir);
      const { adapter } = adapterForProject(resolved);
      const report = await runGates(resolved, adapter);
      if (report.passed) {
        console.log(`Nothing to repair — ${report.results.length} rules green or honestly skipped. (${resolved})`);
        process.exit(0);
      }
      const missions = repairMissions(report, resolved);
      console.log(`# Repair missions — ${report.results.filter((r) => r.status === 'fail').length} failing rules across ${missions.length} owner(s)`);
      for (const m of missions) {
        console.log('');
        console.log(m.mission);
      }
      process.exit(1);
    }

    if (cmd === 'playtest') {
      const dir = args[1];
      if (!dir) {
        console.error('usage: gdk playtest <projectDir> [--json] [--max-seconds n] [--module-path dir]');
        process.exit(2);
      }
      const wantJson = args.includes('--json');
      const secsArg = argValue(args, '--max-seconds');
      const modulePaths: string[] = [];
      for (let i = 0; i < args.length - 1; i++) {
        if (args[i] === '--module-path') modulePaths.push(args[i + 1]);
      }
      const res = await runPlaytest(nodePath.resolve(dir), {
        modulePaths,
        maxSeconds: secsArg ? Number(secsArg) : undefined,
      });
      if (wantJson) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        const icon = res.status === 'pass' ? 'PASS' : res.status === 'fail' ? 'FAIL' : 'SKIP';
        console.log(`GDK Playtest — ${nodePath.basename(nodePath.resolve(dir))} [${icon}]`);
        console.log(res.message);
        for (const f of res.findings) {
          console.log(`  [${f.verdict === 'ok' ? 'OK ' : 'GAP'}] ${f.pillar.padEnd(10)} ${f.detail}`);
        }
        if (res.outDir) console.log(`  evidence: ${res.outDir}`);
      }
      process.exit(res.status === 'fail' ? 1 : 0);
    }

    if (cmd === 'e2e') {
      const positional = args[1];
      if (!positional || positional.startsWith('--')) {
        console.error('usage: gdk e2e <spec> [--dir <freshDir>] [--skip-playtest] [--module-path dir]');
        process.exit(2);
      }
      const dirArg = argValue(args, '--dir');
      const modulePaths: string[] = [];
      for (let i = 0; i < args.length - 1; i++) {
        if (args[i] === '--module-path') modulePaths.push(args[i + 1]);
      }
      const res = await runE2E(positional, {
        dir: dirArg,
        skipPlaytest: args.includes('--skip-playtest'),
        modulePaths,
      });
      console.log(res.report);
      const out = argValue(args, '--out');
      if (out) fs.writeFileSync(nodePath.resolve(out), res.report + '\n', 'utf8');
      process.exit(res.accepted ? 0 : 1);
    }

    if (cmd === 'doctor') {
      const report = await runDoctor();
      for (const item of report.items) {
        const mark = item.ok ? 'ok  ' : item.level === 'critical' ? 'MISS' : 'skip';
        console.log(`[${mark}] ${item.name.padEnd(10)} ${item.detail}`);
      }
      console.log(`Doctor verdict: ${report.ok ? '✅ usable' : '❌ critical dependency missing'} (${report.platform})`);
      process.exit(report.ok ? 0 : 1);
    }

    if (cmd === 'selfcheck') {
      const dir = args[1] ? nodePath.resolve(args[1]) : process.cwd();
      const report = runSelfcheck(dir);
      for (const item of report.items) {
        console.log(`[${item.ok ? 'PASS' : 'FAIL'}] ${item.check.padEnd(18)} ${item.detail}`);
      }
      console.log(`Selfcheck verdict: ${report.ok ? '✅ PASS' : '❌ FAIL'} (${report.root})`);
      process.exit(report.ok ? 0 : 1);
    }

    if (cmd === 'standards') {
      const wantJson = args.includes('--json');
      const pillar = args[1];
      const rules = pillar && pillar !== 'all'
        ? ALL_RULES.filter((r) => r.pillar === pillar)
        : ALL_RULES;
      if (rules.length === 0) {
        console.error(`unknown pillar: ${pillar} (use all|graphics|physics|naturalism|peak|conduct|logic|multiplayer|security|qa)`);
        process.exit(2);
      }
      if (wantJson) {
        // the standards manifest: id/severity/kind/title PLUS the declarative
        // check (scope + pattern sources) so gate-pattern edits are visible
        console.log(JSON.stringify(rules.map((r) => ({
          id: r.id,
          severity: r.severity,
          kind: r.kind,
          title: r.title,
          ...(r.check
            ? {
                scope: r.check.scope,
                forbid: (r.check.forbid ?? []).map((f) => ({ rx: f.rx.source, reason: f.reason })),
                require: (r.check.require ?? []).map((q) => ({ rx: q.rx.source, reason: q.reason })),
              }
            : {}),
        })), null, 2));
        process.exit(0);
      }
      for (const r of rules) {
        console.log(`${r.id}  [${r.severity}/${r.kind}]  ${r.title}`);
        console.log(`    ${r.standard}`);
        console.log('');
      }
      process.exit(0);
    }

    console.error(`unknown command: ${cmd}`);
    console.log(usage());
    process.exit(2);
  } catch (e) {
    console.error(`gdk: ${(e as Error).message}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(`gdk: ${e?.message ?? e}`);
  process.exit(1);
});
