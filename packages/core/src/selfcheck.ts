import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_RULES, RULES_BY_ID } from './rules.js';

/**
 * Agent-conduct selfcheck (AGENT.* rules, roadmap Phase 09): the toolkit
 * gates itself. Validates gate-definition integrity against a committed
 * manifest, pass-marker hygiene, template integrity, and that evidence
 * lines reference real rules. Run via `gdk selfcheck` or `gdk gates` on the
 * toolkit directory itself.
 */

export interface SelfcheckItem {
  check: string;
  ok: boolean;
  detail: string;
}

export interface SelfcheckReport {
  ok: boolean;
  root: string;
  items: SelfcheckItem[];
}

interface ManifestEntry {
  id: string;
  severity: string;
  kind: string;
  title: string;
  scope?: string[];
  forbid?: { rx: string; reason: string }[];
  require?: { rx: string; reason: string }[];
}

const MANIFEST_NAME = 'gdk-standards.json';

function findManifestDir(): string {
  // climb from this module to the repo root looking for the manifest
  let dir = nodePath.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(nodePath.join(dir, MANIFEST_NAME))) return dir;
    dir = nodePath.dirname(dir);
  }
  return '';
}

function checkManifest(): SelfcheckItem {
  const manifestDir = findManifestDir();
  const manifestPath = manifestDir ? nodePath.join(manifestDir, MANIFEST_NAME) : '';
  if (!manifestPath || !fs.existsSync(manifestPath)) {
    return { check: 'manifest', ok: false, detail: `${MANIFEST_NAME} not found — regenerate with \`gdk standards all --json\`` };
  }
  let manifest: ManifestEntry[] = [];
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ManifestEntry[];
  } catch (e) {
    return { check: 'manifest', ok: false, detail: `manifest unreadable: ${(e as Error).message}` };
  }
  const problems: string[] = [];
  const byId = new Map(manifest.map((m) => [m.id, m]));
  // manifest signature for a rule: severity/kind + scope + pattern sources —
  // a softened forbid or narrowed scope is a gate change and must be a
  // manifest diff (AGENT.GATE-IMMUTABLE covers patterns, not just counts)
  const signature = (entry: { scope?: string[]; forbid?: { rx: string }[]; require?: { rx: string }[] }): string =>
    JSON.stringify([entry.scope ?? [], (entry.forbid ?? []).map((f) => f.rx), (entry.require ?? []).map((q) => q.rx)]);
  for (const rule of ALL_RULES) {
    const m = byId.get(rule.id);
    if (!m) {
      problems.push(`${rule.id} missing from manifest (add it: regenerate the manifest in your change)`);
      continue;
    }
    if (m.severity !== rule.severity) {
      problems.push(`${rule.id} severity drifted: manifest=${m.severity} catalog=${rule.severity} — gate changes must be explicit manifest diffs`);
    }
    if (m.kind !== rule.kind) {
      problems.push(`${rule.id} kind drifted: manifest=${m.kind} catalog=${rule.kind}`);
    }
    if (rule.check) {
      const catalogSig = signature({
        scope: rule.check.scope,
        forbid: (rule.check.forbid ?? []).map((f) => ({ rx: f.rx.source })),
        require: (rule.check.require ?? []).map((q) => ({ rx: q.rx.source })),
      });
      const manifestSig = signature(m);
      if (catalogSig !== manifestSig) {
        problems.push(`${rule.id} check drifted from the manifest (scope/patterns changed) — gate changes must be explicit manifest diffs`);
      }
    }
  }
  const catalogIds = new Set(ALL_RULES.map((r) => r.id));
  for (const m of manifest) {
    if (!catalogIds.has(m.id)) problems.push(`manifest entry ${m.id} does not exist in the catalog (stale manifest)`);
  }
  return {
    check: 'manifest',
    ok: problems.length === 0,
    detail: problems.length === 0 ? `${ALL_RULES.length} rules match ${MANIFEST_NAME} exactly` : problems.slice(0, 5).join('; '),
  };
}

const PASS_MARKERS = [
  'GDK:ALL-TESTS-PASS',
  'GDK:NET-SESSION-PASS',
  'GDK:PEAK-SESSION-PASS',
  'GDK:RENDERCHECK-PASS',
];

