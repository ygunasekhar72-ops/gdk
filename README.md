# GDK — Game Development Kit for AI agents (v1.0.0)

GDK lets AI coding agents **build or clone games at absolute quality** by giving
them three things:

1. **A team plan** — the specialist agents to spawn (physics, logic, netcode,
   graphics, security, QA) with missions, ordered phases, and exit gates.
2. **Absolute standards** — per-pillar playbooks (`skills/`) that turn "make it
   good" into 53 enforceable rules across 10 pillars (`NET.SRV-AUTH`,
   `PHY.DETERMINISM`, `SEC.CHEAT-BOUNDS`, `AGENT.GATE-IMMUTABLE`, …).
3. **Quality gates** — a machine-checkable build verifier (`gdk gates`) that
   *rejects* a game until every blocker/major rule passes: static scans, policy
   checks, headless engine tests, live multiplayer session proofs, and a
   pixel-level render proof. The kit gates **itself** too (AGENT.* rules).

"Absolute" is not a vibe here — it is a gate report.

## Case study: before / after

The same game ("Mini GTA", top-down open-world driving for the browser) built
twice by AI agents — once **without** GDK (ungoverned: one 1,041-line script,
variable timestep, zero verification) and once **through the GDK pipeline**
(spec → planner → phased build → **acceptance PASS**: every pillar green with
evidence — headless render proof, live session proofs, agent playtest — and
every skip stated with its reason):

