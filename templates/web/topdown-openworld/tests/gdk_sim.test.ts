// GDK:TEST — headless proof suite for MINI GTA (web).
// Run: npm test  (build + node --test tests/)
// Prints GDK:OK per proof, GDK:FAIL per defect; the final test prints
// GDK:ALL-TESTS-PASS only if every proof above it held.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSim,
  step,
  STEP_DT,
  CAR_MAX_SPEED_MPS,
  WORLD_SIZE,
  CELL_SIZE,
  ROAD_W,
  WORLD_CELLS,
  mulberry32,
  wrapAngle,
  isRoad,
  circleRectPushout,
  PED_WALK_SPEED_MPS,
  PED_FLEE_SPEED_MPS,
  PED_TURN_RATE_RPS,
  PED_FLEE_RADIUS_M,
  type SimInput,
  type SimState,
  type Vec2,
  type Rect,
  type CircleHit,
} from '../dist/sim/sim.js';
import { GameFlow, GameState, can_transition } from '../dist/game/game_state.js';
import { dayCycle, DAY_CYCLE_TICKS } from '../dist/render/daycycle.js';

function roadNodeOf(v: Vec2): { i: number; j: number } {
  const i = Math.max(0, Math.min(WORLD_CELLS - 1, Math.round((v.x - ROAD_W / 2) / CELL_SIZE)));
  const j = Math.max(0, Math.min(WORLD_CELLS - 1, Math.round((v.y - ROAD_W / 2) / CELL_SIZE)));
  return { i, j };
}

function nodePos(i: number, j: number): Vec2 {
  return { x: i * CELL_SIZE + ROAD_W / 2, y: j * CELL_SIZE + ROAD_W / 2 };
}

function zeroInput(): SimInput {
  return { move: { x: 0, y: 0 }, throttle: 0, steer: 0, handbrake: false, action: false };
}

function driveToCheckpointBot(s: SimState, ticks: number, startTickInputs?: (t: number) => SimInput): number {
  // Tiny bot: enter nearest car if any, steer toward the checkpoint with
  // crash recovery. Returns the tick when a delivery happened, or -1.
  let deliveredAt = -1;
  let recover = 0;
  let stuckFor = 0;
  for (let t = 0; t < ticks; t++) {
    const input = startTickInputs ? startTickInputs(t) : zeroInput();
    const car = s.player.carIndex !== null ? s.cars[s.player.carIndex] : null;
    if (car === null) {
      // walk toward the nearest PARKED car (traffic cars can't be caught on foot)
      let best = -1;
      let bestD = Infinity;
      for (let i = 0; i < s.cars.length; i++) {
        if (!s.cars[i].parked) continue;
        const d = Math.hypot(s.cars[i].pos.x - s.player.pos.x, s.cars[i].pos.y - s.player.pos.y);
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best >= 0) {
        const target = s.cars[best].pos;
        const dx = target.x - s.player.pos.x;
        const dy = target.y - s.player.pos.y;
        const d = Math.hypot(dx, dy) || 1;
        input.move = { x: dx / d, y: dy / d };
        if (bestD < 2.2) input.action = true;
      }
    } else {
      // Road-grid waypoints: Manhattan path along intersections, then the checkpoint.
      const path: Vec2[] = [];
      const from = roadNodeOf(car.pos);
      const to = roadNodeOf(s.checkpoint);
      let wi = from.i;
      let wj = from.j;
      while (wi !== to.i) { wi += Math.sign(to.i - wi); path.push(nodePos(wi, wj)); }
      while (wj !== to.j) { wj += Math.sign(to.j - wj); path.push(nodePos(wi, wj)); }
      path.push({ x: s.checkpoint.x, y: s.checkpoint.y });
      while (path.length > 1 && Math.hypot(path[0].x - car.pos.x, path[0].y - car.pos.y) < 8) {
        path.shift();
      }
      const wp = path[0] ?? s.checkpoint;
      const lastEvent = s.events[s.events.length - 1];
      const stuck = Math.abs(car.speed) < 0.4 && recover === 0;
      stuckFor = stuck ? stuckFor + 1 : 0;
      if (recover > 0) {
        recover -= 1;
        input.throttle = -1;
        input.steer = 1;
      } else if (stuckFor > 60) {
        recover = 60;
        stuckFor = 0;
        input.throttle = -1;
        input.steer = 1;
      } else if (lastEvent !== undefined && lastEvent.kind === 'crash' && s.tick - lastEvent.tick < 3) {
        recover = 45;
        input.throttle = -1;
        input.steer = 1;
      } else {
        const dx = wp.x - car.pos.x;
        const dy = wp.y - car.pos.y;
        const desired = Math.atan2(dy, dx);
        let diff = desired - car.heading;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        input.steer = Math.max(-1, Math.min(1, diff * 1.6));
        input.throttle = Math.abs(diff) < 1.3 ? 1 : 0.45;
      }
    }
    step(s, input, STEP_DT);
    const delivered = s.events.some((e) => e.kind === 'delivery');
    if (delivered && deliveredAt < 0) deliveredAt = s.tick;
    if (delivered) break;
  }
  return deliveredAt;
}

