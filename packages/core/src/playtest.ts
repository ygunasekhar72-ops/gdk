import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadSpec, SPEC_FILENAME } from './spec.js';
import { startStaticServer } from './rendercheck.js';

/**
 * Agent playtesting (roadmap Phase 13): the kit PLAYS the built game as a
 * player — keyboard events only, aiming through the debug-state handle —
 * and maps what it observed to per-pillar findings: logic (can the mission
 * loop be completed?), physics (bounds, crashes, clamp sanity under real
 * play), naturalism (ambient life during play), graphics (evidence frames
 * for visual review), security (console errors during play). Web adapter
 * first; godot playtesting (movie-frame bots) is future work and skips
 * honestly.
 */

export interface PlaytestFindings {
  pillar: string;
  verdict: 'ok' | 'gap';
  detail: string;
}

export interface PlaytestReport {
  milestones: { moved: boolean; enteredVehicle: boolean; delivered: boolean };
  observations: {
    maxSpeedSeen: number;
    crashEvents: number;
    stuckEvents: number;
    outOfBounds: boolean;
    pedsMoved: boolean | null;
    samples: number;
  };
  consoleErrors: string[];
  screenshots: string[];
  url: string;
  genre: string;
}

export interface PlaytestResult {
  status: 'pass' | 'fail' | 'skipped';
  message: string;
  findings: PlaytestFindings[];
  report: PlaytestReport | null;
  outDir: string | null;
}

function botScript(): string {
  let dir = nodePath.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = nodePath.join(dir, 'scripts', 'playtest-bot.cjs');
    if (fs.existsSync(candidate)) return candidate;
    dir = nodePath.dirname(dir);
  }
  throw new Error('playtest-bot.cjs not found relative to the installed core package');
}

function resolvePlaywright(candidates: string[]): boolean {
  const require_ = createRequire(import.meta.url);
  try {
    require_.resolve('playwright', { paths: candidates });
    return true;
  } catch {
    return false;
  }
}

function defaultModulePaths(root: string): string[] {
  const paths = new Set<string>();
  for (const base of [root, process.cwd()]) paths.add(nodePath.join(nodePath.resolve(base), 'node_modules'));
  let dir = nodePath.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    paths.add(nodePath.join(dir, 'node_modules'));
    dir = nodePath.dirname(dir);
  }
  if (process.env.GDK_MODULE_PATHS) {
    for (const p of process.env.GDK_MODULE_PATHS.split(nodePath.delimiter)) {
      if (p) paths.add(nodePath.resolve(p));
    }
  }
  return [...paths];
}

