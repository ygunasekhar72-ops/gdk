#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import {
  loadSpec,
  planTeam,
  runGates,
  runRenderCheck,
  runPlaytest,
  runE2E,
  runSelfcheck,
  runDoctor,
  launchBlock,
  repairMissions,
  compactGateJson,
  validateSpec,
  godotAdapter,
  adapterForProject,
  ALL_RULES,
  type EngineAdapter,
  type GameSpec,
  type RuleResult,
} from '@gdk/core';

const server = new McpServer({
  name: 'gdk',
  version: '1.0.0',
});

// The toolkit can gate itself: when the target IS the GDK repo, only the
// agent-conduct rules apply (mirrors the CLI's self-gate).
function pickAdapter(projectDir: string): { adapter: EngineAdapter; toolkit: boolean } {
  const toolkit = fs.existsSync(nodePath.join(nodePath.resolve(projectDir), 'packages', 'core', 'src', 'pillars'));
  if (toolkit) {
    return {
      toolkit: true,
      adapter: {
        id: 'toolkit',
        label: 'GDK toolkit (self-gate)',
        available: async () => true,
        runRuntimeRules: async (_root: string, rules: { id: string; severity: string }[]): Promise<RuleResult[]> =>
          rules.map((rule) => ({
            ruleId: rule.id,
            status: 'skipped' as const,
            severity: rule.severity,
            evidence: [],
            message: 'toolkit self-gate: no game runtime',
          })) as RuleResult[],
      } as EngineAdapter,
    };
  }
  return { toolkit: false, ...adapterForProject(projectDir) };
}

server.tool(
  'gdk_plan_game',
  'Given a GDK game spec (JSON string, or a path to gdk.game.json INSIDE the server working directory), return the specialist agent roster and phase plan a GDK orchestrator should execute.',
  { spec: z.string().describe('Game spec as JSON string or path to gdk.game.json (paths resolve against the server cwd and must stay inside it)') },
  async ({ spec }) => {
    const parsed = loadSpec(spec);
    const plan = planTeam(parsed);
    return { content: [{ type: 'text', text: JSON.stringify(plan, null, 2) }] };
  }
);

server.tool(
  'gdk_launch_phase',
  'Ready-to-spawn mission blocks for one phase of a game build: agent, goal, owned rules, exit gates, conduct binding, and the compact verify loop.',
  {
    spec: z.string().describe('Game spec as JSON string or path to gdk.game.json (inside the server cwd)'),
    phase: z.string().optional().describe('Phase index (0-based) or name fragment; default = first phase'),
    project_dir: z.string().optional().describe('Project directory shown in the verify loop'),
  },
  async ({ spec, phase, project_dir }) => {
    const parsed = loadSpec(spec);
    const plan = planTeam(parsed);
    const idx = phase ? plan.phases.findIndex((p) => p.name.toLowerCase().includes(phase.toLowerCase()) || String(plan.phases.indexOf(p)) === phase) : 0;
    const chosen = plan.phases[idx >= 0 ? idx : 0];
    if (!chosen) return { content: [{ type: 'text', text: `unknown phase: ${phase}` }] };
    const roster = new Map(plan.roster.map((a) => [a.agent, a]));
    const blocks = chosen.agents
      .map((name) => roster.get(name))
      .filter((a) => a)
      .map((a) =>
        launchBlock({
          agent: a!.agent,
          role: a!.role,
          goal: a!.goal,
          skills: a!.skills,
          ownsRules: a!.ownsRules,
          deliverables: a!.deliverables,
          exitGates: chosen.exitGates,
          projectDir: project_dir ?? `./${parsed.name}`,
        }).mission
      );
    return { content: [{ type: 'text', text: `# Launch blocks — phase "${chosen.name}"\n\n${blocks.join('\n\n')}` }] };
  }
);

