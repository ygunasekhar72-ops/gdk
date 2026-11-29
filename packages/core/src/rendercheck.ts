import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { loadSpec, SPEC_FILENAME } from './spec.js';

/**
 * Headless render proof (GFX.RENDER-SMOKE).
 *
 * Serves the built project over localhost, drives it in headless Chromium
 * (software GL), and measures what a player would actually see: a non-blank
 * frame, live motion between frames, zero console errors, and FPS at or
 * above a catastrophic floor. Software-GL FPS is recorded as evidence, not
 * treated as GPU truth — hardware-quality verification stays a human/bot
 * review of the kept screenshots.
 *
 * GDK ships no browser stack: playwright is resolved from the caller's
 * environment (project, cwd, GDK repo, GDK_MODULE_PATHS, --module-path).
 */

export interface RenderCheckOptions {
  /** Existing server URL; skips the built-in static server when given. */
  url?: string;
  /** Evidence output dir. Default: <project>/gate-reports/rendercheck. */
  outDir?: string;
  /** Page warm-up before the first screenshot. Default 2500. */
  warmMs?: number;
  /** FPS sampling window. Default 1500. */
  sampleMs?: number;
  /** Gap between the two evidence frames. Default 1200. */
  motionGapMs?: number;
  /** Catastrophic FPS floor under software GL. Default 2 — measured on this
      machine, ungoverned city scenes sit at 1.6-3.2 fps in swiftshader, so a
      higher floor would reject good games on an environment artifact.
      FPS-vs-spec-target is recorded as evidence for hardware review instead. */
  minFps?: number;
  /** Non-blank frame heuristic (PNG bytes). Default 40000. */
  minFrameBytes?: number;
  /** Extra directories to search when resolving playwright. */
  modulePaths?: string[];
  /** Draw-call budget (hard fail when measured above it). Default: spec.graphics.maxDrawCalls ?? 300. */
  maxDrawCalls?: number;
  /** Triangle budget (hard fail when measured above it). Default: spec.graphics.maxTriangles ?? 1,000,000. */
  maxTriangles?: number;
  /** Hard fail when p95 frame time exceeds this many ms. Default 2000. */
  maxP95FrameMs?: number;
  /** Day-cycle boot ticks to sweep (PEAK.PHASE-SWEEP). Default [0] = single phase. */
  sweepPhases?: number[];
  /** Process timeout. Default 120000. */
  timeoutMs?: number;
}

export interface RenderCheckReport {
  url: string;
  fps: number;
  frameTiming: { samples: number; p50Ms: number; p95Ms: number; maxMs: number };
  sweep: boolean;
  phases: RenderPhaseResult[];
  frameABytes: number;
  frameBBytes: number;
  pixels: {
    primary: FrameAnalysis | null;
    changedRatio: number | null;
    changedCenterRatio: number | null;
  };
  drawCalls: number | null;
  triangles: number | null;
  consoleErrors: string[];
  thresholds: Record<string, unknown>;
}

export interface RenderPhaseResult {
  boot: number;
  fps: number | null;
  frameABytes: number;
  frameBBytes: number;
  pixels: FrameAnalysis | null;
  changedRatio: number | null;
  changedCenterRatio: number | null;
  drawCalls: number | null;
  triangles: number | null;
  debugSurface: { exposed: boolean; immutable: boolean | null; internalScore: number | null } | null;
  consoleErrors: string[];
  decodeError: string | null;
}

export interface FrameAnalysis {
  width: number;
  height: number;
  luminanceMean: number;
  dominantColorRatio: number;
  distinctColors: number;
  regionStdDev: number[];
}

export interface RenderCheckResult {
  status: 'pass' | 'fail' | 'skipped';
  message: string;
  report: RenderCheckReport | null;
  outDir: string | null;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

// Minimal static server so `gdk rendercheck` works on any built web project
// with zero project-side setup. Directory containment checked per request.
/** Minimal static server shared by the render proof and agent playtesting. */
export function startStaticServer(dir: string): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const target = nodePath.resolve(dir, rel);
      if (target !== dir && !target.startsWith(dir + nodePath.sep)) {
        res.writeHead(403);
        res.end('forbidden');
        return;
      }
      fs.readFile(target, (err, data) => {
        if (err) {
          res.writeHead(404);
          res.end('not found');
          return;
        }
        res.writeHead(200, { 'content-type': MIME[nodePath.extname(target).toLowerCase()] ?? 'application/octet-stream' });
        res.end(data);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ port, close: () => server.close() });
    });
  });
}

function smokeScriptPath(): string {
  return findCoreScript('render-smoke.cjs');
}

/** Locate a helper script shipped in packages/core/scripts (climb-safe). */
export function findCoreScript(name: string): string {
  let dir = nodePath.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = nodePath.join(dir, 'scripts', name);
    if (fs.existsSync(candidate)) return candidate;
    dir = nodePath.dirname(dir);
  }
  throw new Error(`${name} not found relative to the installed core package`);
}

/** Probe whether playwright resolves from the given candidate dirs (plus env). */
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
  for (const base of [root, process.cwd()]) {
    paths.add(nodePath.join(nodePath.resolve(base), 'node_modules'));
  }
  // climb from this module toward the GDK repo root for workspace installs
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

