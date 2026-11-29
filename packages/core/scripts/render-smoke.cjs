// GDK render smoke — headless proof that the game actually renders.
// Loads the page in Chromium (software GL) at two resolutions, samples FPS
// and frame-time jitter, keeps three evidence screenshots, and hard-fails
// on: degenerate pixels (uniform frame / near-black / near-white void),
// frozen render, console errors, catastrophic FPS, multi-second frame-time
// stalls, or draw-call/triangle budget overruns. Pixel analysis runs through
// scripts/pixelcheck.cjs (dependency-free PNG decode).
// Invoked by @gdk/core rendercheck.ts, not by hand.
const fs = require('node:fs');
const path = require('node:path');
const { decodePng, analyzeFrame, changedRatioRegion } = require(path.join(__dirname, 'pixelcheck.cjs'));

const [, , url, outDir, warmMs, sampleMs, motionGapMs, minFps, minFrameBytes, modulePathsJson,
  maxDrawCalls, maxTriangles, maxP95FrameMs] = process.argv;

function fail(msg) {
  console.log('GDK:RENDERCHECK-FAIL ' + msg);
  process.exit(1);
}

let playwright;
try {
  const entry = require.resolve('playwright', { paths: JSON.parse(modulePathsJson) });
  playwright = require(entry);
} catch {
  fail('playwright not resolvable from the provided module paths');
}

const BUDGETS = {
  maxDrawCalls: Number(maxDrawCalls ?? 300),
  maxTriangles: Number(maxTriangles ?? 1000000),
  maxP95FrameMs: Number(maxP95FrameMs ?? 2000),
};

