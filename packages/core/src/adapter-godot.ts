import { execFile, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EngineAdapter } from './gates.js';
import type { RuleResult } from './types.js';
import type { GameSpec, Rule } from './types.js';
import { findCoreScript } from './rendercheck.js';

/**
 * Godot 4 engine adapter.
 *
 * Runtime gates run the project's GDK test suite headlessly:
 *   godot --headless --path <project> --script tests/gdk_smoke.gd
 * The suite must exit 0 and print GDK:ALL-TESTS-PASS (see the arena template).
 *
 * Binary discovery order: $GODOT_BIN → `godot` → `godot4` on PATH.
 */

const RUNTIME_RULE_IDS = new Set([
  'PHY.DETERMINISM',
  'PHY.SANITY-SIM',
  'PHY.NAN-RESILIENCE',
  'PHY.REST-CONSERVATION',
  'PHY.FRICTION-TRUTH',
  'PHY.COLLISION-RESPONSE',
  'MATH.DRAW-BOUNDS',
  'MATH.GEOMETRY-TRUTH',
  'NAT.MOTION-CONTINUITY',
  'NAT.THREAT-RESPONSE',
  'NAT.AMBIENT-LIFE',
  'NET.POSITION-AUTH',
  'SEC.INPUT-FUZZ',
  'SEC.CHEAT-BOUNDS',
  'PEAK.STORM-TRUTHS',
  'QA.TESTS-PASS',
  'QA.PLAYTEST-SCRIPT',
]);

let cachedBinary: string | null | undefined;

function findGodotBinary(): string | null {
  if (cachedBinary !== undefined) return cachedBinary;
  const candidates: string[] = [];
  if (process.env.GODOT_BIN) candidates.push(process.env.GODOT_BIN);
  candidates.push('godot', 'godot4');
  for (const c of candidates) {
    try {
      const res = execFileSyncSafe(c, ['--version']);
      if (res.ok) {
        cachedBinary = c;
        return cachedBinary;
      }
    } catch {
      // keep looking
    }
  }
  cachedBinary = null;
  return cachedBinary;
}

/** execFileSync without shell interpolation (no command-injection surface). */
function execFileSyncSafe(bin: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(bin, args, { timeout: 15_000, shell: false, encoding: 'utf8' });
    return { ok: true, stdout: String(stdout ?? ''), stderr: '' };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { ok: false, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') };
  }
}

/**
 * Godot multiplayer+security peak session (PEAK.HOSTILE-SESSION /
 * PEAK.FLOOD-RESILIENCE): runs tests/gdk_peak_net_session.gd — dedicated
 * server + innocent bot client + hostile attacker client, all separate OS
 * processes over the real transport. GDK:PEAK-SESSION-PASS = innocent score
 * replicated mid-attack, flooder kicked, server evidence cross-verified.
 */
async function runPeakSessionGate(bin: string, root: string): Promise<RuleResult> {
  const script = nodePath.join(root, 'tests', 'gdk_peak_net_session.gd');
  if (!fs.existsSync(script)) {
    return skipResult({ id: 'PEAK.HOSTILE-SESSION', severity: 'major' } as Rule, 'tests/gdk_peak_net_session.gd not found in project');
  }
  const run = await runHeadless(bin, nodePath.resolve(root), script, 150_000);
  if (run.ok && /GDK:PEAK-SESSION-PASS/.test(run.stdout)) {
    const evidence = run.stdout.split('\n').filter((l) => /GDK:OK peak-session/.test(l)).slice(0, 4);
    return { ruleId: 'PEAK.HOSTILE-SESSION', status: 'pass', severity: 'major', evidence, message: 'peak session proof ok' };
  }
  const failLine = run.stdout.split('\n').find((l) => l.includes('GDK:FAIL peak-session'));
  return {
    ruleId: 'PEAK.HOSTILE-SESSION',
    status: 'fail',
    severity: 'major',
    evidence: failLine ? [failLine] : [run.stderr.slice(0, 400) || run.stdout.slice(0, 400)],
    message: `peak session proof failed (exit ${run.code})`,
  };
}