/**
 * Run the headless render proof for a (built) web project directory.
 * Never throws for expected conditions — returns skipped/fail instead.
 */
export async function runRenderCheck(root: string, opts: RenderCheckOptions = {}): Promise<RenderCheckResult> {
  const absRoot = nodePath.resolve(root);
  if (!fs.existsSync(absRoot)) {
    return { status: 'skipped', message: `project directory not found: ${absRoot}`, report: null, outDir: null };
  }

  // spec target FPS is advisory context; declared budgets are enforced
  let targetNote = '';
  let specBudgets: { maxDrawCalls?: number; maxTriangles?: number } = {};
  const specPath = nodePath.join(absRoot, SPEC_FILENAME);
  if (fs.existsSync(specPath)) {
    try {
      const spec = loadSpec(specPath);
      if (spec.graphics?.targetFps) targetNote = ` (spec target ${spec.graphics.targetFps} fps — advisory; measured under software GL)`;
      specBudgets = {
        maxDrawCalls: spec.graphics?.maxDrawCalls,
        maxTriangles: spec.graphics?.maxTriangles,
      };
    } catch {
      // invalid spec is QA.SPEC-COMPLETE's problem, not the render gate's
    }
  }
  const budgetDrawCalls = opts.maxDrawCalls ?? specBudgets.maxDrawCalls ?? 300;
  const budgetTriangles = opts.maxTriangles ?? specBudgets.maxTriangles ?? 1_000_000;
  const budgetP95Ms = opts.maxP95FrameMs ?? 2000;

  const outDir = nodePath.resolve(opts.outDir ?? nodePath.join(absRoot, 'gate-reports', 'rendercheck'));
  const modulePaths = [...(opts.modulePaths?.map((p) => nodePath.resolve(p)) ?? []), ...defaultModulePaths(absRoot)];
  if (!resolvePlaywright(modulePaths)) {
    return {
      status: 'skipped',
      message: 'playwright not resolvable — install it to enable the render gate (npm i -D playwright && npx playwright install chromium), or pass --module-path',
      report: null,
      outDir: null,
    };
  }

  // pick what to serve: explicit url > dist/index.html > index.html
  let url = opts.url;
  let serveDir: string | null = null;
  if (!url) {
    if (fs.existsSync(nodePath.join(absRoot, 'dist', 'index.html'))) serveDir = nodePath.join(absRoot, 'dist');
    else if (fs.existsSync(nodePath.join(absRoot, 'index.html'))) serveDir = absRoot;
  }
  if (!url && !serveDir) {
    return {
      status: 'skipped',
      message: 'nothing to render — build the project (dist/index.html) or provide --url',
      report: null,
      outDir: null,
    };
  }

  const server = serveDir ? await startStaticServer(serveDir) : null;
  try {
    const finalUrl = url ?? `http://127.0.0.1:${server?.port}/`;
    const script = smokeScriptPath();
    const args = [
      script,
      finalUrl,
      outDir,
      String(opts.warmMs ?? 2500),
      String(opts.sampleMs ?? 1500),
      String(opts.motionGapMs ?? 1200),
      String(opts.minFps ?? 2),
      String(opts.minFrameBytes ?? 40000),
      JSON.stringify(modulePaths),
      String(budgetDrawCalls),
      String(budgetTriangles),
      String(budgetP95Ms),
      (opts.sweepPhases && opts.sweepPhases.length > 0 ? opts.sweepPhases : [0]).join(','),
    ];
    const run = await new Promise<{ ok: boolean; code: number; stdout: string; stderr: string }>((resolve) => {
      execFile(process.execPath, args, { timeout: opts.timeoutMs ?? 180_000, maxBuffer: 16 * 1024 * 1024, shell: false }, (err, stdout, stderr) => {
        const code = err && typeof (err as { code?: number }).code === 'number' ? (err as { code: number }).code : err ? 1 : 0;
        resolve({ ok: code === 0, code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      });
    });

    let report: RenderCheckReport | null = null;
    const reportPath = nodePath.join(outDir, 'rendercheck.json');
    if (fs.existsSync(reportPath)) {
      try {
        report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as RenderCheckReport;
      } catch {
        report = null;
      }
    }

    if (run.ok && /GDK:RENDERCHECK-PASS/.test(run.stdout)) {
      const fps = report ? report.fps : '?';
      const dc = report && report.drawCalls !== null ? report.drawCalls : 'n/a';
      return {
        status: 'pass',
        message: `render smoke ok: fps=${fps}, drawCalls=${dc}${targetNote} — evidence in ${outDir}`,
        report,
        outDir,
      };
    }
    const failLine = run.stdout.split('\n').find((l) => l.startsWith('GDK:RENDERCHECK-FAIL'));
    return {
      status: 'fail',
      message: failLine ? failLine.replace('GDK:RENDERCHECK-FAIL ', '') : `render smoke failed (exit ${run.code}): ${(run.stderr || run.stdout).slice(0, 300)}`,
      report,
      outDir,
    };
  } finally {
    if (server) server.close();
  }
}