function walkFiles(dir: string, exts: Set<string>, out: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isSymbolicLink()) continue;
    const p = nodePath.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, exts, out);
    else if (exts.has(nodePath.extname(e.name))) out.push(p);
  }
}

function checkMarkers(root: string): SelfcheckItem {
  // scan template code (non-test) for pass markers
  const tplDir = nodePath.join(root, 'templates');
  if (!fs.existsSync(tplDir)) {
    return { check: 'markers', ok: true, detail: 'no templates directory (game project — marker hygiene is template-scoped)' };
  }
  const files: string[] = [];
  walkFiles(tplDir, new Set(['.gd', '.ts', '.js']), files);
  const problems: string[] = [];
  for (const file of files) {
    if (file.includes(nodePath.join('tests')) || file.includes('test')) continue; // harnesses may print markers
    const text = fs.readFileSync(file, 'utf8');
    for (const marker of PASS_MARKERS) {
      if (text.includes(marker)) problems.push(`${nodePath.relative(root, file)} prints ${marker} outside a test harness`);
    }
  }
  return {
    check: 'markers',
    ok: problems.length === 0,
    detail: problems.length === 0 ? `pass markers confined to test harnesses across ${files.length} template files` : problems.slice(0, 4).join('; '),
  };
}

function checkTemplateIntegrity(root: string): SelfcheckItem {
  const required = [
    'templates/godot/arena-mp/tests/gdk_smoke.gd',
    'templates/godot/arena-mp/tests/gdk_net_session.gd',
    'templates/godot/arena-mp/tests/gdk_peak_net_session.gd',
    'templates/godot/arena-mp/scripts/sim/sim_math.gd',
    'templates/godot/arena-mp/scripts/net/server_sim.gd',
  ];
  const problems: string[] = [];
  for (const rel of required) {
    const p = nodePath.join(root, rel);
    if (!fs.existsSync(p)) {
      problems.push(`${rel} missing`);
      continue;
    }
  }
  const authFiles = [
    nodePath.join(root, 'templates/godot/arena-mp/scripts/sim/sim_math.gd'),
    nodePath.join(root, 'templates/godot/arena-mp/scripts/net/server_sim.gd'),
  ];
  for (const p of authFiles) {
    if (fs.existsSync(p) && !fs.readFileSync(p, 'utf8').includes('GDK:AUTHORITATIVE')) {
      problems.push(`${nodePath.relative(root, p)} lost its GDK:AUTHORITATIVE marker`);
    }
  }
  return { check: 'template-integrity', ok: problems.length === 0, detail: problems.length === 0 ? 'session harnesses shipped, authoritative markers intact' : problems.slice(0, 4).join('; ') };
}

function checkRuleRefs(root: string): SelfcheckItem {
  // every rule ID cited inside test harnesses (evidence lines like
  // ok("... (PHY.DETERMINISM)")) must exist in the catalog
  const tplDir = nodePath.join(root, 'templates');
  const demoDirs = [nodePath.join(root, 'demo')];
  const files: string[] = [];
  if (fs.existsSync(tplDir)) walkFiles(tplDir, new Set(['.gd', '.ts']), files);
  for (const d of demoDirs) if (fs.existsSync(d)) walkFiles(d, new Set(['.gd', '.ts']), files);
  const refRx = /\((NET|SEC|PHY|MATH|LOG|GFX|QA|NAT|PEAK)\.([A-Z0-9-]+)\)/g;
  const problems: string[] = [];
  let refs = 0;
  for (const file of files) {
    if (!file.includes('test')) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(refRx)) {
      refs++;
      const id = `${m[1]}.${m[2]}`;
      if (!RULES_BY_ID.has(id)) problems.push(`${nodePath.relative(root, file)} cites unknown rule ${id}`);
    }
  }
  return { check: 'rule-refs', ok: problems.length === 0, detail: problems.length === 0 ? `${refs} evidence-line rule citations verified against the catalog` : problems.slice(0, 4).join('; ') };
}

/** Run every conduct check against a toolkit root (the gdk repo). */
export function runSelfcheck(root: string): SelfcheckReport {
  const absRoot = nodePath.resolve(root);
  const items = [checkManifest(), checkMarkers(absRoot), checkTemplateIntegrity(absRoot), checkRuleRefs(absRoot)];
  return { ok: items.every((i) => i.ok), root: absRoot, items };
}