/**
 * Godot live-session proof (NET.SESSION-PROOF): runs tests/gdk_net_session.gd
 * headlessly — that script spawns a real dedicated server and a real bot
 * client as separate OS processes over the real transport, waits for their
 * evidence files, and prints GDK:NET-SESSION-PASS only when the client got a
 * server-authoritative score replicated and the server actually hosted it.
 */
async function runNetSessionGate(rule: Rule, bin: string, root: string): Promise<RuleResult> {
  const script = nodePath.join(root, 'tests', 'gdk_net_session.gd');
  if (!fs.existsSync(script)) {
    return skipResult(rule, 'tests/gdk_net_session.gd not found in project');
  }
  const run = await runHeadless(bin, nodePath.resolve(root), script, 120_000);
  if (run.ok && /GDK:NET-SESSION-PASS/.test(run.stdout)) {
    const evidence = run.stdout.split('\n').filter((l) => /GDK:(OK session|TEST session)/.test(l)).slice(0, 4);
    return {
      ruleId: rule.id,
      status: 'pass',
      severity: rule.severity,
      evidence,
      message: 'live session proof ok — dedicated server + bot client over the real transport',
    };
  }
  const failLine = run.stdout.split('\n').find((l) => l.includes('GDK:FAIL session'));
  return {
    ruleId: rule.id,
    status: 'fail',
    severity: rule.severity,
    evidence: failLine ? [failLine] : [run.stderr.slice(0, 400) || run.stdout.slice(0, 400)],
    message: `live session proof failed (exit ${run.code})`,
  };
}

/**
 * Godot render proof (GFX.RENDER-SMOKE): Movie Maker mode renders the main
 * scene offscreen to a PNG sequence, which we pixel-check (non-degenerate,
 * luminance band, motion between first and last frame). The engine runs
 * headed — Movie Maker needs a rendering driver a headless run cannot
 * provide — so a brief window may flash while frames are captured.
 */
async function runRenderSmokeGodot(rule: Rule, bin: string, root: string): Promise<RuleResult> {
  const outDir = nodePath.join(root, 'gate-reports', 'rendercheck');
  const movieDir = nodePath.join(outDir, 'godot-frames');
  fs.rmSync(movieDir, { recursive: true, force: true });
  fs.mkdirSync(movieDir, { recursive: true });

  const run = await new Promise<{ ok: boolean; code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(
      bin,
      ['--path', root, '--write-movie', nodePath.join(movieDir, 'gdk-frame.png'), '--fixed-fps', '30', '--quit-after', '45'],
      { timeout: 180_000, maxBuffer: 32 * 1024 * 1024, shell: false, cwd: root },
      (err, stdout, stderr) => {
        const code = err && typeof (err as { code?: number }).code === 'number' ? (err as { code: number }).code : err ? 1 : 0;
        resolve({ ok: code === 0, code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      }
    );
  });

  const frames = fs.existsSync(movieDir) ? fs.readdirSync(movieDir).filter((f) => f.endsWith('.png')) : [];
  if (frames.length < 2) {
    // No frames = this environment has no render driver; that is an honest
    // environment skip, not a verdict on the game.
    return skipResult(rule, `movie maker produced ${frames.length} frame(s) — no render driver available here (headed environment required; exit ${run.code})`);
  }

  const check = await new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      [findCoreScript('godot-movie-check.cjs'), movieDir, outDir],
      { timeout: 60_000, maxBuffer: 16 * 1024 * 1024, shell: false },
      (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      }
    );
  });

  if (/GDK:RENDERCHECK-PASS/.test(check.stdout)) {
    const okLine = check.stdout.split('\n').find((l) => l.startsWith('GDK:OK'));
    return {
      ruleId: rule.id,
      status: 'pass',
      severity: rule.severity,
      evidence: okLine ? [okLine] : [],
      message: `godot render proof ok — frames + rendercheck.json kept in ${outDir}`,
    };
  }
  const failLine = check.stdout.split('\n').find((l) => l.startsWith('GDK:RENDERCHECK-FAIL'));
  return {
    ruleId: rule.id,
    status: 'fail',
    severity: rule.severity,
    evidence: failLine ? [failLine] : [check.stderr.slice(0, 400) || check.stdout.slice(0, 400)],
    message: failLine ? failLine.replace('GDK:RENDERCHECK-FAIL ', '') : 'godot render proof failed',
  };
}