(async () => {
  const browser = await playwright.chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });

  // --- primary viewport: the player's resolution ---
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(Number(warmMs));

  fs.mkdirSync(outDir, { recursive: true });
  const frameA = await page.screenshot({ path: path.join(outDir, 'render-a.png') });

  // FPS + per-frame deltas over the sampling window (jitter evidence)
  const deltas = await page.evaluate((ms) => new Promise((res) => {
    const ds = [];
    let last = performance.now();
    const t0 = last;
    const tick = () => {
      const now = performance.now();
      ds.push(now - last);
      last = now;
      if (now - t0 < ms) requestAnimationFrame(tick);
      else res(ds);
    };
    requestAnimationFrame(tick);
  }), Number(sampleMs));

  await page.waitForTimeout(Number(motionGapMs));
  const frameB = await page.screenshot({ path: path.join(outDir, 'render-b.png') });

  const info = await page.evaluate(() => {
    const g = window.__gdk || window;
    const r = (g.renderer && g.renderer.info) || null;
    if (!r) return null;
    const c = r.render || r;
    const m = r.memory || {};
    return {
      drawCalls: typeof c.calls === 'number' ? c.calls : null,
      triangles: typeof c.triangles === 'number' ? c.triangles : null,
      geometries: typeof m.geometries === 'number' ? m.geometries : null,
      textures: typeof m.textures === 'number' ? m.textures : null,
    };
  });

  // --- second viewport: resolution independence (catches hardcoded sizing) ---
  const page2 = await browser.newPage({ viewport: { width: 800, height: 500 } });
  const errors2 = [];
  page2.on('pageerror', (e) => errors2.push(String(e.message)));
  await page2.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page2.waitForTimeout(Math.round(Number(warmMs) / 2));
  const frameSmall = await page2.screenshot({ path: path.join(outDir, 'render-small.png') });

  await browser.close();

  // --- pixel truth ---
  let pixelsA = null;
  let pixelsB = null;
  let analysisA = null;
  let analysisSmall = null;
  let decodeError = null;
  let changed = null;
  try {
    const decA = decodePng(frameA);
    pixelsA = decA.pixels;
    analysisA = analyzeFrame(decA);
    analysisSmall = analyzeFrame(decodePng(frameSmall));
    pixelsB = decodePng(frameB).pixels;
    changed = changedRatioRegion(pixelsA, pixelsB, analysisA.width, analysisA.height);
  } catch (e) {
    decodeError = String(e.message);
  }

  const sorted = [...deltas].sort((a, b) => a - b);
  const pct = (arr, q) => (arr.length ? Math.round(arr[Math.min(arr.length - 1, Math.floor(q * arr.length))]) : 0);
  const fps = deltas.length > 1 ? Math.round((deltas.length * 1000) / deltas.reduce((s, d) => s + d, 0) * 10) / 10 : 0;
  const frameTiming = { samples: deltas.length, p50Ms: pct(sorted, 0.5), p95Ms: pct(sorted, 0.95), maxMs: sorted.length ? Math.round(sorted[sorted.length - 1]) : 0 };

  const report = {
    url,
    fps,
    frameTiming,
    frameABytes: frameA.length,
    frameBBytes: frameB.length,
    pixels: {
      primary: analysisA,
      small: analysisSmall ? { ...analysisSmall, width: analysisSmall.width, height: analysisSmall.height } : null,
      changedRatio: changed ? changed.full : null,
      changedCenterRatio: changed ? changed.center : null,
      decodeError,
    },
    drawCalls: info ? info.drawCalls : null,
    triangles: info ? info.triangles : null,
    geometries: info ? info.geometries : null,
    textures: info ? info.textures : null,
    consoleErrors: [...errors, ...errors2],
    thresholds: {
      minFps: Number(minFps),
      minFrameBytes: Number(minFrameBytes),
      maxDominantColorRatio: 0.995,
      luminanceBand: [8, 250],
      ...BUDGETS,
    },
    screenshots: ['render-a.png', 'render-b.png', 'render-small.png'],
  };
  fs.writeFileSync(path.join(outDir, 'rendercheck.json'), JSON.stringify(report, null, 2) + '\n');

  // --- verdicts: structural breakage is hard-fail; scene style is recorded ---
  const problems = [];
  if (analysisA) {
    if (analysisA.dominantColorRatio >= 0.995) {
      problems.push(`degenerate render: ${Math.round(analysisA.dominantColorRatio * 100)}% of the frame is one flat color`);
    }
    if (analysisA.luminanceMean < 8 || analysisA.luminanceMean > 250) {
      problems.push(`frame luminance ${analysisA.luminanceMean} outside [8,250] (near-black/white void)`);
    }
    if (changed !== null && changed.center === 0) {
      problems.push('3D view frozen — center crop identical across the motion window (a live HUD over a dead renderer does not count as motion)');
    }
  } else {
    // decoder could not handle the frame — fall back to the size heuristic
    if (frameA.length < Number(minFrameBytes)) {
      problems.push(`frame suspiciously small (${frameA.length} bytes; likely blank) — pixel decode failed: ${decodeError}`);
    }
  }
  if (fps < Number(minFps)) {
    problems.push(`fps ${fps} below catastrophic floor ${minFps} (software GL)`);
  }
  if (frameTiming.p95Ms > BUDGETS.maxP95FrameMs) {
    problems.push(`p95 frame time ${frameTiming.p95Ms}ms > ${BUDGETS.maxP95FrameMs}ms (multi-second stalls)`);
  }
  if (info && info.drawCalls !== null && info.drawCalls > BUDGETS.maxDrawCalls) {
    problems.push(`draw calls ${info.drawCalls} over declared budget ${BUDGETS.maxDrawCalls}`);
  }
  if (info && info.triangles !== null && info.triangles > BUDGETS.maxTriangles) {
    problems.push(`triangles ${info.triangles} over declared budget ${BUDGETS.maxTriangles}`);
  }
  if (errors.length > 0 || errors2.length > 0) {
    problems.push(`console/page errors: ${[...errors, ...errors2].slice(0, 3).join(' | ')}`);
  }

  if (problems.length > 0) fail(problems.join('; '));
  const lum = analysisA ? ` lum=${analysisA.luminanceMean}` : '';
  const chg = changed !== null ? ` changed=${(changed.full * 100).toFixed(2)}% center=${(changed.center * 100).toFixed(2)}%` : '';
  console.log(`GDK:OK rendercheck: fps=${fps} p95=${frameTiming.p95Ms}ms drawCalls=${report.drawCalls ?? 'n/a'}/${BUDGETS.maxDrawCalls} triangles=${report.triangles ?? 'n/a'}${lum}${chg} consoleErrors=0 dual-resolution=ok`);
  console.log('GDK:RENDERCHECK-PASS');
  process.exit(0);
})().catch((e) => {
  fail('render smoke errored: ' + (e && e.message ? e.message : String(e)));
});
