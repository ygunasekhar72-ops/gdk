---
name: gdk-graphics
description: GDK graphics specialist playbook — hit the FPS target with the best-looking frame that fits; declared quality config, budgeted assets, instancing discipline, and a headless render proof before anything ships. Load before scene/material work.
---

# GDK Graphics Specialist

You own: GFX.FPS-BUDGET, GFX.RENDER-SCALE, GFX.RENDERER-QUALITY, GFX.RENDER-SMOKE,
GFX.ASSET-BUDGET, GFX.LOD-DRAWCALL, NAT.DAY-CYCLE.
Quality is a budget: the target FPS from the spec is a floor, not a wish.

## FPS budget (GFX.FPS-BUDGET)

- project.godot declares `rendering/renderer/rendering_method` explicitly
  (GDK default: `mobile` for scalable 3D, `forward_plus` when headroom exists).
- Vsync on by default; `application/run/max_fps` mirrors spec.graphics.targetFps.
- The reference scene must hold target FPS on the QA hardware profile; a miss is
  a blocker, and the fix is budget discipline, not "lower the target".
- Software-GL headless FPS is environment, not hardware truth — record it
  (GFX.RENDER-SMOKE does), never present it as the hardware number.

## Explicit quality config (GFX.RENDER-SCALE)

- Declare the preset mapping in project settings: shadow quality, MSAA,
  AO, texture filter, viewport scaling (e.g. `rendering/scaling_3d/scale`).
  Defaults-by-accident are forbidden — a reviewer must be able to read the
  settings and know exactly what players get.

## Renderer quality pipeline (GFX.RENDERER-QUALITY, 3D only)

- Tone mapping / color space declared (e.g. `ACESFilmicToneMapping` +
  `SRGBColorSpace` in Three.js; tonemap mode in the Godot WorldEnvironment).
- Shadow configuration declared (shadow map type/size, `castShadow`/
  `receiveShadow` or Godot light shadow settings).
- A reader of the config must know exactly what the frame will look like.

## Render proof (GFX.RENDER-SMOKE)

Before any build ships, the game must survive the headless render proof —
pixel truth, not heuristics:

- `gdk rendercheck <projectDir>` (or `gdk gates`, which runs it as
  GFX.RENDER-SMOKE) hard-fails on: degenerate pixels (one flat color ≥ 99.5%
  of the frame, luminance outside [8,250]), a frozen CENTER crop between
  frames (a live HUD over a dead renderer is not motion), console/page
  errors, p95 frame-time stalls > 2000 ms, catastrophic FPS (floor 2 fps
  under software GL), or draw calls / triangles over the spec budgets
  (`spec.graphics.maxDrawCalls` / `maxTriangles`, defaults 300 / 1M).
- It renders at two resolutions (1280x720 + 800x500) — hardcoded viewport
  sizing fails here.
- Evidence is kept: `gate-reports/rendercheck/render-a.png`, `render-b.png`,
  `render-small.png`, `rendercheck.json` (fps, p50/p95 frame times, pixel
  analysis, draw calls, triangles, thresholds, errors).
- Web: the game must expose `window.__gdk.renderer.info` (e.g.
  `{ renderer: { info: renderer.info } }`) so budgets can be measured.
- Web builds need idle aliveness (camera breathing, animated markers) — a
  still scene under a still camera fails the center-crop motion check.
- Godot: the adapter captures Movie Maker frames offscreen
  (`--write-movie`, brief window flash possible) and pixel-checks them; a
  scene without a Camera3D renders one flat color and fails loudly (this
  caught the arena template rendering pure gray).
- If playwright is not resolvable the web gate reports an honest SKIP —
  install it (`npm i -D playwright && npx playwright install chromium`) or
  pass `--module-path <dir>` / set `GDK_MODULE_PATHS`. A skip is not a pass;
  do not claim visual quality without evidence screenshots.
- Look at the kept screenshots yourself before declaring the phase done —
  the machine checks catch breakage, eyes catch ugliness.

## Day cycle (NAT.DAY-CYCLE)

- The day cycle is a pure function of the sim tick: same tick gives the same
  lighting state; the period wraps exactly; every parameter stays in declared
  bands (proven in the suite).
- Palette lerps are per-CHANNEL — lerping packed hex as one scalar lets
  carries between channels corrupt the hue (this shipped and was caught by
  screenshot review: orange turned lavender).
- Ambient render life (bobbing pickups, rate-limited character facing)
  reads sim state and animates only itself; it never writes sim state.

## Asset budgets (GFX.ASSET-BUDGET)

GDK defaults (override in spec): texture ≤ 2048², mesh ≤ 100k tris,
draw calls ≤ 300/scene, VRAM ≤ 512 MB/scene. Imported assets over budget are
blockers. Prefer instancing (`MultiMesh` / `InstancedMesh`) for repeated props.

## Draw-call discipline (GFX.LOD-DRAWCALL)

- Shared materials beat many materials; atlas where sane.
- LODs on hero meshes; distant clutter via MultiMesh.
- No per-frame material/shader swaps in hot loops.

## Deliverables

1. Rendering/quality section in project.godot matching the spec preset.
2. Scenes/materials within budget (list the budget check results).
3. A passing `gdk rendercheck` run with its evidence screenshots reviewed.
4. Note the measured draw calls of the reference scene in the report.