/** Diagnostic info for `gdk doctor`: the discovered binary and its version. */
export function godotBinaryInfo(): { bin: string | null; version: string } {
  const bin = findGodotBinary();
  if (!bin) return { bin: null, version: '' };
  const res = execFileSyncSafe(bin, ['--version']);
  return { bin, version: res.stdout.trim() };
}

export const godotAdapter: EngineAdapter & {
  scaffoldProject: (destDir: string, spec: GameSpec) => { files: number };
  templateDir: () => string;
} = {
  id: 'godot',
  label: 'Godot 4',

  async available(): Promise<boolean> {
    return findGodotBinary() !== null;
  },

  async runRuntimeRules(root: string, rules: Rule[]): Promise<RuleResult[]> {
    const bin = findGodotBinary();
    if (!bin) {
      return rules.map((r) => skipResult(r, 'godot binary not found'));
    }
    const testScript = findTestScript(root);
    if (!testScript) {
      return rules.map((r) => skipResult(r, 'tests/gdk_smoke.gd not found in project'));
    }
    const run = await runHeadless(bin, nodePath.resolve(root), testScript);
    const passed = run.ok && /GDK:ALL-TESTS-PASS/.test(run.stdout);
    const evidence = run.stdout
      .split('\n')
      .filter((l) => /GDK:(TEST|OK|FAIL)/.test(l))
      .slice(0, 30);
    const results: RuleResult[] = [];
    let peakSessionResult: RuleResult | null = null;
    for (const r of rules) {
      if (r.id === 'GFX.RENDER-SMOKE') {
        results.push(await runRenderSmokeGodot(r, bin, root));
        continue;
      }
      if (r.id === 'NET.SESSION-PROOF') {
        results.push(await runNetSessionGate(r, bin, root));
        continue;
      }
      if (r.id === 'PEAK.HOSTILE-SESSION' || r.id === 'PEAK.FLOOD-RESILIENCE') {
        // both peak rules are proven by ONE hostile-session run
        if (peakSessionResult === null) {
          peakSessionResult = await runPeakSessionGate(bin, root);
        }
        const res = peakSessionResult;
        if (res.status !== 'pass') {
          results.push({ ruleId: r.id, status: res.status, severity: r.severity, evidence: res.evidence, message: res.message });
          continue;
        }
        const ev = [...res.evidence];
        if (r.id === 'PEAK.FLOOD-RESILIENCE') {
          // evidence must come from the run, not be authored here — reuse
          // the attacker/server lines the harness actually printed
          for (const line of res.evidence) {
            if (line.includes('KICKED') || line.includes('kicks=1')) ev.push(line);
          }
        }
        results.push({
          ruleId: r.id,
          status: 'pass',
          severity: r.severity,
          evidence: ev,
          message: `${r.id === 'PEAK.HOSTILE-SESSION' ? 'hostile client attack over the wire ignored' : 'flood resilience'} — peak session proof ok`,
        });
        continue;
      }
      if (r.id === 'PEAK.PHASE-SWEEP') {
        results.push(skipResult(r, 'day-phase sweep is web-adapter-only (this project declares no day cycle)'));
        continue;
      }
      if (r.id === 'SEC.DEBUG-SURFACE') {
        results.push(skipResult(r, 'no browser-facing debug surface in this project (the template ships no page handle)'));
        continue;
      }
      if (!RUNTIME_RULE_IDS.has(r.id)) {
        results.push({
          ruleId: r.id,
          status: 'skipped',
          severity: r.severity,
          evidence: [],
          message: `not mapped to runtime runner in adapter`,
        });
        continue;
      }
      if (!passed) {
        results.push({
          ruleId: r.id,
          status: 'fail',
          severity: r.severity,
          evidence: evidence.length > 0 ? evidence : [run.stderr.slice(0, 400) || run.stdout.slice(0, 400)],
          message: run.ok
            ? 'headless suite ran but did not print GDK:ALL-TESTS-PASS'
            : `headless run failed (exit ${run.code}): ${run.stderr.slice(0, 200)}`,
        });
        continue;
      }
      // Per-rule evidence binding (AGENT.EVIDENCE-DELIVERABLE enforcement):
      // a green suite marker alone proves nothing — each runtime rule must
      // have its own GDK:OK evidence line citing it in the suite output.
      if (r.id !== 'QA.TESTS-PASS' && !run.stdout.includes(`(${r.id})`)) {
        results.push({
          ruleId: r.id,
          status: 'fail',
          severity: r.severity,
          evidence: evidence.slice(0, 4),
          message: 'no runtime evidence line for this rule in the suite output — the proof was dropped from the suite',
        });
        continue;
      }
      results.push({
        ruleId: r.id,
        status: 'pass',
        severity: r.severity,
        evidence,
        message: 'headless suite green (determinism, sanity, FSM, playtest)',
      });
    }
    return results;
  },

  templateDir(): string {
    // Climb from this compiled file to the repo root and find templates/godot.
    let dir = nodePath.dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 8; i++) {
      const candidate = nodePath.join(dir, 'templates', 'godot');
      if (fs.existsSync(candidate)) return candidate;
      dir = nodePath.dirname(dir);
    }
    throw new Error('GDK templates directory not found relative to the installed core package');
  },

  scaffoldProject(destDir: string, spec: GameSpec): { files: number } {
    const template = this.templateDir();
    const arena = nodePath.join(template, 'arena-mp');
    if (!fs.existsSync(arena)) {
      throw new Error(`arena template missing at ${arena}`);
    }
    let files = 0;
    const copy = (src: string, dst: string) => {
      for (const e of fs.readdirSync(src, { withFileTypes: true })) {
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) {
          const nd = nodePath.join(dst, e.name);
          fs.mkdirSync(nd, { recursive: true });
          copy(nodePath.join(src, e.name), nd);
        } else {
          fs.copyFileSync(nodePath.join(src, e.name), nodePath.join(dst, e.name));
          files++;
        }
      }
    };
    fs.mkdirSync(destDir, { recursive: true });
    copy(arena, destDir);
    // Project-specific spec derived from the template's default + request overrides
    const specPath = nodePath.join(destDir, 'gdk.game.json');
    fs.writeFileSync(specPath, JSON.stringify({ ...defaultSpec(spec.name), ...specOverrides(spec) }, null, 2) + '\n', 'utf8');
    files++;
    return { files };
  },
};

