import type { Rule } from '../types.js';

/**
 * GRAPHICS — absolute visual-quality standards, within declared budgets.
 * Quality is a budget: hit the FPS target with the best-looking frame that fits.
 */
export const graphicsRules: Rule[] = [
  {
    id: 'GFX.FPS-BUDGET',
    pillar: 'graphics',
    title: 'Target FPS declared and enforced',
    severity: 'blocker',
    kind: 'static',
    standard:
      'The spec declares a target FPS (GDK default 60; 120 for competitive action). The project configures vsync/max_fps accordingly and declares its renderer. GFX.RENDER-SMOKE measures FPS headlessly and records it as evidence.',
    check: {
      scope: ['project.godot'],
      require: [
        {
          rx: /rendering_method/,
          reason: 'project.godot must declare the rendering method explicitly.',
        },
        {
          rx: /max_fps|vsync/,
          reason: 'Frame pacing must be declared (max_fps or vsync) — the FPS target is a setting, not a wish.',
        },
      ],
    },
  },
  {
    'id': 'GFX.RENDER-SCALE',
    pillar: 'graphics',
    title: 'Explicit quality configuration',
    severity: 'major',
    kind: 'static',
    standard:
      'Quality preset (low/medium/high) maps to concrete settings: shadow quality, MSAA, ambient occlusion, texture filtering — declared in project config or a settings resource, not left to engine defaults-by-accident.',
    check: {
      scope: ['project.godot'],
      require: [
        {
          rx: /\[rendering\]|rendering_method|msaa_3d|scaling_3d/,
          reason: 'Rendering settings section must exist (declared quality, not defaults-by-accident).',
        },
      ],
    },
  },
  {
    id: 'GFX.RENDERER-QUALITY',
    pillar: 'graphics',
    title: 'Renderer quality pipeline declared (3D)',
    severity: 'major',
    kind: 'static',
    standard:
      '3D projects declare their renderer quality pipeline explicitly: tone mapping or color space, and shadow configuration. Defaults-by-accident render differently on every machine — a reader of the config must know exactly what players get.',
    check: {
      scope: ['project.godot'],
      require: [
        {
          rx: /msaa_3d|environment\/|tonemap|shadow/,
          reason: 'Renderer/environment quality must be declared (MSAA, environment, tonemap, or shadow settings).',
        },
      ],
    },
  },
  {
    id: 'GFX.RENDER-SMOKE',
    pillar: 'graphics',
    title: 'Headless render proof — the game actually looks like something',
    severity: 'major',
    kind: 'runtime',
    standard:
      'The built game survives a headless render proof with pixel truth: the frame decodes and is non-degenerate (not one flat color, luminance inside [8,250]), the CENTER of the view changes between frames (a live HUD over a dead renderer is not motion), a second resolution renders too, there are zero console/page errors, p95 frame time has no multi-second stalls, FPS stays above the catastrophic floor (2 fps under software GL; FPS-vs-target recorded as advisory evidence), and measured draw calls/triangles stay inside the spec budgets (defaults 300 calls / 1M triangles). Evidence screenshots + rendercheck.json are kept in gate-reports/rendercheck/. Web adapter: real browser run. Godot adapter: Movie Maker offscreen frame capture (brief window flash possible). A game nobody has watched render is not shipped.',
  },
  {
    id: 'GFX.ASSET-BUDGET',
    pillar: 'graphics',
    title: 'Asset budgets declared and respected',
    severity: 'major',
    kind: 'policy',
    standard:
      'Per-asset budgets are declared in the spec (GDK defaults: texture ≤ 2048², single mesh ≤ 100k tris, VRAM per scene ≤ 512 MB) and runtime budgets are enforced: spec.graphics.maxDrawCalls / maxTriangles (defaults 300 / 1,000,000) are hard-checked by GFX.RENDER-SMOKE against the live renderer stats.',
  },
  {
    id: 'GFX.LOD-DRAWCALL',
    pillar: 'graphics',
    title: 'Draw-call and LOD discipline',
    severity: 'advisory',
    kind: 'policy',
    standard:
      'Repeated props share meshes/materials (multimesh/instancing); LODs on hero meshes. Advisory until QA frame capture shows draw-call pressure, then it hardens to major.',
  },
];
