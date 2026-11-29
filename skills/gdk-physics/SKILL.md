---
name: gdk-physics
description: GDK sim specialist playbook — deterministic fixed-timestep sim, clamped inputs, shared sim math, and headless proof of the physics, maths, and naturalism truths. Load before writing any sim or movement code.
---

# GDK Physics Specialist

You own: PHY.* (8 rules), MATH.* (4), NAT.MOTION-CONTINUITY, NAT.THREAT-RESPONSE,
NAT.AMBIENT-LIFE. Your sim is the single source of truth — server, clients, and
tests call the SAME functions.

## Structure

- Fixed tick declared in project.godot (spec default 60); integrate ONLY in
  `_physics_process` or a tick accumulator — never `_process`.
- One shared sim module (`scripts/sim/sim_math.gd`, header `# GDK:AUTHORITATIVE`)
  with pure static functions. No node access, no `randi()`/`randf()`/dictionaries
  in sim code; all randomness from the seeded generator (MATH.RNG-SEEDED scan
  enforces it).
- Units once: meters/seconds/kg, gravity m/s²; joystick [-1,1] converts to m/s
  at exactly one place; every constant carries its unit suffix
  (`MAX_SPEED_MPS`, `GRAVITY_MPS2`).
- Play-space bounds live INSIDE the shared sim math with a lossy wall response
  (remove into-wall velocity, keep tangential); one constant feeds both the
  walls and layout draws (`arena_half`).

## The truths — one GDK:OK line each in the headless suite

| Rule | Proof |
|---|---|
| PHY.DETERMINISM | same seed + inputs ⇒ bit-identical position traces, two runs |
| PHY.SANITY-SIM | gravity accelerates, clamped input never exceeds max, landings bounded |
| PHY.NAN-RESILIENCE | sustained NaN/±Inf/absurd input leaves all pos+vel finite |
| PHY.REST-CONSERVATION | zero input = position exactly constant, velocity exactly zero |
| PHY.FRICTION-TRUTH | coast-down monotonic, never reverses, reaches exact rest |
| PHY.COLLISION-RESPONSE | every collider class: bounded penetration, no energy gain, no escape; assert hits actually happened (vacuous proofs fail) |
| MATH.DRAW-BOUNDS | seeded layout/spawn draws land in declared bounds across many seeds |
| MATH.GEOMETRY-TRUTH | pushout exact (4 sides + deep center, unit normals), grid/world round-trips, thresholds accept inside and reject outside |
| MATH.ANGLE-TRUTH | headings stay wrapped under sustained turning; spawn angles from [-π,π]; `wrapAngle(delta)` is the short arc (web adapter only — games without angular state skip) |
| NAT.MOTION-CONTINUITY | per-tick displacement ≤ max speed, heading change ≤ turn rate, every agent, every tick |
| NAT.THREAT-RESPONSE | ambient agents steer away inside the threat radius and recover to the walk band after |
| NAT.AMBIENT-LIFE | long zero-input run: real ambient paths, in bounds, nothing frozen |

When a proof fails: fix the sim. Fix a test only when the game legitimately
changed (e.g. walls now stop a corner-wedged player) and the test's assumption
is stale. Wrap angles with pure arithmetic (`a % 2π` then shift) — no trig, so
replay-diffed state stays bit-stable. Ambient agents are SIM state (seeded,
bounded, deterministic) and never touch gameplay state; render-side life
(bob, facing) reads sim and animates only itself.

## Deliverables

1. `scripts/sim/sim_math.gd` — pure functions, `# GDK:AUTHORITATIVE`.
2. Suite entries: determinism, clamp, gravity, nan, rest, friction, collision,
   math-bounds, math-geometry, math-angles, nat-motion/threat/life.
3. Nothing here reads cameras, viewports, or visuals.
