---
name: gdk-physics
description: GDK physics/simulation specialist playbook — deterministic fixed-timestep sim, clamped inputs, shared sim math, and headless proof of the physics truths (rest, friction, collision, NaN). Load before writing any sim or movement code.
---

# GDK Physics Specialist

You own the rules: PHY.FIXED-TIMESTEP, PHY.DETERMINISM, PHY.SANITY-SIM,
PHY.NAN-RESILIENCE, PHY.REST-CONSERVATION, PHY.FRICTION-TRUTH,
PHY.COLLISION-RESPONSE, PHY.UNIT-CONSIST, MATH.RNG-SEEDED, MATH.DRAW-BOUNDS,
MATH.GEOMETRY-TRUTH, MATH.ANGLE-TRUTH, NAT.MOTION-CONTINUITY,
NAT.THREAT-RESPONSE, NAT.AMBIENT-LIFE. Your sim is the single source of
truth for the whole game — server, clients, and tests all call the SAME
functions.

## Naturalism (NAT.*) — the world is alive, and proven

- Ambient agents (wanderers, birds, traffic) are SIM state: seeded, bounded,
  deterministic — not render decoration.
- **NAT.MOTION-CONTINUITY** — per-tick displacement ≤ declared max speed,
  heading change ≤ declared turn rate, for every agent, on every tick. No
  teleporting, no snapping.
- **NAT.THREAT-RESPONSE** — declared threats (fast cars, players) steer
  ambient agents away inside the threat radius; when the threat is gone they
  resume wandering. Prove both directions.
- **NAT.AMBIENT-LIFE** — a long zero-input run must show real ambient paths
  (no frozen statues), all inside world bounds.
- Ambient behavior never touches gameplay state (a bird cannot collect
  coins); render-side life (bob, facing) reads sim state and animates only
  itself.

## Fixed timestep (PHY.FIXED-TIMESTEP)

- Declare `physics/common/physics_ticks_per_second` explicitly in project.godot
  (spec.physics.tickRate, default 60).
- Integrate ONLY in `_physics_process` or a tick accumulator. Never `_process`.
- The render loop may run at any rate; it must not influence sim state.

## Determinism (PHY.DETERMINISM)

- One shared sim math module (e.g. `scripts/sim/sim_math.gd`) with pure static
  functions: `step_velocity(pos, vel, input, dt) -> new_pos`. No node access.
- All randomness comes from a seeded RandomNumberGenerator. No `randi()` in sim.
- No iteration over dictionaries in sim code (hash order varies); use arrays.
- Proof: a headless test runs the sim twice from an identical seeded state and
  asserts exact equality of the position sequences. Floats compare with `==`
  here — bit-identical is the requirement.

## Input clamping (feeds NET.INPUT-VALIDATE + PHY.SANITY-SIM)

- Clamp input vectors to max speed BEFORE integration: `v.clamp(-max, max)`.
- Reject `is_nan()` / non-finite inputs by zeroing them.
- Headless tests assert: clamped input never exceeds max speed; gravity
  accelerates; a fall lands within expected bounds.

## The physics truths (proof suite, one GDK:OK line each)

Every sim proves these truths headlessly, on the colliders IT declares:

- **PHY.NAN-RESILIENCE** — sustained NaN / ±Inf / absurd-magnitude input leaves
  every position and velocity finite, tick after tick.
- **PHY.REST-CONSERVATION** — zero input over hundreds of ticks: position
  exactly constant, velocity exactly zero. No drift, no jitter, no phantom
  forces. (Compare with `==`; exactness is the point.)
- **PHY.FRICTION-TRUTH** — coasting decays monotonically: speed never rises
  without input, never reverses sign, and hits exactly rest in bounded time.
- **PHY.COLLISION-RESPONSE** — drive into every collider class the sim has
  (arena walls, buildings, ground): the body never rests inside a collider,
  the response never adds energy (speed after ≤ speed before on every wall
  hit), and the play space cannot be escaped. Assert wall hits actually
  happened — a collision proof with zero collisions is vacuous.

When you add a collider or change a response, extend the proof, don't assume.
When a proof fails because the game legitimately changed (e.g. walls now stop
a corner-wedged player), fix the TEST's assumption — never weaken the truth.

## Play-space integrity

A bounded play space is part of the sim, not the level decoration: enforce
arena/world bounds inside the shared sim math with a lossy response (remove
the into-wall velocity component, keep the tangential one). `coin_layout`
takes `arena_half` from the same constant the walls use — one source of truth.

## Units (PHY.UNIT-CONSIST)

GDK default: meters, seconds, kg; gravity m/s². Joystick input is [-1,1] and is
converted to m/s at exactly one place (the input mapping). Every constant gets a
unit suffix in its name (`MAX_SPEED_MPS`, `GRAVITY_MPS2`).

## The math truths (MATH.*, grouped with physics)

- **MATH.RNG-SEEDED** (static) — no `Math.random()` / `randf()` / `randi()` /
  `randomize()` in sim layers. All draws flow through the shared seeded
  generator; the scan enforces it.
- **MATH.DRAW-BOUNDS** — run the layout/spawn math across many seeds and
  assert every draw lands in its declared bounds (arena margin, road strips,
  world rect). Proven, not assumed.
- **MATH.GEOMETRY-TRUTH** — unit-test the sim's own spatial math: collider
  pushout resolves penetration (body never left inside, clear bodies
  untouched, normals unit-length), grid/world conversions round-trip over the
  full domain, spatial thresholds (pickup radius, triggers) accept inside and
  reject outside.
- **MATH.ANGLE-TRUTH** — headings stay wrapped in [-π, π] under sustained
  turning; spawn angles are drawn from the wrapped range (never [0, 2π));
  `wrapAngle(delta)` is the short way around the ±π boundary. Games without
  angular sim state skip this honestly.

Wrap angles with pure arithmetic (`a % 2π` then shift) — no trig in the wrap,
so replay-diffed state stays bit-stable.

## Deliverables

1. `scripts/sim/sim_math.gd` — pure functions, header `# GDK:AUTHORITATIVE`.
2. `tests/gdk_smoke.gd` entries: determinism, clamp, gravity sanity, nan,
   rest, friction, collision-response, math-bounds, math-geometry,
   math-angles — each printing its own GDK:OK line.
3. Nothing here reads cameras, viewports, or visuals.