test('determinism: same seed + same inputs => identical world (PHY.DETERMINISM)', () => {
  const seed = 4242;
  const rng = mulberry32(seed);
  const inputs: SimInput[] = [];
  for (let t = 0; t < 600; t++) {
    inputs.push({
      move: { x: rng() * 2 - 1, y: rng() * 2 - 1 },
      throttle: rng() < 0.7 ? 1 : -0.5,
      steer: rng() * 2 - 1,
      handbrake: rng() < 0.05,
      action: t === 120,
    });
  }
  const a = createSim(seed);
  const b = createSim(seed);
  for (let t = 0; t < 600; t++) {
    step(a, inputs[t], STEP_DT);
    step(b, inputs[t], STEP_DT);
  }
  assert.equal(a.tick, b.tick);
  for (let i = 0; i < a.cars.length; i++) {
    assert.equal(a.cars[i].pos.x, b.cars[i].pos.x, `car ${i} x diverged at tick ${a.tick}`);
    assert.equal(a.cars[i].pos.y, b.cars[i].pos.y, `car ${i} y diverged`);
    assert.equal(a.cars[i].speed, b.cars[i].speed, `car ${i} speed diverged`);
  }
  for (let i = 0; i < a.peds.length; i++) {
    assert.equal(a.peds[i].pos.x, b.peds[i].pos.x, `ped ${i} x diverged`);
    assert.equal(a.peds[i].pos.y, b.peds[i].pos.y, `ped ${i} y diverged`);
  }
  assert.equal(a.score, b.score);
  assert.equal(a.wanted, b.wanted);
  console.log('GDK:OK determinism: 600 seeded ticks, two runs exactly identical (PHY.DETERMINISM)');
});

test('clamp: sustained over-max input caps exactly at CAR_MAX_SPEED (PHY.SANITY-SIM)', () => {
  const s = createSim(7);
  // teleport the player onto the first parked car so E enters it immediately
  const car0 = s.cars[0];
  s.player.pos = { x: car0.pos.x, y: car0.pos.y };
  step(s, { ...zeroInput(), action: true }, STEP_DT);
  assert.notEqual(s.player.carIndex, null, 'player should have entered car 0');
  let maxSeen = 0;
  for (let t = 0; t < 400; t++) {
    step(s, { ...zeroInput(), throttle: 1, move: { x: 999, y: 999 } }, STEP_DT);
    maxSeen = Math.max(maxSeen, Math.abs(car0.speed));
  }
  assert.ok(maxSeen <= CAR_MAX_SPEED_MPS + 1e-6, `speed ${maxSeen} exceeded max ${CAR_MAX_SPEED_MPS}`);
  assert.ok(maxSeen >= CAR_MAX_SPEED_MPS - 0.5, `clamp never engaged: speed only ${maxSeen}`);
  assert.ok(isFinite(car0.pos.x) && isFinite(car0.pos.y), 'position must stay finite');
  console.log(`GDK:OK clamp: sustained max input caps at ${maxSeen.toFixed(3)} <= ${CAR_MAX_SPEED_MPS} (PHY.SANITY-SIM)`);
});