server.tool(
  'gdk_repair',
  'Run the gates and turn every failed rule into a per-owner repair mission (with the rule evidence attached). Returns nothing-to-repair when green.',
  { project_dir: z.string().describe('Absolute path to the game project directory') },
  async ({ project_dir }) => {
    const { adapter } = pickAdapter(project_dir);
    const report = await runGates(project_dir, adapter);
    if (report.passed) {
      return { content: [{ type: 'text', text: `Nothing to repair — ${report.results.length} rules green or honestly skipped.` }] };
    }
    const missions = repairMissions(report, project_dir);
    return {
      content: [{ type: 'text', text: `# Repair missions — ${report.results.filter((r) => r.status === 'fail').length} failing rules\n\n${missions.map((m) => m.mission).join('\n\n')}` }],
    };
  }
);

server.tool(
  'gdk_run_gates',
  'Run all GDK quality gates (53 rules across 10 pillars) against a game project directory — or the GDK toolkit itself (self-gate). Blockers/majors failing = build rejected. Use compact=true in agent repair loops to cut token cost ~30x.',
  {
    project_dir: z.string().describe('Absolute path: a game project directory, or the GDK repo itself for the self-gate'),
    compact: z.boolean().optional().describe('Token-lean output: verdict, pillar summary, and only the rules needing attention'),
  },
  async ({ project_dir, compact }) => {
    const { adapter } = pickAdapter(project_dir);
    const report = await runGates(project_dir, adapter);
    const verdict = report.passed ? 'PASS' : 'FAIL';
    const body = compact ? JSON.stringify(compactGateJson(report)) : JSON.stringify(report, null, 2);
    return { content: [{ type: 'text', text: `GDK gates verdict: ${verdict}\n\n${body}` }] };
  }
);

server.tool(
  'gdk_get_standards',
  'Return the GDK absolute standards (rule catalog, 53 rules / 10 pillars) for one pillar or all pillars.',
  { pillar: z.string().optional().describe('graphics|physics|naturalism|peak|conduct|logic|multiplayer|security|qa (omit for all)') },
  async ({ pillar }) => {
    const rules = pillar && pillar !== 'all' ? ALL_RULES.filter((r) => r.pillar === pillar) : ALL_RULES;
    if (rules.length === 0) {
      return { content: [{ type: 'text', text: `unknown pillar: ${pillar}` }] };
    }
    return { content: [{ type: 'text', text: JSON.stringify(rules, null, 2) }] };
  }
);

server.tool(
  'gdk_rendercheck',
  'Headless render proof for a built web game (GFX.RENDER-SMOKE): renders real frames, keeps evidence screenshots, measures FPS/draw calls, fails on degenerate frame, frozen frame, console errors or catastrophic FPS. Requires playwright to be resolvable.',
  {
    project_dir: z.string().describe('Absolute path to the built game project directory'),
    url: z.string().optional().describe('Serve an explicit URL instead of the built dist/'),
    min_fps: z.number().optional().describe('Catastrophic FPS floor (default 2 under software GL)'),
  },
  async ({ project_dir, url, min_fps }) => {
    const res = await runRenderCheck(project_dir, { url, minFps: min_fps });
    return {
      content: [
        {
          type: 'text',
          text: `GDK rendercheck: ${res.status.toUpperCase()}\n${res.message}\n${res.report ? JSON.stringify(res.report, null, 2) : ''}`,
        },
      ],
    };
  }
);

server.tool(
  'gdk_playtest',
  'An agent PLAYS the built web game (keyboard-only bot) and reports per-pillar gap findings: logic (mission loop completable by play), physics (bounds/crashes), naturalism (ambient life), graphics (evidence frames), security (console errors). Godot builds skip honestly.',
  { project_dir: z.string().describe('Absolute path to the built web game project directory') },
  async ({ project_dir }) => {
    const res = await runPlaytest(project_dir);
    const findings = res.findings.map((f) => `[${f.verdict === 'ok' ? 'OK ' : 'GAP'}] ${f.pillar}: ${f.detail}`).join('\n');
    return { content: [{ type: 'text', text: `GDK playtest: ${res.status.toUpperCase()}\n${res.message}\n${findings}` }] };
  }
);

