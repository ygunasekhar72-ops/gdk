import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { execFile } from 'node:child_process';
import { loadSpec, SPEC_FILENAME } from './spec.js';
import type { GameSpec } from './types.js';
import { planTeam } from './planner.js';
import { runGates, compactGateJson } from './gates.js';
import { runRenderCheck, type RenderCheckResult } from './rendercheck.js';
import { runPlaytest, type PlaytestResult } from './playtest.js';
import { godotAdapter } from './adapter-godot.js';
import { webAdapter } from './adapter-web.js';

/**
 * End-to-end pipeline driver (roadmap Phase 14): ONE command takes a spec
 * and runs the whole pipeline a game goes through — plan → scaffold →
 * all 53 gates → render proof → agent playtest — and produces the honest
 * final report: what ran, what passed, what skipped with reasons, and the
 * limitations that no gate can paper over. No fake claims.
 */

export interface E2EOptions {
  /** Target directory for the fresh build. Default: ./<spec.name>. */
  dir?: string;
  /** Skip the agent playtest segment (CI). Default false. */
  skipPlaytest?: boolean;
  /** Extra directories to resolve playwright from. */
  modulePaths?: string[];
}

export interface E2EStep {
  step: string;
  status: 'pass' | 'fail' | 'skipped';
  detail: string;
}

export interface E2EResult {
  accepted: boolean;
  game: string;
  dir: string;
  steps: E2EStep[];
  /** The honest limitations — things the pipeline cannot claim, ever. */
  limitations: string[];
  report: string;
}

const LIMITATIONS = [
  'FPS measured under software GL (swiftshader) — hardware-FPS claims require a real-GPU QA pass; recorded as advisory evidence only.',
  'The reference playtest bot is genre-specific (top-down driving); other genres get load-and-record without scripted goals.',
  'Agent playtesting is web-adapter-only; godot builds get full runtime gates + session proofs + movie render proof, but no pixel-level playtest yet.',
  'Visual quality is machine-bounded (non-degenerate, luminance band, budgets) — aesthetic judgment stays a human/agent look at the kept evidence frames.',
  'Secrets/transport policies (SEC.SANITIZE, SEC.TRANSPORT) are advisory until a spec declares chat/economy/production transport.',
];

/** npm spawn, platform-honest: on POSIX npm is a shebang script on PATH
 *  (literal binary, no interpolation); on Windows npm is npm.cmd and node
 *  ships the npm CLI entry script next to the binary — spawn THAT via node
 *  with an argument list (no shell string, no .cmd shim — injection-safe). */