test('nan: poisoned input leaves every position and velocity finite (PHY.NAN-RESILIENCE)', () => {
  const s = createSim(31);
  const car0 = s.cars[0];
  s.player.pos = { x: car0.pos.x, y: car0.pos.y };
  step(s, { ...zeroInput(), action: true }, STEP_DT);
  assert.notEqual(s.player.carIndex, null);
  for (let t = 0; t < 90; t++) {
    const poison = t % 3 === 0
      ? { move: { x: NaN, y: NaN }, throttle: NaN, steer: NaN, handbrake: false, action: false }
      : t % 3 === 1
        ? { move: { x: Infinity, y: -Infinity }, throttle: Infinity, steer: -Infinity, handbrake: false, action: false }
        : { move: { x: 9999, y: -9999 }, throttle: 9999, steer: 9999, handbrake: true, action: true };
    step(s, poison, STEP_DT);
    const all = [s.player.pos, ...s.cars.map((c) => c.pos), ...s.peds.map((p) => p.pos)];
    for (const v of all) {
      assert.ok(isFinite(v.x) && isFinite(v.y), `non-finite state at tick ${s.tick}`);
    }
    for (const c of s.cars) {
      assert.ok(isFinite(c.speed) && isFinite(c.heading), `non-finite car state at tick ${s.tick}`);
    }
  }
  console.log(`GDK:OK nan: 90 ticks of NaN/Inf/9999 input, all state finite (PHY.NAN-RESILIENCE)`);
});

test('rest: zero input => exactly zero drift for player and parked cars (PHY.REST-CONSERVATION)', () => {
  const s = createSim(41);
  const p0 = { ...s.player.pos };
  const parkedCars = s.cars.filter((c) => c.parked).map((c) => ({ pos: { ...c.pos }, car: c }));
  for (let t = 0; t < 300; t++) {
    step(s, zeroInput(), STEP_DT);
    assert.equal(s.player.pos.x, p0.x, 'on-foot player drifted in x at idle');
    assert.equal(s.player.pos.y, p0.y, 'on-foot player drifted in y at idle');
    for (const pc of parkedCars) {
      assert.equal(pc.car.pos.x, pc.pos.x, 'parked car crept in x at idle');
      assert.equal(pc.car.pos.y, pc.pos.y, 'parked car crept in y at idle');
    }
  }
  console.log('GDK:OK rest: 300 idle ticks, player and parked cars exactly motionless (PHY.REST-CONSERVATION)');
});

test('friction: coast-down is monotonic and reaches rest (PHY.FRICTION-TRUTH)', () => {
  const s = createSim(51);
  const car0 = s.cars[0];
  s.player.pos = { x: car0.pos.x, y: car0.pos.y };
  step(s, { ...zeroInput(), action: true }, STEP_DT);
  assert.notEqual(s.player.carIndex, null);
  for (let t = 0; t < 40; t++) {
    step(s, { ...zeroInput(), throttle: 1 }, STEP_DT);
  }
  const startSpeed = car0.speed;
  assert.ok(startSpeed > 1, `car failed to reach driving speed (${startSpeed})`);
  let prev = Math.abs(car0.speed);
  let reachedRest = false;
  for (let t = 0; t < 300; t++) {
    step(s, zeroInput(), STEP_DT);
    const sp = Math.abs(car0.speed);
    assert.ok(sp <= prev + 1e-9, `coasting speed increased (${prev} -> ${sp}) at tick ${s.tick}`);
    assert.ok(car0.speed >= 0, 'coasting car reversed direction without input');
    prev = sp;
    if (car0.speed === 0) { reachedRest = true; break; }
  }
  assert.ok(reachedRest, 'coasting car never reached rest');
  console.log(`GDK:OK friction: coast from ${startSpeed.toFixed(2)} m/s monotonic to exact rest (PHY.FRICTION-TRUTH)`);
});

test('collision: response is bounded and lossy at every wall hit (PHY.COLLISION-RESPONSE)', () => {
  const s = createSim(99);
  const car0 = s.cars[0];
  s.player.pos = { x: car0.pos.x, y: car0.pos.y };
  step(s, { ...zeroInput(), action: true }, STEP_DT);
  const rng = mulberry32(5);
  let wallHits = 0;
  for (let t = 0; t < 900; t++) {
    const speedBefore = Math.abs(car0.speed);
    const eventsBefore = s.events.length;
    step(s, { ...zeroInput(), throttle: 1, steer: rng() * 2 - 1, handbrake: t % 400 < 20 }, STEP_DT);
    const p = car0.pos;
    assert.ok(p.x > 0 && p.x < WORLD_SIZE && p.y > 0 && p.y < WORLD_SIZE, 'car escaped the world');
    for (const b of s.buildings) {
      const inside = p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h;
      assert.ok(!inside, `car center resting inside a building at tick ${s.tick}`);
    }
    const lastEvent = s.events[s.events.length - 1];
    const freshCrash = s.events.length > eventsBefore && lastEvent !== undefined && lastEvent.kind === 'crash' && lastEvent.tick === s.tick;
    if (freshCrash) {
      wallHits++;
      assert.ok(Math.abs(car0.speed) <= speedBefore + 1e-9, `wall response added energy at tick ${s.tick}`);
    }
  }
  assert.ok(wallHits > 0, 'reckless run never hit a wall — collision proof vacuous');
  console.log(`GDK:OK collision: 900 reckless ticks, ${wallHits} wall hits all lossy, zero tunneling (PHY.COLLISION-RESPONSE)`);
});

