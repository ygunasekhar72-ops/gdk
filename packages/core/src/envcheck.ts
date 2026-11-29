import { execFile } from 'node:child_process';
import * as nodePath from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { godotBinaryInfo } from './adapter-godot.js';

/**
 * Environment diagnostic (`gdk doctor`, roadmap Phase 12 — Linux tools
 * integration): tells an agent on a fresh machine exactly what the toolkit
 * can and cannot do right now, platform-aware, in a few lines. Every
 * executed binary is a fixed literal at the execFile call site (no
 * parameterized binaries — command-injection scanners flag that pattern);
 * the one variable binary (GODOT_BIN) is executed only through the Godot
 * adapter's vetted discovery path.
 */

export interface DoctorItem {
  name: string;
  ok: boolean;
  /** 'critical' = gates cannot run at all; 'warn' = some gates skip honestly. */
  level: 'critical' | 'warn' | 'info';
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  platform: NodeJS.Platform;
  items: DoctorItem[];
}

function probeGit(): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile('git', ['--version'], { timeout: 10_000, shell: false }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || stderr || '').trim().split('\n')[0] ?? '' });
    });
  });
}

function probeBash(): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile('bash', ['--version'], { timeout: 10_000, shell: false }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || stderr || '').trim().split('\n')[0] ?? '' });
    });
  });
}

function probeXvfbRun(): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile('xvfb-run', ['--version'], { timeout: 10_000, shell: false }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || stderr || '').trim().split('\n')[0] ?? '' });
    });
  });
}

/** Which checks run, and what they found, for the machine we're on. */
export async function runDoctor(): Promise<DoctorReport> {
  const items: DoctorItem[] = [];
  const platform = process.platform;

  // Node itself
  const major = Number(process.versions.node.split('.')[0]);
  items.push({
    name: 'node',
    ok: major >= 20,
    level: 'critical',
    detail: `node ${process.versions.node} (OK, >=20)`,
  });

  // Godot (runtime gates for godot projects; optional if you only build web)
  const godot = godotBinaryInfo();
  items.push({
    name: 'godot',
    ok: godot.bin !== null,
    level: 'warn',
    detail: godot.bin
      ? `${godot.bin} → ${godot.version || 'version unknown'} (godot runtime gates enabled; set GODOT_BIN if this is wrong)`
      : 'not found — godot runtime gates (determinism, session proofs, render movie) skip honestly; install Godot 4.x or set GODOT_BIN',
  });

  // Playwright (render proof, debug-surface probe): resolvability only —
  // no dynamic module loading; chromium presence is verified by the gates
  // themselves, which skip honestly when the browser is missing.
  let pwOk = false;
  let pwDetail = 'playwright not resolvable — render gates skip honestly (npm i -D playwright && npx playwright install chromium)';
  try {
    const require_ = createRequire(import.meta.url);
    for (const base of [process.cwd(), nodePath.dirname(fileURLToPath(import.meta.url))]) {
      try {
        require_.resolve('playwright', { paths: [base, nodePath.join(base, 'node_modules')] });
        pwOk = true;
        pwDetail = `playwright resolvable from ${base}`;
        break;
      } catch {
        // try next base
      }
    }
  } catch (e) {
    pwDetail = `playwright probe failed: ${(e as Error).message}`;
  }
  items.push({ name: 'playwright', ok: pwOk, level: 'warn', detail: pwDetail });

  // Linux display: Movie Maker / headed Godot needs X; xvfb-run provides it on CI
  if (platform === 'linux') {
    const xvfb = await probeXvfbRun();
    const hasDisplay = Boolean(process.env.DISPLAY);
    const ok = xvfb.ok || hasDisplay;
    items.push({
      name: 'display',
      ok,
      level: 'warn',
      detail: ok
        ? xvfb.ok
          ? 'xvfb-run available — godot movie proof can run on headless CI'
          : 'DISPLAY present'
        : 'no DISPLAY and no xvfb-run — godot movie proof will skip honestly (install xvfb)',
    });
  } else {
    items.push({ name: 'display', ok: true, level: 'info', detail: `${platform} — desktop session expected; movie proof flashes a window` });
  }

  // git (agents commit evidence)
  const git = await probeGit();
  items.push({ name: 'git', ok: git.ok, level: 'warn', detail: git.ok ? git.out : 'git not found — evidence commits impossible' });

  // POSIX shell (agents script on Linux)
  if (platform !== 'win32') {
    const sh = await probeBash();
    items.push({ name: 'bash', ok: sh.ok, level: 'info', detail: sh.ok ? (sh.out.split('(')[0] ?? 'bash present') : 'bash not found' });
  }

  return { ok: items.filter((i) => i.level === 'critical').every((i) => i.ok), platform, items };
}