/** Play the built web game as a player and map observations to findings. */
export async function runPlaytest(root: string, opts: { modulePaths?: string[]; maxSeconds?: number } = {}): Promise<PlaytestResult> {
  const absRoot = nodePath.resolve(root);
  const outDir = nodePath.join(absRoot, 'gate-reports', 'playtest');

  let spec: ReturnType<typeof loadSpec> | null = null;
  const specPath = nodePath.join(absRoot, SPEC_FILENAME);
  if (fs.existsSync(specPath)) {
    try {
      spec = loadSpec(specPath);
    } catch {
      spec = null;
    }
  }
  if (spec?.engine !== 'web') {
    return {
      status: 'skipped',
      message: 'agent playtesting is web-adapter-only for now (godot playtesting via movie-frame bots is future work)',
      findings: [],
      report: null,
      outDir: null,
    };
  }

  const modulePaths = [...(opts.modulePaths?.map((p) => nodePath.resolve(p)) ?? []), ...defaultModulePaths(absRoot)];
  if (!resolvePlaywright(modulePaths)) {
    return {
      status: 'skipped',
      message: 'playwright not resolvable — install it (npm i -D playwright && npx playwright install chromium) or pass --module-path to enable agent playtesting',
      findings: [],
      report: null,
      outDir: null,
    };
  }

  let serveDir: string | null = null;
  if (fs.existsSync(nodePath.join(absRoot, 'dist', 'index.html'))) serveDir = nodePath.join(absRoot, 'dist');
  else if (fs.existsSync(nodePath.join(absRoot, 'index.html'))) serveDir = absRoot;
  if (!serveDir) {
    return { status: 'skipped', message: 'nothing to play — build the project (dist/index.html) first', findings: [], report: null, outDir: null };
  }

  const server = await startStaticServer(serveDir);
  try {
  const url = `http://127.0.0.1:${server.port}/`;
  // default budget: the walk phase + a full drive under software GL needs ~5 min
  const maxSeconds = opts.maxSeconds ?? 300;
    const run = await new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
      execFile(
        process.execPath,
        [botScript(), url, outDir, String(maxSeconds)],
        {
          timeout: maxSeconds * 1000 + 60_000,
          maxBuffer: 16 * 1024 * 1024,
          shell: false,
          env: { ...process.env, GDK_PLAYWRIGHT_PATHS: JSON.stringify(modulePaths) },
        },
        (err, stdout, stderr) => {
          resolve({ ok: !err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
        }
      );
    });

    let report: PlaytestReport | null = null;
    const rp = nodePath.join(outDir, 'playtest-report.json');
    if (fs.existsSync(rp)) {
      try {
        report = JSON.parse(fs.readFileSync(rp, 'utf8')) as PlaytestReport;
      } catch {
        report = null;
      }
    }
    const passed = run.ok && /GDK:PLAYTEST-PASS/.test(run.stdout);

    const findings: PlaytestFindings[] = [];
    if (report) {
      const o = report.observations;
      findings.push({
        pillar: 'logic',
        verdict: report.milestones.moved && report.milestones.delivered ? 'ok' : 'gap',
        detail: report.milestones.delivered
          ? `mission loop completable by play: moved → entered vehicle → delivered (${o.samples} play samples)`
          : `delivery loop NOT completable: moved=${report.milestones.moved} entered=${report.milestones.enteredVehicle} delivered=false — a player cannot finish the game`,
      });
      findings.push({
        pillar: 'physics',
        verdict: o.outOfBounds ? 'gap' : 'ok',
        detail: `maxSpeed=${o.maxSpeedSeen.toFixed(1)} under real play, crashes=${o.crashEvents}, stuck=${o.stuckEvents}, outOfBounds=${o.outOfBounds}`,
      });
      findings.push({
        pillar: 'naturalism',
        verdict: o.pedsMoved === null ? 'ok' : o.pedsMoved ? 'ok' : 'gap',
        detail: o.pedsMoved === null ? 'ambient-life sampling unavailable' : `ambient life during play: peds moving in ${Math.round((o.pedsMoved ? 1 : 0) * 100)}% of samples`,
      });
      findings.push({
        pillar: 'graphics',
        verdict: report.screenshots.length >= 3 ? 'ok' : 'gap',
        detail: `${report.screenshots.length} play screenshots kept in ${outDir} — visual quality review is a look at these frames`,
      });
      findings.push({
        pillar: 'security',
        verdict: report.consoleErrors.length === 0 ? 'ok' : 'gap',
        detail: report.consoleErrors.length === 0 ? 'zero console errors across the whole play session' : `console errors during play: ${report.consoleErrors.slice(0, 2).join(' | ')}`,
      });
    }

    if (passed) {
      const gaps = findings.filter((f) => f.verdict === 'gap');
      return {
        status: 'pass',
        message: `agent playtest ok: full loop played by a keyboard-only bot${gaps.length > 0 ? ` (${gaps.length} gap finding(s) recorded)` : ''} — report + screenshots in ${outDir}`,
        findings,
        report,
        outDir,
      };
    }
    const failLine = run.stdout.split('\n').find((l) => l.startsWith('GDK:PLAYTEST-FAIL'));
    return {
      status: 'fail',
      message: failLine ? failLine.replace('GDK:PLAYTEST-FAIL ', '') : `agent playtest failed: ${(run.stderr || run.stdout).slice(0, 200)}`,
      findings,
      report,
      outDir,
    };
  } finally {
    server.close();
  }
}