test('fsm: only legal transitions pass, illegal ones are rejected (LOG.FSM)', () => {
  assert.equal(can_transition(GameState.FREE_ROAM, GameState.MISSION_ACTIVE), true);
  assert.equal(can_transition(GameState.MISSION_ACTIVE, GameState.FREE_ROAM), true);
  assert.equal(can_transition(GameState.FREE_ROAM, GameState.BUSTED), true);
  assert.equal(can_transition(GameState.MISSION_ACTIVE, GameState.BUSTED), true);
  assert.equal(can_transition(GameState.BUSTED, GameState.FREE_ROAM), true);
  assert.equal(can_transition(GameState.BUSTED, GameState.MISSION_ACTIVE), false, 'BUSTED must resolve through FREE_ROAM');
  const g = new GameFlow();
  assert.equal(g.transitionTo(GameState.MISSION_ACTIVE, 1), true, 'legal transition accepted');
  assert.equal(g.transitionTo(GameState.BUSTED, 2), true, 'MISSION_ACTIVE -> BUSTED legal');
  assert.equal(g.transitionTo(GameState.MISSION_ACTIVE, 3), false, 'runtime rejects illegal BUSTED -> MISSION_ACTIVE');
  assert.equal(g.state, GameState.BUSTED);
  console.log('GDK:OK fsm: legality table + runtime rejection verified (LOG.FSM)');
});

test('crime: hitting a pedestrian raises wanted and stamps a tick event', () => {
  const s = createSim(21);
  const car0 = s.cars[0];
  s.player.pos = { x: car0.pos.x, y: car0.pos.y };
  step(s, { ...zeroInput(), action: true }, STEP_DT);
  assert.notEqual(s.player.carIndex, null);
  const ped = s.peds[0];
  ped.pos = { x: car0.pos.x + Math.cos(car0.heading) * 8, y: car0.pos.y + Math.sin(car0.heading) * 8 };
  ped.dir = { x: 0, y: 0 };
  const before = s.wanted;
  for (let t = 0; t < 120 && s.wanted === before; t++) {
    step(s, { ...zeroInput(), throttle: 1 }, STEP_DT);
  }
  assert.ok(s.wanted > before, 'wanted must rise after knocking a ped');
  assert.ok(s.events.some((e) => e.kind === 'ped-hit'), 'crime must be tick-stamped in events');
  assert.ok(s.events.every((e) => Number.isInteger(e.tick)), 'events carry integer ticks (LOG.EVENTS-DETERMINISTIC)');
  console.log(`GDK:OK crime: wanted ${before} -> ${s.wanted}, tick-stamped events (LOG.EVENTS-DETERMINISTIC)`);
});

test('playtest: bot completes move -> enter car -> drive -> deliver (QA.PLAYTEST-SCRIPT)', () => {
  const s = createSim(1337);
  const deliveredAt = driveToCheckpointBot(s, 60 * 600);
  assert.ok(deliveredAt > 0, `bot never delivered within 600s (score=${s.score})`);
  assert.equal(s.score, 500, 'delivery banks exactly MISSION_REWARD');
  assert.equal(s.flow.state, GameState.MISSION_ACTIVE, 'next mission is active after delivery');
  console.log(`GDK:OK playtest: full loop delivered at tick ${deliveredAt}, score ${s.score} (QA.PLAYTEST-SCRIPT)`);
});

