// GDK render smoke — headless proof that the game actually renders.
// Loads the page in Chromium (software GL), samples FPS, keeps two evidence
// screenshots, and fails on: blank frame, frozen frame, console errors,
// catastrophic FPS. Invoked by @gdk/core rendercheck.ts, not by hand.
const fs = require('node:fs');
const path = require('node:path');

const [, , url, outDir, warmMs, sampleMs, motionGapMs, minFps, minFrameBytes, modulePathsJson] = process.argv;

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

(async () => {
  const browser = await playwright.chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(Number(warmMs));

  fs.mkdirSync(outDir, { recursive: true });
  const frameA = await page.screenshot({ path: path.join(outDir, 'render-a.png') });

  const fps = await page.evaluate((ms) => new Promise((res) => {
    let n = 0;
    const t0 = performance.now();
    const tick = () => {
      n += 1;
      if (performance.now() - t0 < ms) requestAnimationFrame(tick);
      else res((n * 1000) / (performance.now() - t0));
    };
    requestAnimationFrame(tick);
  }), Number(sampleMs));

  await page.waitForTimeout(Number(motionGapMs));
  const frameB = await page.screenshot({ path: path.join(outDir, 'render-b.png') });

  // Optional: renderer stats if the project exposes them (window.__gdk.renderer.info
  // for web builds). Absent stats are reported as null, never invented.
  const info = await page.evaluate(() => {
    const g = window.__gdk || window;
    const r = (g.renderer && g.renderer.info) || null;
    if (!r) return null;
    const c = r.render || r;
    return {
      drawCalls: typeof c.calls === 'number' ? c.calls : null,
      triangles: typeof c.triangles === 'number' ? c.triangles : null,
    };
  });

  await browser.close();

  const report = {
    url,
    fps: Math.round(fps * 10) / 10,
    frameABytes: frameA.length,
    frameBBytes: frameB.length,
    framesIdentical: Buffer.compare(frameA, frameB) === 0,
    drawCalls: info ? info.drawCalls : null,
    triangles: info ? info.triangles : null,
    consoleErrors: errors,
    thresholds: { minFps: Number(minFps), minFrameBytes: Number(minFrameBytes) },
    screenshots: ['render-a.png', 'render-b.png'],
  };
  fs.writeFileSync(path.join(outDir, 'rendercheck.json'), JSON.stringify(report, null, 2) + '\n');

  const problems = [];
  if (report.frameABytes < Number(minFrameBytes)) {
    problems.push(`frame suspiciously small (${report.frameABytes} bytes < ${minFrameBytes}; likely blank/uniform image)`);
  }
  if (report.framesIdentical) {
    problems.push('frames identical across the motion window (render is frozen)');
  }
  if (report.fps < Number(minFps)) {
    problems.push(`fps ${report.fps} below catastrophic floor ${minFps} (software GL)`);
  }
  if (errors.length > 0) {
    problems.push(`console/page errors: ${errors.slice(0, 3).join(' | ')}`);
  }

  if (problems.length > 0) fail(problems.join('; '));
  console.log(`GDK:OK rendercheck: fps=${report.fps} frameA=${report.frameABytes}B motion=live drawCalls=${report.drawCalls ?? 'n/a'} triangles=${report.triangles ?? 'n/a'} consoleErrors=0`);
  console.log('GDK:RENDERCHECK-PASS');
  process.exit(0);
})().catch((e) => {
  fail('render smoke errored: ' + (e && e.message ? e.message : String(e)));
});
