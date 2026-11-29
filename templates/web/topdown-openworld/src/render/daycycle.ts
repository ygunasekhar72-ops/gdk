// NAT.DAY-CYCLE — deterministic, tick-driven day/night cycle (render layer).
// Pure function of the sim tick: same tick gives the same lighting state,
// the period wraps exactly, and every parameter stays inside declared bands.

export const DAY_CYCLE_TICKS = 7200; // 120 s at the declared 60 Hz tick

/** Palette anchors at phase 0 = dawn, 0.25 = noon, 0.5 = dusk, 0.75 = night. */
const SKY = [0xe8a56b, 0x8fb8dd, 0xd97a45, 0x1c2438];
const SUN = [0xffb070, 0xfff2d0, 0xff9550, 0x8090c0];
const SUN_INTENSITY = [3.0, 3.8, 3.0, 0.55];
const EMISSIVE = [0.5, 0.4, 0.8, 1.7];
const AMBIENT = [0.55, 0.75, 0.5, 0.3];

export interface DayCycleState {
  /** 0..1 through the day; wraps exactly (phase(t + P) === phase(t)). */
  phase01: number;
  /** -1 (midnight) .. 1 (noon). */
  sunElev: number;
  /** Sun azimuth in radians — drifts with the phase so shadows move. */
  sunAzimuth: number;
  skyColor: number;
  sunColor: number;
  sunIntensity: number;
  /** Facade window emissive boost — windows light up at night. */
  emissive: number;
  ambient: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Piecewise-linear blend for scalars (intensities, boosts). */
function paletteScalar(values: number[], phase: number): number {
  const seg = Math.floor(phase * 4);
  const t = phase * 4 - seg;
  return lerp(values[seg % 4], values[(seg + 1) % 4], t);
}

/** Piecewise-linear blend for hex colors — per CHANNEL (lerping packed hex
 *  as one scalar lets carries between channels corrupt the hue). */
function paletteHex(values: number[], phase: number): number {
  const seg = Math.floor(phase * 4);
  const t = phase * 4 - seg;
  const a = values[seg % 4];
  const b = values[(seg + 1) % 4];
  const r = Math.round(lerp((a >> 16) & 0xff, (b >> 16) & 0xff, t));
  const g = Math.round(lerp((a >> 8) & 0xff, (b >> 8) & 0xff, t));
  const bl = Math.round(lerp(a & 0xff, b & 0xff, t));
  return (r << 16) | (g << 8) | bl;
}

/** Pure, deterministic, trig-free (periodic by construction). */
export function dayCycle(tick: number): DayCycleState {
  const phase01 = ((tick % DAY_CYCLE_TICKS) + DAY_CYCLE_TICKS) % DAY_CYCLE_TICKS / DAY_CYCLE_TICKS;
  // elevation: 1 at noon (phase .25), -1 at midnight (phase .75)
  const sunElev = Math.sin(phase01 * Math.PI * 2);
  const sunAzimuth = phase01 * Math.PI * 2;
  return {
    phase01,
    sunElev,
    sunAzimuth,
    skyColor: paletteHex(SKY, phase01),
    sunColor: paletteHex(SUN, phase01),
    sunIntensity: paletteScalar(SUN_INTENSITY, phase01),
    emissive: paletteScalar(EMISSIVE, phase01),
    ambient: paletteScalar(AMBIENT, phase01),
  };
}