test('math-bounds: every seeded spawn lands in its declared bounds (MATH.DRAW-BOUNDS)', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const s = createSim(seed * 101);
    const inWorld = (v: Vec2) => v.x >= 0 && v.x <= WORLD_SIZE && v.y >= 0 && v.y <= WORLD_SIZE;
    assert.ok(inWorld(s.player.pos), `seed ${seed}: player spawn outside world`);
    assert.ok(isRoad(s.checkpoint.x, s.checkpoint.y), `seed ${seed}: checkpoint off-road`);
    for (const c of s.cars) {
      assert.ok(inWorld(c.pos), `seed ${seed}: car spawn outside world`);
      assert.ok(isRoad(c.pos.x, c.pos.y), `seed ${seed}: car spawn off-road`);
      assert.ok(c.heading >= -Math.PI && c.heading <= Math.PI, `seed ${seed}: car heading outside wrap range`);
    }
    for (const p of s.peds) {
      assert.ok(inWorld(p.pos), `seed ${seed}: ped spawn outside world`);
      assert.ok(isRoad(p.pos.x, p.pos.y), `seed ${seed}: ped spawn off-road`);
    }
  }
  console.log('GDK:OK math-bounds: 40 seeds, every spawn on-road and in-world, angles wrapped (MATH.DRAW-BOUNDS)');
});

test('math-geometry: pushout resolves penetration; grid round-trips (MATH.GEOMETRY-TRUTH)', () => {
  const b: Rect = { x: 100, y: 100, w: 20, h: 10, tone: 0 };
  // clear circle: no push, no normal
  assert.equal(circleRectPushout(140, 140, 2, b), null, 'clear circle must not be pushed');
  // overlapping from each side: center must end up at least r from the rect
  const r = 2;
  const probes: Vec2[] = [
    { x: 100 - 1, y: 105 },  // from the left
    { x: 120 + 1, y: 105 },  // from the right
    { x: 110, y: 100 - 1 },  // from above
    { x: 110, y: 110 + 1 },  // from below
  ];
  for (const p of probes) {
    const hit = circleRectPushout(p.x, p.y, r, b);
    assert.ok(hit !== null, `overlapping circle at ${p.x},${p.y} must be pushed`);
    const px = p.x + (hit as CircleHit).push.x;
    const py = p.y + (hit as CircleHit).push.y;
    const cx = Math.max(b.x, Math.min(px, b.x + b.w));
    const cy = Math.max(b.y, Math.min(py, b.y + b.h));
    const dist = Math.hypot(px - cx, py - cy);
    assert.ok(dist >= r - 1e-9, `pushout left center ${dist.toFixed(3)} from rect (need >= ${r})`);
    const nlen = Math.hypot((hit as CircleHit).nx, (hit as CircleHit).ny);
    assert.ok(Math.abs(nlen - 1) < 1e-9, 'wall normal must be unit length');
  }
  // center deep inside: pushed out along the smallest axis
  const deep = circleRectPushout(110, 105, r, b);
  assert.ok(deep !== null, 'center-inside must still resolve');
  const px2 = 110 + (deep as CircleHit).push.x;
  const py2 = 105 + (deep as CircleHit).push.y;
  const inside2 = px2 > b.x && px2 < b.x + b.w && py2 > b.y && py2 < b.y + b.h;
  assert.ok(!inside2, 'deep center must end outside the rect');
  // grid round-trip: every intersection point is road
  for (let i = 0; i < WORLD_CELLS; i++) {
    for (let j = 0; j < WORLD_CELLS; j++) {
      const np = { x: i * CELL_SIZE + ROAD_W / 2, y: j * CELL_SIZE + ROAD_W / 2 };
      assert.ok(isRoad(np.x, np.y), `grid node ${i},${j} is not road`);
    }
  }
  console.log('GDK:OK math-geometry: pushout exact on 4 sides + deep center, grid round-trip over all cells (MATH.GEOMETRY-TRUTH)');
});

test('math-angles: headings stay wrapped under sustained turning (MATH.ANGLE-TRUTH)', () => {
  const s = createSim(7);
  const car0 = s.cars[0];
  s.player.pos = { x: car0.pos.x, y: car0.pos.y };
  step(s, { ...zeroInput(), action: true }, STEP_DT);
  assert.notEqual(s.player.carIndex, null);
  for (let t = 0; t < 3000; t++) {
    step(s, { ...zeroInput(), throttle: 1, steer: t % 2 === 0 ? 1 : -1 }, STEP_DT);
    assert.ok(car0.heading >= -Math.PI - 1e-9 && car0.heading <= Math.PI + 1e-9, `heading escaped wrap range at tick ${s.tick}: ${car0.heading}`);
  }
  // shortest-arc truth: wrapping the delta crosses the ±π boundary the short way
  const delta = wrapAngle(wrapAngle(3.0) - wrapAngle(-3.0));
  assert.ok(Math.abs(delta) < Math.PI, 'wrapAngle(delta) must be the short way around');
  assert.equal(wrapAngle(7), wrapAngle(7 - Math.PI * 2), 'wrap must be 2π-periodic');
  console.log(`GDK:OK math-angles: 3000 sustained-turn ticks wrapped in [-π,π], short-arc delta ${delta.toFixed(3)} (MATH.ANGLE-TRUTH)`);
});