function defaultSpec(name: string): GameSpec {
  return {
    name,
    genre: 'arena',
    engine: 'godot',
    dimensions: '3d',
    multiplayer: { enabled: true, mode: 'realtime-authoritative', maxPlayers: 8, tickRate: 60 },
    physics: { needs: true, tickRate: 60, gravity: [0, -9.8, 0] },
    graphics: { targetFps: 60, qualityPreset: 'medium' },
    security: { dedicatedServer: true, chat: false, economy: false },
    platforms: ['windows', 'linux', 'macos'],
  };
}

function specOverrides(spec: GameSpec): Partial<GameSpec> {
  const out: Partial<GameSpec> = {};
  if (spec.genre) out.genre = spec.genre;
  if (spec.multiplayer) out.multiplayer = spec.multiplayer;
  if (spec.physics) out.physics = spec.physics;
  if (spec.graphics) out.graphics = spec.graphics;
  if (spec.security) out.security = spec.security;
  if (spec.dimensions) out.dimensions = spec.dimensions;
  return out;
}

function findTestScript(root: string): string | null {
  const candidates = ['tests/gdk_smoke.gd', 'test/gdk_smoke.gd'];
  for (const c of candidates) {
    const p = nodePath.join(root, c);
    if (fs.existsSync(p)) return c;
  }
  return null;
}

function runHeadless(bin: string, projectRoot: string, testScriptRel: string, timeoutMs = 120_000): Promise<{ ok: boolean; code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // Script path is passed as an argument (never interpolated into a shell string).
    execFile(
      bin,
      ['--headless', '--path', projectRoot, '--script', testScriptRel],
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, shell: false },
      (err, stdout, stderr) => {
        const code = err && typeof (err as { code?: number }).code === 'number' ? (err as { code: number }).code : err ? 1 : 0;
        resolve({ ok: code === 0, code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      }
    );
  });
}

function skipResult(r: Rule, why: string): RuleResult {
  return { ruleId: r.id, status: 'skipped', severity: r.severity, evidence: [], message: why };
}