**Live preview (both playable): https://ygunasekhar72-ops.github.io/gdk-preview/**
· case-study repo: [gdk-preview](https://github.com/ygunasekhar72-ops/gdk-preview)

## The pillars

| Pillar | Core law | Example rules |
|---|---|---|
| Multiplayer | The server is the only authority; clients are microphones and screens — proven by a live session gate | `NET.SRV-AUTH`, `NET.SESSION-PROOF`, `NET.POSITION-AUTH` |
| Physics/Maths | Same inputs + same seed ⇒ same world; every physical truth proven headlessly | `PHY.DETERMINISM`, `PHY.REST-CONSERVATION`, `MATH.GEOMETRY-TRUTH`, `MATH.ANGLE-TRUTH` |
| Naturalism | The world is alive and behaves naturally — nothing teleports, snaps, or clips | `NAT.MOTION-CONTINUITY`, `NAT.THREAT-RESPONSE`, `NAT.AMBIENT-LIFE`, `NAT.DAY-CYCLE` |
| Logic | Game flow is an explicit FSM; sim and render are separate layers | `LOG.FSM`, `LOG.SIM-RENDER-SEPARATION`, `LOG.EVENTS-DETERMINISTIC` |
| Security | Every client is hostile: fuzzed inputs, the cheat catalog proven futile, debug surfaces attacked | `SEC.NEVER-TRUST-CLIENT`, `SEC.CHEAT-BOUNDS`, `SEC.DEBUG-SURFACE` |
| Graphics | Hit the FPS target with the best-looking frame that fits — and prove the frame exists | `GFX.RENDER-SMOKE`, `GFX.RENDERER-QUALITY`, `GFX.ASSET-BUDGET` |
| PEAK | Cross-pillar holds: every day phase renders; truths hold at storm load; the wire survives attack | `PEAK.PHASE-SWEEP`, `PEAK.HOSTILE-SESSION`, `PEAK.FLOOD-RESILIENCE` |
| Conduct | The kit gates itself — gates are locked, markers live in harnesses, evidence cites real rules | `AGENT.GATE-IMMUTABLE`, `AGENT.MARKER-HYGIENE` |
| QA | No green report, no build | `QA.TESTS-PASS`, `QA.PLAYTEST-SCRIPT`, `QA.SPEC-COMPLETE` |

Full catalog: `gdk standards all` (53 rules).

## The doors

```
                     ┌───────────────────────────────────────────────────────┐
   MCP client        │  packages/mcp   gdk_plan_game · gdk_run_gates          │
   (Cursor, ZCode…) ─▶  gdk_get_standards · gdk_rendercheck · gdk_playtest   │
                     │  gdk_scaffold_project · gdk_e2e · gdk_doctor · …       │
   terminal/agent    │  packages/cli   gdk new · plan · launch · repair       │
                     │  gates · rendercheck · playtest · e2e                  │
                     │  selfcheck · doctor · standards                        │
   terminal/agent    │  skills/ + agents/  specialist playbooks               │
                     └───────────────────────────────────────────────────────┘
                                   │
                          packages/core (53 rules, planner, gate runner,
                          render proof, playtest bot, e2e driver, selfcheck)
                                   │
                     adapters → templates/godot/arena-mp + templates/web
```

## Quickstart

```bash
npm install && npm run build

# 1. Scaffold a server-authoritative multiplayer game
node packages/cli/dist/index.js new coin-arena --dir ./coin-arena

# 2. Get the agent team plan (who to spawn, in what order, owning which gates)
node packages/cli/dist/index.js plan --spec ./coin-arena/gdk.game.json

# 3. Verify it
node packages/cli/dist/index.js gates ./coin-arena
```

## Fresh-clone setup (for humans and coding agents)

The repo is self-contained: `npm install && npm run build` gives you the CLI,
the MCP server, the planner, and **all static gates** — no engine required.

**Runtime gates** (determinism, sanity sim, playtest, session proofs) additionally
need a Godot 4.x binary with a console/headless entry point:

1. Download the official build for your platform from
   [godotengine.org/download](https://godotengine.org/download) and unzip it
   anywhere (verify the SHA512 against the release's `SHA512-SUMS.txt`).
2. Point GDK at it — either set an env var or put it on `PATH`:
   ```bash
   export GODOT_BIN=/path/to/Godot_v4.x-stable_linux.x86_64        # linux
   export GODOT_BIN="C:/path/to/Godot_v4.x-stable_win64_console.exe"  # windows
   ```
3. **Web games' runtime gates** (render proof, agent playtest) additionally need
   playwright: `npm i -D playwright && npx playwright install chromium`. Without
   it those gates skip honestly.
4. Verify: `gdk gates <project>` (or `npx gdk gates` from the repo root) should
   now show the runtime rules as `PASS` instead of `SKIP`. Skipped runtime gates
   are reported honestly — never upgraded to passes.

**Register the MCP server with any MCP host** (ZCode, Cursor, opencode, …):

```json
{
  "mcpServers": {
    "gdk": {
      "command": "node",
      "args": ["<absolute-path-to-repo>/packages/mcp/dist/index.js"]
    }
  }
}
```

**Agent playbooks:** point your specialists at `skills/gdk-*/SKILL.md`
(`gdk-lead` is the orchestrator's entry point) and install `agents/*.md` into
your agent host if it supports custom agent definitions.

## Repository map

```
packages/core    53 rules + gate runner + planner + render proof + playtest bot
                 + e2e driver + selfcheck + engine adapters (godot, web)
packages/cli     `gdk`: new · plan · launch · repair · gates · rendercheck
                 playtest · e2e · selfcheck · doctor · standards
packages/mcp     MCP server: the same powers for any MCP host
skills/          the 7 specialist playbooks (gdk-lead, -physics, -logic, -netcode, -graphics, -security, -qa)
agents/          agent definitions to install into your agent host
templates/       godot/arena-mp (server-authoritative multiplayer) + web/topdown-openworld (3D)
specs/           the end-to-end pipeline's committed game spec
docs/            architecture deep-dive
```

## How an agent builds a game through GDK

1. Declare `gdk.game.json` (or let `gdk-lead` write it from prose) — or skip
   ahead: `gdk e2e <spec>` runs the entire pipeline and writes the honest report.
2. `gdk plan` → phases + roster (scaffold → simulation → netcode → graphics →
   hardening → acceptance); `gdk launch` prints the per-phase mission blocks.
3. Spawn the roster (each specialist loads its `gdk-*` skill).
4. After every phase, `gdk gates <dir>` — failures route to the rule's owner
   via `gdk repair`.
5. Before acceptance: `gdk playtest <dir>` — the agent plays the build and
   reports per-pillar gaps.
6. Acceptance requires: all blockers/majors green (skips explained) + the
   headless playtest completing the full game loop + the render proof passing.

## Roadmap

- Deeper engine coverage: Colyseus/ws transport for web multiplayer session
  proofs, Unity adapter; the core is engine-agnostic.
- Agent playtesting for godot (movie-frame bots) and more genres beyond driving.
- Hardware-FPS QA passes (software-GL numbers stay advisory evidence).
- Gate packs as plugins (third-party rule catalogs).

MIT licensed.