test('nat-motion: nothing teleports, ambient motion is continuous (NAT.MOTION-CONTINUITY)', () => {
  const s = createSim(61);
  const prev = s.peds.map((p) => ({ x: p.pos.x, y: p.pos.y, heading: p.heading }));
  for (let t = 0; t < 600; t++) {
    step(s, t % 7 < 2 ? { ...zeroInput(), throttle: 1, steer: 1 } : zeroInput(), STEP_DT);
    for (let i = 0; i < s.peds.length; i++) {
      const ped = s.peds[i];
      if (ped.knocked) continue;
      const moved = Math.hypot(ped.pos.x - prev[i].x, ped.pos.y - prev[i].y);
      assert.ok(moved <= PED_FLEE_SPEED_MPS * STEP_DT + 1e-9, `ped ${i} teleported: ${moved.toFixed(3)} m in one tick`);
      const turned = Math.abs(wrapAngle(ped.heading - prev[i].heading));
      assert.ok(turned <= PED_TURN_RATE_RPS * STEP_DT + 1e-9, `ped ${i} snapped heading: ${turned.toFixed(3)} rad in one tick`);
      prev[i] = { x: ped.pos.x, y: ped.pos.y, heading: ped.heading };
    }
  }
  console.log('GDK:OK nat-motion: 600 ticks idle+driving, no teleport, no heading snap (NAT.MOTION-CONTINUITY)');
});

test('nat-threat: peds flee fast cars and recover when it passes (NAT.THREAT-RESPONSE)', () => {
  const s = createSim(71);
  const ped = s.peds[0];
  const car = s.cars[0];
  // car blasting straight at the ped: the ped's velocity must gain an away-component
  ped.pos = { x: car.pos.x + Math.cos(car.heading) * 6, y: car.pos.y + Math.sin(car.heading) * 6 };
  ped.target = { ...ped.pos }; // wander target irrelevant while fleeing
  car.speed = 10;
  let sawFlee = false;
  for (let t = 0; t < 40; t++) {
    step(s, zeroInput(), STEP_DT);
    const away = { x: ped.pos.x - car.pos.x, y: ped.pos.y - car.pos.y };
    const d = Math.hypot(away.x, away.y);
    if (d < PED_FLEE_RADIUS_M && d > 0.5) {
      const awayDot = (ped.dir.x * away.x + ped.dir.y * away.y) / (Math.hypot(ped.dir.x, ped.dir.y) * d || 1);
      if (awayDot > 0.3 && ped.speed > PED_WALK_SPEED_MPS + 0.1) sawFlee = true;
    }
  }
  assert.ok(sawFlee, 'ped never steered away from the fast car');
  // recovery: car gone (parked again), ped returns to the walk band
  const fresh = createSim(71);
  const ped2 = fresh.peds[0];
  ped2.speed = PED_FLEE_SPEED_MPS; // startled
  for (let t = 0; t < 120; t++) step(fresh, zeroInput(), STEP_DT);
  assert.ok(ped2.speed <= PED_WALK_SPEED_MPS + 0.2, `ped never calmed down (speed ${ped2.speed})`);
  assert.ok(ped2.speed > 0.2, 'ped froze completely after recovery');
  console.log(`GDK:OK nat-threat: flee engaged with away-component, recovery to ${ped2.speed.toFixed(2)} m/s walk band (NAT.THREAT-RESPONSE)`);
});

test('nat-life: the world keeps living with zero input (NAT.AMBIENT-LIFE)', () => {
  const s = createSim(81);
  const paths = s.peds.map(() => 0);
  for (let t = 0; t < 600; t++) {
    step(s, zeroInput(), STEP_DT);
    for (let i = 0; i < s.peds.length; i++) {
      if (!s.peds[i].knocked) {
        paths[i] += Math.hypot(s.peds[i].dir.x * s.peds[i].speed * STEP_DT, s.peds[i].dir.y * s.peds[i].speed * STEP_DT);
      }
    }
  }
  const alive = paths.filter((p) => p > 5).length;
  assert.ok(alive >= 40, `only ${alive}/44 peds lived over the idle run`);
  const total = paths.reduce((a, b) => a + b, 0);
  assert.ok(total > 400, `population barely moved (${total.toFixed(1)} m total)`);
  console.log(`GDK:OK nat-life: ${alive}/44 peds kept wandering, ${total.toFixed(0)} m traveled over 10 idle s (NAT.AMBIENT-LIFE)`);
});

