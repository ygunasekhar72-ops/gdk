// GDK playtest bot — an agent-playing-as-player that exercises the built game
// through KEYBOARD EVENTS ONLY (it is a player, not a sim hacker) and reads
// window.__gdk.state solely to aim. Produces a structured report: milestones
// (moved / entered vehicle / delivered), observations (speeds, crashes,
// stuck events, peds moving, world bounds), console errors, screenshots.
// Reference bot genre: top-down open-world driving (the GDK demo genre).
// Spawned by @gdk/core playtest.ts — not run by hand.
const fs = require('node:fs');
const path = require('node:path');

const [, , url, outDir, maxSecondsStr] = process.argv;
const maxMs = (Number(maxSecondsStr) || 150) * 1000;

(async () => {
  let playwright;
  try {
    // resolution paths ride in via env from the orchestrator (core/playtest.ts)
    const paths = process.env.GDK_PLAYWRIGHT_PATHS
      ? JSON.parse(process.env.GDK_PLAYWRIGHT_PATHS)
      : [__dirname, process.cwd()];
    const entry = require.resolve('playwright', { paths });
    playwright = require(entry);
  } catch (e) {
    console.log('GDK:PLAYTEST-FAIL reason=playwright-not-resolvable');
    process.exit(1);
  }

  const browser = await playwright.chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page.waitForTimeout(2500);

  fs.mkdirSync(outDir, { recursive: true });
  const shot = (name) => page.screenshot({ path: path.join(outDir, `playtest-${name}.png`) });
  const report = {
    url,
    genre: 'driving',
    milestones: { moved: false, enteredVehicle: false, delivered: false },
    observations: {
      maxSpeedSeen: 0,
      clampHeld: null,
      crashEvents: 0,
      stuckEvents: 0,
      outOfBounds: false,
      pedsMoved: null,
      samples: 0,
    },
    consoleErrors: errors,
    screenshots: [],
  };

  const held = new Set();
  const setKey = async (code, down) => {
    if (down && !held.has(code)) { held.add(code); await page.keyboard.down(code); }
    if (!down && held.has(code)) { held.delete(code); await page.keyboard.up(code); }
  };
  const releaseAll = async () => { for (const k of [...held]) await setKey(k, false); };

  // road-grid waypoints (roads span the world on cell edges)
  const CELL = 60, RW = 12, NCELLS = 8;
  const nodeOf = (v) => ({
    i: Math.max(0, Math.min(NCELLS - 1, Math.round((v.x - RW / 2) / CELL))),
    j: Math.max(0, Math.min(NCELLS - 1, Math.round((v.y - RW / 2) / CELL))),
  });
  const nodePos = (i, j) => ({ x: i * CELL + RW / 2, y: j * CELL + RW / 2 });
  const wayTo = (from, to) => {
    const path = [];
    let i = from.i, j = from.j;
    while (i !== to.i) { i += Math.sign(to.i - i); path.push(nodePos(i, j)); }
    while (j !== to.j) { j += Math.sign(to.j - j); path.push(nodePos(i, j)); }
    return path;
  };

  const readState = () => page.evaluate(() => {
    const s = window.__gdk.state;
    const car = s.player.carIndex !== null ? s.cars[s.player.carIndex] : null;
    const ped0 = s.peds[0];
    return {
      px: car ? car.pos.x : s.player.pos.x,
      py: car ? car.pos.y : s.player.pos.y,
      heading: car ? car.heading : s.player.heading,
      speed: car ? Math.abs(car.speed) : 0,
      inCar: s.player.carIndex !== null,
      cx: s.checkpoint.x,
      cy: s.checkpoint.y,
      score: s.score,
      tick: s.tick,
      ped0x: ped0 ? ped0.pos.x : 0,
      ped0y: ped0 ? ped0.pos.y : 0,
      crashedRecently: s.events.length > 0 && s.events[s.events.length - 1].kind === 'crash' && s.tick - s.events[s.events.length - 1].tick < 5,
    };
  });

  const seek = async (tx, ty, mode) => {
    const st = await readState();
    let dx = tx - st.px;
    let dy = ty - st.py;
    const dist = Math.hypot(dx, dy) || 1;
    dx /= dist;
    dy /= dist;
    if (mode === 'walk') {
      // probe-verified mapping: W=-y, S=+y, A=-x, D=+x (plane axes)
      await setKey('KeyW', dy < -0.2);
      await setKey('KeyS', dy > 0.2);
      await setKey('KeyA', dx < -0.2);
      await setKey('KeyD', dx > 0.2);
    } else {
      const desired = Math.atan2(dy, dx);
      let diff = desired - st.heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      await setKey('KeyW', true);
      await setKey('KeyA', diff < -0.12);
      await setKey('KeyD', diff > 0.12);
    }
    return st;
  };

  const started = Date.now();
  let lastPedPos = null;
  let pedMovedSamples = 0;
  let pedSamples = 0;

  // Phase 1: walk to the nearest parked car
  let entered = false;
  for (let t = 0; t < 900 && !entered; t++) {
    const st = await page.evaluate(() => {
      const s = window.__gdk.state;
      let best = -1, bd = Infinity;
      for (let i = 0; i < s.cars.length; i++) {
        if (!s.cars[i].parked) continue;
        const d = Math.hypot(s.cars[i].pos.x - s.player.pos.x, s.cars[i].pos.y - s.player.pos.y);
        if (d < bd) { bd = d; best = i; }
      }
      return { bx: best >= 0 ? s.cars[best].pos.x : s.player.pos.x, by: best >= 0 ? s.cars[best].pos.y : s.player.pos.y, bd: best >= 0 ? bd : 0, inCar: s.player.carIndex !== null };
    });
    if (st.inCar) { entered = true; break; }
    const me = await page.evaluate(() => ({ x: window.__gdk.state.player.pos.x, y: window.__gdk.state.player.pos.y }));
    if (!report.milestones.moved && Math.hypot(me.x - st.bx, me.y - st.by) > 1) {
      // movement proven once the player is displaced from the car target
    }
    const path = wayTo(nodeOf(me), nodeOf({ x: st.bx, y: st.by }));
    path.push({ x: st.bx, y: st.by });
    while (path.length > 1 && Math.hypot(path[0].x - me.x, path[0].y - me.y) < 6) path.shift();
    const wp = path[0] ?? { x: st.bx, y: st.by };
    await seek(wp.x, wp.y, 'walk');
    if (report.observations.ped0x !== undefined) {
      // ped aliveness sampled in phase 2
    }
    if (st.bd < 2.2) {
      await releaseAll();
      await page.keyboard.press('KeyE');
      await page.waitForTimeout(200);
    }
    await page.waitForTimeout(120);
    if (Date.now() - started > maxMs) break;
  }
  await releaseAll();
  report.milestones.enteredVehicle = entered;
  await shot('entered-car');
  report.screenshots.push('playtest-entered-car.png');
  await page.waitForTimeout(800);

  // Phase 2: drive the road grid until delivery
  const startScore = await page.evaluate(() => window.__gdk.state.score);
  const startPed = await page.evaluate(() => { const p = window.__gdk.state.peds[0]; return p ? { x: p.pos.x, y: p.pos.y } : null; });
  let delivered = false;
  let recover = 0;
  let stuckFor = 0;
  let crashedShots = 0;
  const WORLD = 480;
  for (let t = 0; t < 2400 && !delivered; t++) {
    const st = await readState();
    if (!st.inCar) break;
    report.observations.maxSpeedSeen = Math.max(report.observations.maxSpeedSeen, st.speed);
    report.observations.samples += 1;
    if (st.crashedRecently) report.observations.crashEvents += 1;
    if (st.px < 1 || st.px > WORLD - 1 || st.py < 1 || st.py > WORLD - 1) report.observations.outOfBounds = true;
    if (startPed) {
      const ped = await page.evaluate(() => { const p = window.__gdk.state.peds[0]; return p ? { x: p.pos.x, y: p.pos.y } : null; });
      if (ped && lastPedPos && (Math.abs(ped.x - lastPedPos.x) > 0.01 || Math.abs(ped.y - lastPedPos.y) > 0.01)) pedMovedSamples += 1;
      if (ped) lastPedPos = ped;
      pedSamples += 1;
    }
    const path = wayTo(nodeOf({ x: st.px, y: st.py }), nodeOf({ x: st.cx, y: st.cy }));
    path.push({ x: st.cx, y: st.cy });
    while (path.length > 1 && Math.hypot(path[0].x - st.px, path[0].y - st.py) < 9) path.shift();
    const wp = path[0] ?? { x: st.cx, y: st.cy };
    stuckFor = st.speed < 0.5 && recover === 0 ? stuckFor + 1 : 0;
    if (recover > 0) {
      recover -= 1;
      await setKey('KeyW', false);
      await setKey('KeyS', true);
      await setKey('KeyA', true);
      await setKey('KeyD', false);
    } else if (stuckFor > 50) {
      recover = 50;
      stuckFor = 0;
      report.observations.stuckEvents += 1;
    } else if (st.crashedRecently) {
      recover = 40;
    } else {
      const desired = Math.atan2(wp.y - st.py, wp.x - st.px);
      let diff = desired - st.heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      await setKey('KeyW', true);
      await setKey('KeyS', false);
      await setKey('KeyA', diff < -0.12);
      await setKey('KeyD', diff > 0.12);
    }
    if (st.score > startScore) delivered = true;
    if (t === 150) { await shot('driving'); report.screenshots.push('playtest-driving.png'); }
    await page.waitForTimeout(110);
    if (Date.now() - started > maxMs) break;
  }
  await releaseAll();
  report.milestones.delivered = delivered;
  report.milestones.moved = report.observations.samples > 10;
  report.observations.pedsMoved = pedSamples > 5 ? pedMovedSamples / pedSamples > 0.3 : null;
  await shot('after-playtest');
  report.screenshots.push('playtest-after-playtest.png');
  report.consoleErrors = errors;
  fs.writeFileSync(path.join(outDir, 'playtest-report.json'), JSON.stringify(report, null, 2) + '\n');
  await browser.close();

  const m = report.milestones;
  console.log(`GDK:OK playtest: moved=${m.moved} entered=${m.enteredVehicle} delivered=${m.delivered} maxSpeed=${report.observations.maxSpeedSeen.toFixed(1)} crashes=${report.observations.crashEvents} stuck=${report.observations.stuckEvents} pedsMoved=${report.observations.pedsMoved} errors=${errors.length}`);
  if (m.moved && m.enteredVehicle && m.delivered && !report.observations.outOfBounds && errors.length === 0) {
    console.log('GDK:PLAYTEST-PASS');
    process.exit(0);
  }
  console.log('GDK:PLAYTEST-FAIL reason=' + (!m.moved ? 'no-movement' : !m.enteredVehicle ? 'no-vehicle-entry' : !m.delivered ? 'delivery-loop-incomplete' : report.observations.outOfBounds ? 'out-of-bounds' : 'console-errors'));
  process.exit(1);
})().catch((e) => {
  console.log('GDK:PLAYTEST-FAIL reason=' + String(e.message).slice(0, 160));
  process.exit(1);
});