function npmSpawn(args: string[]): { bin: string; args: string[] } {
  if (process.platform === 'win32') {
    const npmCli = nodePath.join(nodePath.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    return { bin: process.execPath, args: [npmCli, ...args] };
  }
  return { bin: 'npm', args };
}

function adapterFor(spec: GameSpec) {
  if (spec.engine === 'godot') return godotAdapter;
  if (spec.engine === 'web') return webAdapter;
  throw new Error(`no GDK adapter for engine '${spec.engine}'`);
}

/** Run the whole pipeline for a spec and produce the honest report. */
export async function runE2E(specPath: string, opts: E2EOptions = {}): Promise<E2EResult> {
  const spec: GameSpec = loadSpec(specPath);
  const dir = nodePath.resolve(opts.dir ?? `./${spec.name}`);
  const steps: E2EStep[] = [];
  const limitations = [...LIMITATIONS];
  let accepted = true;

  // 1. plan
  const plan = planTeam(spec);
  const rosterCount = plan.roster.length;
  steps.push({
    step: 'plan',
    status: 'pass',
    detail: `${plan.phases.length} phases, ${rosterCount} specialists; spawn via \`gdk launch\` — missions rendered per phase`,
  });

  // 2. scaffold (refuses non-empty dirs — a re-run needs a fresh dir)
  if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0) {
    return {
      accepted: false,
      game: spec.name,
      dir,
      steps: [{ step: 'scaffold', status: 'fail', detail: `target directory not empty: ${dir} — e2e builds a FRESH game; pass --dir to a new path` }],
      limitations,
      report: '',
    };
  }
  const adapter = adapterFor(spec);
  const scaffolded = adapter.scaffoldProject(dir, spec);
  steps.push({ step: 'scaffold', status: 'pass', detail: `${scaffolded.files} files from the ${spec.engine} template into ${dir}` });

  // 2b. project dependencies + build (web: typescript/three needed by `npm
  // test`; everything that renders the game needs dist/ to exist first)
  if (spec.engine === 'web') {
    const installSpawn = npmSpawn(['install', '--no-save']);
    const installed = await new Promise<{ ok: boolean; out: string }>((resolve) => {
      execFile(installSpawn.bin, installSpawn.args, { timeout: 240_000, shell: false, cwd: dir }, (err, stdout, stderr) => {
        resolve({ ok: !err, out: String(stdout || stderr || '').trim().split('\n').slice(-1)[0] ?? '' });
      });
    });
    steps.push({ step: 'install', status: installed.ok ? 'pass' : 'fail', detail: installed.ok ? installed.out : `npm install failed: ${installed.out}` });
    accepted = accepted && installed.ok;

    if (installed.ok) {
      const buildSpawn = npmSpawn(['run', 'build']);
      const built = await new Promise<{ ok: boolean; out: string }>((resolve) => {
        execFile(buildSpawn.bin, buildSpawn.args, { timeout: 240_000, shell: false, cwd: dir }, (err, stdout, stderr) => {
          resolve({ ok: !err, out: String(stderr || stdout || '').trim().split('\n').slice(-1)[0] ?? '' });
        });
      });
      steps.push({ step: 'build', status: built.ok ? 'pass' : 'fail', detail: built.ok ? 'tsc build ok' : `build failed: ${built.out}` });
      accepted = accepted && built.ok;
    }
  }

  // 3. gates (all pillars)
  const gates = await runGates(dir, adapter);
  const gatesOk = gates.passed;
  steps.push({
    step: 'gates',
    status: gatesOk ? 'pass' : 'fail',
    detail: `${gates.results.length} rules — ${JSON.stringify(gates.pillarSummary)}; failed: ${[...gates.blockersFailed, ...gates.majorsFailed].join(', ') || 'none'}`,
  });
  accepted = accepted && gatesOk;

  // 4. render proof (web only; godot gets the movie proof inside its gates)
  let render: RenderCheckResult | null = null;
  if (spec.engine === 'web') {
    render = await runRenderCheck(dir, { modulePaths: opts.modulePaths });
    steps.push({ step: 'render-proof', status: render.status, detail: render.message });
    accepted = accepted && render.status === 'pass';
  } else {
    steps.push({ step: 'render-proof', status: 'skipped', detail: 'godot movie render proof runs inside the gates (GFX.RENDER-SMOKE)' });
  }

  // 5. agent playtest (web only)
  let playtest: PlaytestResult | null = null;
  if (spec.engine === 'web' && !opts.skipPlaytest) {
    playtest = await runPlaytest(dir, { modulePaths: opts.modulePaths });
    steps.push({ step: 'agent-playtest', status: playtest.status, detail: playtest.message });
    accepted = accepted && playtest.status === 'pass';
    if (playtest.findings.length > 0) {
      for (const f of playtest.findings) {
        if (f.verdict === 'gap') limitations.push(`PLAY GAP [${f.pillar}]: ${f.detail}`);
      }
    }
  } else if (spec.engine === 'web') {
    steps.push({ step: 'agent-playtest', status: 'skipped', detail: 'skipped by --skip-playtest (CI); run it before accepting a build' });
  } else {
    steps.push({ step: 'agent-playtest', status: 'skipped', detail: 'godot playtesting is web-adapter-only for now (movie-frame bots are future work)' });
  }

  // honest verdict assembly
  if (!gatesOk) limitations.unshift(`GATE FAILURES: ${[...gates.blockersFailed, ...gates.majorsFailed].join(', ')} — this build is NOT accepted`);
  if (render && render.status !== 'pass') limitations.unshift(`RENDER PROOF ${render.status}: ${render.message}`);
  if (playtest && playtest.status !== 'pass') limitations.unshift(`AGENT PLAYTEST ${playtest.status}: ${playtest.message}`);

  const report = [
    `# GDK E2E Report — ${spec.name}`,
    '',
    `Target: ${dir} (${spec.engine}, ${spec.dimensions}, ${spec.multiplayer.enabled ? 'multiplayer' : 'single-player'})`,
    `Verdict: ${accepted ? '✅ ACCEPTED' : '❌ NOT ACCEPTED'} — every claim below is backed by a step above; every skip carries its reason.`,
    '',
    '## Pipeline',
    ...steps.map((s) => `- [${s.status.toUpperCase()}] ${s.step}: ${s.detail}`),
    '',
    '## Compact gate report',
    '```json',
    JSON.stringify(compactGateJson(gates), null, 2),
    '```',
    '',
    '## Limitations (the no-fake-claims section)',
    ...limitations.map((l) => `- ${l}`),
    '',
    `Play the build: serve ${nodePath.join(dir, spec.engine === 'web' ? 'dist' : '.')} — evidence kept beside it.`,
  ].join('\n');

  return { accepted, game: spec.name, dir, steps, limitations, report };
}
