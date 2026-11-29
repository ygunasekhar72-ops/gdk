# Changelog

All notable changes to GDK are documented here. Format: Keep a Changelog;
versioning: SemVer.

## [1.0.0] — 2026-11-29 — Grand Launch

The first production release: every roadmap phase (01–14) delivered in order,
each one gated, audited, and CI-verified. 53 rules across 10 pillars; the kit
gates itself.

### The pillars (rules that make quality machine-checkable)

- **Multiplayer** (8) — server-authoritative state, fixed tick, validated
  inputs, snapshot interpolation, prediction/reconciliation, position
  authority, and a LIVE session proof: dedicated server + bot client as
  separate processes over ENet.
- **Physics** (8) — fixed timestep, determinism, headless sanity, NaN
  resilience, rest conservation, friction truth, collision response truth,
  documented units.
- **Mathematics** (4) — seeded RNG only, bounded draws, geometry truth, angle
  truth.
- **Naturalism** (4) — motion continuity (nothing teleports), threat response
  and recovery, ambient life with zero input, deterministic day cycle.
- **PEAK** (4) — cross-pillar holds: render proof across the whole day cycle,
  physics/naturalism truths under storm load, and the hostile-session peak
  (cheat catalog fired over the real wire while an innocent client plays;
  flooder kicked, forgery ignored).
- **Logic** (4) — explicit FSM, sim/render separation, tick-stamped events,
  save-safe serialization.
- **Security** (8) — never trust the client, secrets scan, rate limiting,
  sanitization, transport, receive-path fuzzing, the full cheat catalog proven
  futile, and debug surfaces that hand out frozen copies only.
- **Graphics** (6) — FPS budget, declared quality, renderer pipeline, the
  headless render proof (pixel truth: degenerate frames, frozen center crops,
  budget overruns, dual resolution), asset budgets, draw-call discipline.
- **QA** (4) — tests present, tests pass, spec complete, scripted playtest.
- **Conduct** (3) — the kit gates ITSELF: gate definitions locked behind a
  committed manifest, pass markers only in harnesses, evidence citing real
  rules.

### The doors

- **CLI** (`gdk`): new · plan · launch · repair · gates (--compact) ·
  rendercheck · playtest · e2e · selfcheck · doctor · standards (--json).
- **MCP server** (`gdk-mcp`): plan, gates, standards, rendercheck, scaffold —
  for MCP clients (Cursor, ZCode…).
- **Skills + agents** (10 playbooks): lead, physics, logic, netcode, graphics,
  security, qa — loadable playbooks with the agent constitution baked in.

### Infrastructure

- Linux CI self-gate: every push runs the conduct selfcheck, the toolkit
  self-gate, a fresh `gdk new` scaffold with the full proof suite, live
  multiplayer session proofs, the movie render proof under xvfb, and the web
  demo gates — on GitHub's ubuntu runners.
- `gdk doctor` — environment diagnostic for fresh machines.
- Templates: godot (server-authoritative multiplayer arena) and web
  (top-down open-world 3D), each shipping its proof suite and CI workflow.

### Known limitations (stated, not hidden)

- Software-GL FPS is evidence, not hardware truth.
- The reference playtest bot is genre-specific (top-down driving).
- Agent playtesting is web-only; godot builds get runtime gates, session
  proofs, and movie render proofs but no pixel-level playtest yet.
- DTLS/WSS transport stays advisory until a spec declares production.
