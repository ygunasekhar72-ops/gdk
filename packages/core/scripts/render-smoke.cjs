// GDK render smoke — headless proof that the game actually renders.
// One browser, N boot-states (default just 0): for each phase of the declared
// day cycle it loads url?tick=<boot>, samples FPS/jitter on the first phase,
// keeps evidence screenshots, and hard-fails any phase on: degenerate pixels
// (uniform frame / near-black / near-white void), frozen center crop,
// console errors, draw-call/triangle budget overruns, catastrophic FPS or
// multi-second stalls. Pixel analysis runs through scripts/pixelcheck.cjs.
// Invoked by @gdk/core rendercheck.ts, not by hand.
const fs = require('node:fs');
const path = require('node:path');
const { decodePng, analyzeFrame, changedRatioRegion } = require(path.join(__dirname, 'pixelcheck.cjs'));

const [, , url, outDir, warmMs, sampleMs, motionGapMs, minFps, minFrameBytes, modulePathsJson,
  maxDrawCalls, maxTriangles, maxP95FrameMs, bootTicksCsv] = process.argv;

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
const phases = (bootTicksCsv ?? '0').split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n));
if (phases.length === 0) phases.push(0);

(async () => {
  const browser = await playwright.chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  fs.mkdirSync(outDir, { recursive: true });
  const globalErrors = [];
  const phaseResults = [];
  let fps = 0;
  let frameTiming = { samples: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };

  for (let pi = 0; pi < phases.length; pi++) {
    const boot = phases[pi];
    const purl = url + (url.includes('?') ? '&' : '?') + 'tick=' + boot;
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(purl, { waitUntil: 'load', timeout: 30000 });
    await page.waitForTimeout(Number(warmMs));

    const frameA = await page.screenshot({ path: path.join(outDir, `render-phase${pi}-t${boot}.png`) });

    if (pi === 0) {
      // FPS + per-frame deltas measured once, on the first phase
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
      const sorted = [...deltas].sort((a, b) => a - b);
      const pct = (arr, q) => (arr.length ? Math.round(arr[Math.min(arr.length - 1, Math.floor(q * arr.length))]) : 0);
      fps = deltas.length > 1 ? Math.round((deltas.length * 1000) / deltas.reduce((s, d) => s + d, 0) * 10) / 10 : 0;
      frameTiming = { samples: deltas.length, p50Ms: pct(sorted, 0.5), p95Ms: pct(sorted, 0.95), maxMs: sorted.length ? Math.round(sorted[sorted.length - 1]) : 0 };
    }

    await page.waitForTimeout(Number(motionGapMs));
    const frameB = await page.screenshot({ path: path.join(outDir, `render-phase${pi}-t${boot}-b.png`) });

    const info = await page.evaluate(() => {
      const g = window.__gdk || window;
      const r = (g.renderer && g.renderer.info) || null;
      if (!r) return null;
      const c = r.render || r;
      return { drawCalls: typeof c.calls === 'number' ? c.calls : null, triangles: typeof c.triangles === 'number' ? c.triangles : null };
    });

    // SEC.DEBUG-SURFACE probe (first phase only): attack the debug handle
    // from inside the page — a hostile client with devtools does exactly this.
    let debugSurface = null;
    if (pi === 0) {
      debugSurface = await page.evaluate(() => {
        const g = window.__gdk;
        if (!g || !g.state) return { exposed: false, immutable: null, internalScore: null };
        let threw = false;
        const before = { score: window.__gdk.state.score };
        try {
          window.__gdk.state.score = 999;
          window.__gdk.state.player.pos.x += 50;
        } catch (e) {
          threw = true; // a frozen surface throws in strict mode — that's fine
        }
        const internalScore = window.__gdk.state.score; // fresh read = internal view
        return { exposed: true, threw, immutable: internalScore === before.score, internalScore };
      });
    }

    let analysis = null;
    let changed = null;
    let decodeError = null;
    try {
      const decA = decodePng(frameA);
      analysis = analyzeFrame(decA);
      changed = changedRatioRegion(decA.pixels, decodePng(frameB).pixels, decA.width, decA.height);
    } catch (e) {
      decodeError = String(e.message);
    }
    phaseResults.push({
      boot,
      fps: pi === 0 ? fps : null,
      frameABytes: frameA.length,
      frameBBytes: frameB.length,
      pixels: analysis,
      changedRatio: changed ? changed.full : null,
      changedCenterRatio: changed ? changed.center : null,
      drawCalls: info ? info.drawCalls : null,
      triangles: info ? info.triangles : null,
      debugSurface,
      consoleErrors: errors,
      decodeError,
    });
    globalErrors.push(...errors);
    await page.close();
  }

  await browser.close();

  const report = {
    url,
    fps,
    frameTiming,
    sweep: phases.length > 1,
    phases: phaseResults,
    frameABytes: phaseResults[0].frameABytes,
    frameBBytes: phaseResults[0].frameBBytes,
    pixels: { primary: phaseResults[0].pixels, changedRatio: phaseResults[0].changedRatio, changedCenterRatio: phaseResults[0].changedCenterRatio },
    drawCalls: phaseResults[0].drawCalls,
    triangles: phaseResults[0].triangles,
    consoleErrors: globalErrors,
    thresholds: {
      minFps: Number(minFps),
      minFrameBytes: Number(minFrameBytes),
      maxDominantColorRatio: 0.995,
      luminanceBand: [8, 250],
      ...BUDGETS,
    },
  };
  fs.writeFileSync(path.join(outDir, 'rendercheck.json'), JSON.stringify(report, null, 2) + '\n');

  // verdicts: every phase must clear pixel truth + budgets; fps/stall once
  const problems = [];
  for (const ph of phaseResults) {
    const tag = phases.length > 1 ? `[boot=${ph.boot}] ` : '';
    if (ph.pixels) {
      if (ph.pixels.dominantColorRatio >= 0.995) {
        problems.push(`${tag}degenerate render: ${Math.round(ph.pixels.dominantColorRatio * 100)}% of the frame is one flat color`);
      }
      if (ph.pixels.luminanceMean < 8 || ph.pixels.luminanceMean > 250) {
        problems.push(`${tag}frame luminance ${ph.pixels.luminanceMean} outside [8,250] (near-black/white void)`);
      }
      if (ph.changedCenterRatio !== null && ph.changedCenterRatio === 0) {
        problems.push(`${tag}3D view frozen — center crop identical across the motion window`);
      }
    } else {
      if (ph.frameABytes < Number(minFrameBytes)) {
        problems.push(`${tag}frame suspiciously small (${ph.frameABytes} bytes) — pixel decode failed: ${ph.decodeError}`);
      }
    }
    if (ph.drawCalls !== null && ph.drawCalls > BUDGETS.maxDrawCalls) {
      problems.push(`${tag}draw calls ${ph.drawCalls} over declared budget ${BUDGETS.maxDrawCalls}`);
    }
    if (ph.triangles !== null && ph.triangles > BUDGETS.maxTriangles) {
      problems.push(`${tag}triangles ${ph.triangles} over declared budget ${BUDGETS.maxTriangles}`);
    }
  }
  if (fps < Number(minFps)) {
    problems.push(`fps ${fps} below catastrophic floor ${minFps} (software GL)`);
  }
  if (frameTiming.p95Ms > BUDGETS.maxP95FrameMs) {
    problems.push(`p95 frame time ${frameTiming.p95Ms}ms > ${BUDGETS.maxP95FrameMs}ms (multi-second stalls)`);
  }
  if (globalErrors.length > 0) {
    problems.push(`console/page errors: ${globalErrors.slice(0, 3).join(' | ')}`);
  }
  const ds = phaseResults[0].debugSurface;
  if (ds && ds.exposed && ds.immutable !== true) {
    problems.push(`SEC.DEBUG-SURFACE: mutating the debug handle changed authoritative state (score after attack: ${ds.internalScore})`);
  }

  if (problems.length > 0) fail(problems.join('; '));
  const lum = phaseResults.map((p) => (p.pixels ? p.pixels.luminanceMean : '?')).join('/');
  const dcalls = phaseResults.map((p) => (p.drawCalls ?? 'n/a')).join('/');
  const chg = phaseResults[0].changedCenterRatio !== null ? ` center=${(phaseResults[0].changedCenterRatio * 100).toFixed(2)}%` : '';
  const dbg = ds && ds.exposed ? ` debug-surface=immutable` : '';
  console.log(`GDK:OK rendercheck: fps=${fps} p95=${frameTiming.p95Ms}ms drawCalls=${dcalls}/${BUDGETS.maxDrawCalls} lum=${lum}${chg} phases=${phaseResults.length} consoleErrors=0${dbg}`);
  console.log('GDK:RENDERCHECK-PASS');
  process.exit(0);
})().catch((e) => {
  fail('render smoke errored: ' + (e && e.message ? e.message : String(e)));
});
