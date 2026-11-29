// GDK Godot render proof checker — verifies Movie Maker frame output.
// Input: a directory of gdk-frame*.png written by `godot --write-movie`.
// Checks: enough frames for motion, non-degenerate pixels, luminance band,
// motion between first and last frame. Writes rendercheck.json and prints
// GDK:RENDERCHECK markers (the adapter greps them). No browser involved.
const fs = require('node:fs');
const path = require('node:path');
const { decodePng, analyzeFrame, changedRatioRegion } = require(path.join(__dirname, 'pixelcheck.cjs'));

const [, , framesDir, outDir] = process.argv;

function fail(msg) {
  console.log('GDK:RENDERCHECK-FAIL ' + msg);
  process.exit(1);
}

const frames = fs.readdirSync(framesDir).filter((f) => f.endsWith('.png')).sort();
if (frames.length < 2) {
  fail(`movie maker produced ${frames.length} frame(s) — need at least 2 for a motion proof`);
}

let first;
let last;
let analysisFirst;
let analysisLast;
let changed = null;
try {
  const bufFirst = fs.readFileSync(path.join(framesDir, frames[0]));
  const bufLast = fs.readFileSync(path.join(framesDir, frames[frames.length - 1]));
  first = decodePng(bufFirst);
  last = decodePng(bufLast);
  analysisFirst = analyzeFrame(first);
  analysisLast = analyzeFrame(last);
  changed = changedRatioRegion(first.pixels, last.pixels, first.width, first.height);
} catch (e) {
  fail('pixel decode failed on movie frames: ' + e.message);
}

const report = {
  engine: 'godot (Movie Maker offscreen capture)',
  frames: frames.length,
  frameSize: `${first.width}x${first.height}`,
  fps: null, // Movie Maker uses a fixed virtual clock — real FPS is a hardware-QA number
  drawCalls: null,
  pixels: { firstFrame: analysisFirst, lastFrame: analysisLast, changedRatio: changed.full, changedCenterRatio: changed.center },
  consoleErrors: [],
  thresholds: { maxDominantColorRatio: 0.995, luminanceBand: [8, 250] },
  screenshots: [frames[0], frames[frames.length - 1]],
};
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'rendercheck.json'), JSON.stringify(report, null, 2) + '\n');

const problems = [];
if (analysisLast.dominantColorRatio >= 0.995) {
  problems.push(`degenerate render: ${Math.round(analysisLast.dominantColorRatio * 100)}% of the final frame is one flat color (missing camera? empty scene?)`);
}
if (analysisLast.luminanceMean < 8 || analysisLast.luminanceMean > 250) {
  problems.push(`frame luminance ${analysisLast.luminanceMean} outside [8,250]`);
}
if (changed.center === 0) {
  problems.push('first and last frames identical in the center crop (render is frozen)');
}
if (problems.length > 0) fail(problems.join('; '));

console.log(`GDK:OK rendercheck(godot): frames=${frames.length} size=${report.frameSize} lum=${analysisLast.luminanceMean} changed=${(changed.full * 100).toFixed(2)}% center=${(changed.center * 100).toFixed(2)}% motion=live`);
console.log('GDK:RENDERCHECK-PASS');
process.exit(0);