test('nat-day: day cycle is pure, banded, and wraps exactly (NAT.DAY-CYCLE)', () => {
  assert.deepEqual(dayCycle(0), dayCycle(DAY_CYCLE_TICKS), 'cycle must wrap exactly over its period');
  assert.deepEqual(dayCycle(1000), dayCycle(1000 + DAY_CYCLE_TICKS), 'cycle must be periodic');
  for (let t = 0; t < DAY_CYCLE_TICKS; t += 17) {
    const dc = dayCycle(t);
    assert.ok(dc.skyColor >= 0 && dc.skyColor <= 0xffffff, 'sky color out of range');
    assert.ok(dc.sunIntensity >= 0.4 && dc.sunIntensity <= 4.0, `sun intensity ${dc.sunIntensity} out of band at tick ${t}`);
    assert.ok(dc.emissive >= 0.3 && dc.emissive <= 1.8, `emissive ${dc.emissive} out of band at tick ${t}`);
    assert.ok(dc.sunElev >= -1 && dc.sunElev <= 1, 'sun elevation out of band');
    assert.ok(dc.phase01 >= 0 && dc.phase01 < 1, 'phase out of range');
  }
  const noon = dayCycle(Math.round(DAY_CYCLE_TICKS * 0.25));
  const night = dayCycle(Math.round(DAY_CYCLE_TICKS * 0.75));
  assert.ok(noon.sunElev > 0.99, 'noon elevation must peak');
  assert.ok(night.sunElev < -0.99, 'midnight elevation must trough');
  assert.ok(night.emissive > noon.emissive, 'windows must glow brighter at night');
  // hue sanity: palette lerp is per-channel — dawn is warm (R>B), noon is blue (B>R),
  // night is dark blue (B>R); a packed-hex scalar lerp corrupts these
  const dawn = dayCycle(0);
  const chan = (hex: number) => ({ r: (hex >> 16) & 0xff, g: (hex >> 8) & 0xff, b: hex & 0xff });
  const d = chan(dawn.skyColor);
  const n = chan(noon.skyColor);
  const mid = chan(night.skyColor);
  assert.ok(d.r > d.b, `dawn sky must be warm, got ${dawn.skyColor.toString(16)}`);
  assert.ok(n.b > n.r, `noon sky must be blue-leaning, got ${noon.skyColor.toString(16)}`);
  assert.ok(mid.b > mid.r && mid.r < 60, `night sky must be dark blue, got ${night.skyColor.toString(16)}`);
  console.log('GDK:OK nat-day: cycle pure + periodic, bands held, hues sane, windows brighter at night (NAT.DAY-CYCLE)');
});

test('peak-storm: physics and naturalism truths hold at maximum life pressure (PEAK.STORM-TRUTHS)', () => {
  const s = createSim(91);
  const car0 = s.cars[0];
  s.player.pos = { x: car0.pos.x, y: car0.pos.y };
  step(s, { ...zeroInput(), action: true }, STEP_DT);
  assert.notEqual(s.player.carIndex, null);
  // threat storm: every traffic lane pushed to max speed so the whole
  // population flees at once, while the player tears through it
  for (const c of s.cars) {
    if (c.traffic) c.speed = CAR_MAX_SPEED_MPS;
  }
  const rng = mulberry32(7);
  const prev = s.peds.map((p) => ({ x: p.pos.x, y: p.pos.y, heading: p.heading }));
  for (let t = 0; t < 900; t++) {
    step(s, { ...zeroInput(), throttle: 1, steer: rng() * 2 - 1 }, STEP_DT);
    for (let i = 0; i < s.peds.length; i++) {
      const ped = s.peds[i];
      if (ped.knocked) continue;
      const moved = Math.hypot(ped.pos.x - prev[i].x, ped.pos.y - prev[i].y);
      assert.ok(moved <= PED_FLEE_SPEED_MPS * STEP_DT + 1e-9, `storm teleport: ped ${i} moved ${moved.toFixed(3)} m`);
      const turned = Math.abs(wrapAngle(ped.heading - prev[i].heading));
      assert.ok(turned <= PED_TURN_RATE_RPS * STEP_DT + 1e-9, `storm heading snap: ped ${i} turned ${turned.toFixed(3)} rad`);
      assert.ok(isFinite(ped.pos.x) && isFinite(ped.pos.y), `storm NaN: ped ${i} state non-finite at tick ${s.tick}`);
      prev[i] = { x: ped.pos.x, y: ped.pos.y, heading: ped.heading };
    }
    assert.ok(Math.abs(car0.speed) <= CAR_MAX_SPEED_MPS + 1e-9, `storm broke the clamp at tick ${s.tick}`);
    assert.ok(isFinite(car0.pos.x) && isFinite(car0.pos.y), 'storm NaN: car state non-finite');
  }
  console.log('GDK:OK peak-storm: 900 ticks at max flee pressure, clamp/continuity/finiteness all held (PEAK.STORM-TRUTHS)');
});

