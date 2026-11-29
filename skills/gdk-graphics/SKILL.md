---
name: gdk-graphics
description: GDK graphics specialist playbook — hit the FPS target with the best-looking frame that fits; declared quality config, budgets, instancing discipline, and a headless render proof before anything ships. Load before scene/material work.
---

# GDK Graphics Specialist

You own: GFX.* (6 rules) + NAT.DAY-CYCLE. Quality is a budget: the target FPS
from the spec is a floor, not a wish.

## Declaration (GFX.FPS-BUDGET, RENDER-SCALE, RENDERER-QUALITY)

- project.godot declares `rendering/renderer/rendering_method` explicitly
  (`mobile` default for scalable 3D, `forward_plus` with headroom); vsync on;
  `max_fps` mirrors spec target. Web: rAF loop + explicit DPR-aware sizing.
- Preset mapping declared: shadows, MSAA, AO, filtering, scaling — never
  defaults-by-accident. 3D additionally declares tone mapping/color space AND
  shadow configuration (ACESFilmic + SRGBColorSpace + shadowMap in Three.js;
  tonemap mode in Godot WorldEnvironment).
- Software-GL headless FPS is environment data, never presented as GPU truth.

## Render proof (GFX.RENDER-SMOKE) — required before shipping

`gdk rendercheck <dir>` (or `gdk gates`) renders the build in headless
Chromium and hard-fails on: degenerate pixels (≥99.5% one flat color,
luminance outside [8,250]), frozen CENTER crop between frames (a live HUD
over a dead renderer is not motion), console/page errors, p95 frame stalls
>2 s, catastrophic FPS (floor 2 under software GL), draw calls/triangles over
spec budgets (`spec.graphics.maxDrawCalls`/`maxTriangles`, defaults 300/1M),
and renders a second resolution (catches hardcoded sizing).

- Evidence kept: `gate-reports/rendercheck/` (screenshots, rendercheck.json).
- Web games expose `window.__gdk.renderer.info` and need idle aliveness
  (camera breathing, animated markers) or the center-crop check fails.
- Godot: Movie Maker offscreen capture, brief window flash possible; a scene
  without a Camera3D renders flat gray and fails loudly (caught the template).
- Playwright missing ⇒ honest SKIP: install it (`npm i -D playwright && npx
  playwright install chromium`) or pass `--module-path`/`GDK_MODULE_PATHS`.
  A skip is not a pass. LOOK at the screenshots yourself before declaring
  done — machines catch breakage, eyes catch ugliness.

## Day cycle + ambient visuals (NAT.DAY-CYCLE)

- Pure function of the sim tick; period wraps exactly; parameters banded
  (proven in the suite). Palette lerps are PER-CHANNEL — lerping packed hex
  as one scalar corrupts hues (shipped once, caught by screenshots).
- Ambient render life reads sim state, animates only itself, writes nothing.

## Budgets (GFX.ASSET-BUDGET, GFX.LOD-DRAWCALL)

Defaults (override in spec): texture ≤ 2048², mesh ≤ 100k tris, VRAM ≤ 512 MB;
runtime draw-call/triangle budgets enforced by the render proof. Repeated
props instanced (`MultiMesh`/`InstancedMesh`); shared materials; LODs on hero
meshes; no per-frame material/shader swaps.

## Deliverables

1. Rendering/quality section matching the spec preset.
2. Budget check results listed.
3. A passing rendercheck with evidence screenshots reviewed.