server.tool(
  'gdk_e2e',
  'The whole pipeline in one command for a game spec: plan → scaffold → install → build → 53 gates → render proof → agent playtest → the honest final report (limitations included). Fresh directory only.',
  {
    spec: z.string().describe('Game spec as JSON string or path (inside the server cwd)'),
    dir: z.string().optional().describe('Fresh target directory (default ./<spec.name>)'),
    skip_playtest: z.boolean().optional().describe('Skip the agent playtest segment (CI)'),
  },
  async ({ spec, dir, skip_playtest }) => {
    const res = await runE2E(spec, { dir, skipPlaytest: skip_playtest });
    return { content: [{ type: 'text', text: res.report }] };
  }
);

server.tool(
  'gdk_selfcheck',
  'Agent-conduct integrity of the GDK toolkit itself: gate manifest match, pass-marker hygiene, template integrity, evidence rule-refs. Run on the GDK repo.',
  { repo_dir: z.string().describe('Absolute path to the GDK repo') },
  async ({ repo_dir }) => {
    const report = runSelfcheck(repo_dir);
    const lines = report.items.map((i) => `[${i.ok ? 'PASS' : 'FAIL'}] ${i.check}: ${i.detail}`);
    return { content: [{ type: 'text', text: `Selfcheck verdict: ${report.ok ? 'PASS' : 'FAIL'}\n${lines.join('\n')}` }] };
  }
);

server.tool(
  'gdk_doctor',
  'Environment diagnostic for this machine: node, godot, playwright, display/xvfb, git, bash — what works and what installs are missing.',
  {},
  async () => {
    const report = await runDoctor();
    const lines = report.items.map((i) => `[${i.ok ? 'ok  ' : 'MISS'}] ${i.name}: ${i.detail}`);
    return { content: [{ type: 'text', text: `Doctor verdict: ${report.ok ? 'usable' : 'critical dependency missing'} (${report.platform})\n${lines.join('\n')}` }] };
  }
);

server.tool(
  'gdk_scaffold_project',
  'Scaffold a new Godot multiplayer arena game project from the GDK server-authoritative template. The spec is validated before anything is written.',
  {
    name: z.string().min(1),
    dir: z.string().describe('Destination directory (absolute or cwd-relative)'),
    spec_overrides: z.record(z.string(), z.any()).optional().describe('Partial GameSpec overrides (validated before use)'),
  },
  async ({ name, dir, spec_overrides }) => {
    const base: GameSpec = {
      name,
      genre: 'arena',
      engine: 'godot',
      dimensions: '3d',
      multiplayer: { enabled: true, mode: 'realtime-authoritative', maxPlayers: 8, tickRate: 60 },
      physics: { needs: true, tickRate: 60, gravity: [0, -9.8, 0] },
      graphics: { targetFps: 60, qualityPreset: 'medium' },
      security: { dedicatedServer: true, chat: false, economy: false },
    };
    const merged = { ...base, ...(spec_overrides ?? {}) } as GameSpec;
    try {
      validateSpec(merged); // an invalid spec must fail HERE, not brick the project at first gates
    } catch (e) {
      return { content: [{ type: 'text', text: `Spec validation failed — nothing scaffolded: ${(e as Error).message}` }] };
    }
    const res = godotAdapter.scaffoldProject(dir, merged);
    return {
      content: [
        { type: 'text', text: `Scaffolded ${name} at ${dir} (${res.files} files). Next: gdk_run_gates on this directory.` },
      ],
    };
  }
);

async function run(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

run().catch((e) => {
  console.error('gdk-mcp fatal:', e);
  process.exit(1);
});