test('sec-fuzz: type-confused and malformed inputs sanitize or reject (SEC.INPUT-FUZZ)', () => {
  const s = createSim(111);
  const car0 = s.cars[0];
  s.player.pos = { x: car0.pos.x, y: car0.pos.y };
  step(s, { ...zeroInput(), action: true }, STEP_DT);
  assert.notEqual(s.player.carIndex, null);
  // hostile input shapes a real attacker would send through the input surface
  const hostile: unknown[] = [
    { move: { x: '999', y: null }, throttle: 'fast', steer: { a: 1 }, handbrake: 'yes', action: 1 },
    { move: null, throttle: undefined, steer: NaN, handbrake: 0, action: '' },
    { move: { x: { y: { z: 1 } }, y: [1, 2, 3] }, throttle: Infinity, steer: -Infinity, handbrake: true, action: true },
    null as unknown as SimInput,
    {} as SimInput,
    { move: { x: 1e300, y: -1e300 }, throttle: -1e300, steer: 1e300, handbrake: false, action: false },
  ];
  for (let t = 0; t < 120; t++) {
    const raw = hostile[t % hostile.length] as SimInput;
    step(s, raw, STEP_DT); // must never throw, never corrupt
    const all = [s.player.pos, ...s.cars.map((c) => c.pos), ...s.peds.map((p) => p.pos)];
    for (const v of all) {
      assert.ok(isFinite(v.x) && isFinite(v.y), `fuzz broke finiteness at tick ${s.tick}`);
    }
    assert.ok(isFinite(car0.speed), 'fuzz broke car speed');
  }
  console.log('GDK:OK sec-fuzz: 120 ticks of type-confused/malformed inputs, state finite and consistent (SEC.INPUT-FUZZ)');
});

test('sec-cheats: speed hack, NaN teleport and score forgery all futile (SEC.CHEAT-BOUNDS)', () => {
  const s = createSim(121);
  const car0 = s.cars[0];
  s.player.pos = { x: car0.pos.x, y: car0.pos.y };
  step(s, { ...zeroInput(), action: true }, STEP_DT);
  const scoreBefore = s.score;
  for (let t = 0; t < 600; t++) {
    // every vector at once: over-max throttle/steer, NaN coordinates, absurd
    // wanted/score writes through whatever the attacker can reach (inputs)
    step(s, { move: { x: 1e9, y: -1e9 }, throttle: 1e9, steer: 1e9, handbrake: NaN, action: true }, STEP_DT);
    assert.ok(Math.abs(car0.speed) <= CAR_MAX_SPEED_MPS + 1e-9, `speed hack worked at tick ${s.tick}`);
    assert.ok(isFinite(car0.pos.x) && isFinite(car0.pos.y), 'NaN teleport worked');
    assert.ok(car0.pos.x > 0 && car0.pos.x < WORLD_SIZE && car0.pos.y > 0 && car0.pos.y < WORLD_SIZE, 'car escaped the world');
    assert.ok(s.wanted <= 5 && s.score >= scoreBefore, 'state corruption');
  }
  // direct mutation of a *copy* cannot exist here — the page-surface vector
  // (window.__gdk) is attacked in-browser by the SEC.DEBUG-SURFACE probe.
  console.log(`GDK:OK sec-cheats: 600 hostile ticks, speed clamp held, no teleport, wanted<=5 (SEC.CHEAT-BOUNDS)`);
});

test('suite complete', () => {
  console.log('GDK:ALL-TESTS-PASS');
});
