// Aerochrome conversion, ported line for line from the Python version
// (aerochrome/pipeline.py, methods.py, look.py). Keep the two in step: the
// tests in web/tests/ check they give the same pixels.
//
// Works in a browser, a Web Worker and Node (no DOM use).

export const DEFAULT_LOOK = { temp: 0, tint: 0, foliage: 0, sky_hue: 0, sky_vibrance: 0, skin: 0, skin_green: 0 };
export const BASIC_KEYS = ["exposure_ev", "highlights", "contrast", "saturation"];
// Calibration sliders (-100..100, 0 = the preset exactly as it is). They adjust
// the conversion itself, for cameras/filters that differ from the ones the
// presets were fitted on. See calibrate().
export const DEFAULT_CALIB = { ir_red: 0, ir_green: 0, ir: 0, red: 0, green: 0 };

export const DEFAULT_CONFIG = {
  method: "infrachrome", method_params: {}, raw_wb: "camera", model_space: "srgb",
  normalize_percentile: 99.5, white_point: 0.97, wb_ir: 1.0, wb_r: 0.8, wb_g: 0.96,
  exposure_ev: 0.0, highlights: 0.0, saturation: 1.0, contrast: 1.0, protect_highlights: true, look: { ...DEFAULT_LOOK }, calib: { ...DEFAULT_CALIB },
};

// The presets that ship with the tool (same files as presets/*.json).
export const BUILTIN_PRESETS = {
  triple_bandpass: {
    label: "Triple bandpass",
    _notes: "Tiffen #12 + MidOpt triple bandpass, full-spectrum camera.",
    method: "subtract", method_params: { k_r: 0.95, k_g: 1.15, ir_gain: 1.0, r_gain: 0.41, g_gain: 0.32 },
    raw_wb: "unity", model_space: "linear", normalize_percentile: 99.5, white_point: 0.97,
    wb_ir: 1.0, wb_r: 1.0, wb_g: 1.0, saturation: 1.25, contrast: 1.25, exposure_ev: 1.0,
  },
  yellow_infrachrome: {
    label: "Yellow filter",
    _notes: "Tiffen #12 (or #15) + UV filter, single shot, full-spectrum camera. Uses the raw sensor data, so the in-camera white balance doesn't matter. Fitted on Asher's Sony (2026-11-29).",
    method: "subtract", method_params: { k_r: 3.0, k_g: 2.4, ir_gain: 4.0, r_gain: 1.38, g_gain: 1.55 },
    raw_wb: "unity", model_space: "linear", normalize_percentile: 99.5, white_point: 0.97,
    wb_ir: 1.0, wb_r: 1.0, wb_g: 1.0, saturation: 1.25, contrast: 1.25, exposure_ev: 0.5,
  },
  hie_bw: {
    label: "Kodak HIE B&W (triple bandpass)",
    _notes: "Black & white infrared in the style of Kodak HIE through a red filter, on the triple bandpass setup. Mostly infrared plus some visible red; no bloom, halation or grain.",
    method: "subtract", method_params: { k_r: 0.95, k_g: 1.15, ir_gain: 1.0, r_gain: 0.41, g_gain: 0.32 },
    raw_wb: "unity", model_space: "linear", normalize_percentile: 99.5, white_point: 0.97,
    wb_ir: 1.0, wb_r: 1.0, wb_g: 1.0, saturation: 1.0, contrast: 1.5, exposure_ev: 1.6,
    mono: { filter: "r25", red: 30, green: 0 },
  },
  hie_bw_yellow: {
    label: "Kodak HIE B&W (yellow filter)",
    _notes: "Black & white infrared in the style of Kodak HIE through a red filter, on the yellow-filter-only setup. No bloom, halation or grain.",
    method: "subtract", method_params: { k_r: 3.0, k_g: 2.4, ir_gain: 4.0, r_gain: 1.38, g_gain: 1.55 },
    raw_wb: "unity", model_space: "linear", normalize_percentile: 99.5, white_point: 0.97,
    wb_ir: 1.0, wb_r: 1.0, wb_g: 1.0, saturation: 1.0, contrast: 1.5, exposure_ev: 0.2,
    mono: { filter: "r25", red: 30, green: 0 },
  },
};
export const DEFAULT_PRESET = "triple_bandpass";

// Lens filters for the HIE preset: how much visible red and green (in %) mix in
// with the infrared. Blue can't be simulated: the Tiffen #12 on the camera blocks it.
export const HIE_FILTERS = {
  r87: { label: "#87 infrared only", red: 0, green: 0 },
  r29: { label: "#29 deep red", red: 15, green: 0 },
  r25: { label: "#25 red (classic HIE)", red: 30, green: 0 },
  o21: { label: "#21 orange", red: 35, green: 15 },
  y12: { label: "#12 yellow", red: 35, green: 30 },
};

const clone = (o) => JSON.parse(JSON.stringify(o));

// pipeline.load_config
export function loadConfig(preset, overrides) {
  const cfg = clone(DEFAULT_CONFIG);
  if (preset) {
    const user = clone(preset);
    delete user._notes; delete user.label;
    const mp = user.method_params || {}; delete user.method_params;
    const lk = user.look || {}; delete user.look;
    const cb = user.calib || {}; delete user.calib;
    Object.assign(cfg, user);
    cfg.method_params = { ...cfg.method_params, ...mp };
    cfg.look = { ...cfg.look, ...lk };
    cfg.calib = { ...cfg.calib, ...cb };
  }
  for (const [k, v] of Object.entries(overrides || {})) cfg[k] = v;
  return cfg;
}

// Studio.config_for: preset + the photo's slider values
export function configFor(preset, settings) {
  const cfg = loadConfig(preset);
  for (const k of BASIC_KEYS) if (settings && k in settings) cfg[k] = +settings[k];
  const look = { ...DEFAULT_LOOK };
  for (const [k, v] of Object.entries((settings && settings.look) || {})) if (k in DEFAULT_LOOK) look[k] = +v;
  cfg.look = look;
  const calib = { ...cfg.calib };
  for (const [k, v] of Object.entries((settings && settings.calib) || {})) if (k in DEFAULT_CALIB) calib[k] = +v;
  cfg.calib = calib;
  // Black & white (HIE) mode: the colour look sliders don't apply
  cfg.mono = cfg.mono ? { ...cfg.mono, ...((settings && settings.mono) || {}) } : null;
  if (cfg.mono) cfg.look = { ...DEFAULT_LOOK };
  return cfg;
}

// ---------------------------------------------------------------------------
// methods.py
const EPS_M = 1e-6;
export const INFRACHROME_DEFAULTS = { gamma_rx: 1.585, frac_rx: 0.30, gamma_ry: 1.148, frac_ry: 0.70, gamma_gx: 1.738,
  frac_gx: 0.40, gamma_gy: 1.445, frac_gy: 0.60, gamma_by: 1.000, frac_by: 0.60 };
export const SUBTRACT_DEFAULTS = { k_r: 1.14, k_g: 1.10, ir_gain: 1.58, r_gain: 1.94, g_gain: 1.52 };
const c01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// look.py constants
const TEMP_STOPS = 0.45, TINT_STOPS = 0.35;
const CHOKE_REDDER = [0.45, 0.60], CHOKE_PINKER = [-0.45, -0.95];
const FOLIAGE_FALLBACK_POWER = 0.6;
const SKY_AZURE = 0.5, SKY_TEAL = 1.0, SKY_DEEP = 0.8, SKY_MUTE = 0.85;
const SKIN_POWER = 0.9, SKIN_SIGMA = 0.35, SKIN_GREEN_SHIFT = 0.6, SKIN_GREEN_CENTRE = 0.05;
const EPS = 0.004;

// pipeline.calibrate: the Calibration sliders, applied to the subtract method's
// numbers before anything else. At 0 a number is left exactly as it is.
//   ir_red / ir_green: how much infrared is taken out of the red / green pixels
//                      (k_r / k_g), x0.5 at -100 to x1.5 at +100
//   ir / red / green:  strength of the infrared / red / green light (ir_gain,
//                      r_gain, g_gain), -1 to +1 stop
export const CALIB_K_RANGE = 0.5, CALIB_GAIN_STOPS = 1.0;
export function calibrate(cfg) {
  const c = cfg.calib || {};
  if (cfg.method !== "subtract" || !Object.keys(DEFAULT_CALIB).some((k) => c[k])) return cfg.method_params;
  const p = { ...SUBTRACT_DEFAULTS, ...cfg.method_params };
  const kmul = (v) => 1 + CALIB_K_RANGE * v / 100, gmul = (v) => 2 ** (CALIB_GAIN_STOPS * v / 100);
  if (c.ir_red) p.k_r *= kmul(c.ir_red);
  if (c.ir_green) p.k_g *= kmul(c.ir_green);
  if (c.ir) p.ir_gain *= gmul(c.ir);
  if (c.red) p.r_gain *= gmul(c.red);
  if (c.green) p.g_gain *= gmul(c.green);
  return p;
}

// Eyedropper: the Red / Green light strength values that make one sample come
// out neutral grey. z is the sample as the method sees it (normalised, clipped,
// and sRGB-encoded for "srgb" presets). Infrared strength and the "Infrared
// removed" sliders are kept as they are. The foliage slider keeps grey neutral,
// so it doesn't upset the result.
export function neutralCalib(cfg, z) {
  const base = { ...SUBTRACT_DEFAULTS, ...calibrate({ ...cfg, calib: { ...cfg.calib, red: 0, green: 0 } }) };
  const ir = z[2] * base.ir_gain * cfg.wb_ir;
  if (!(z[2] > 1e-4) || ir <= 0) return { ok: false, reason: "dark" };
  const solve = (res, gain, wb) => {
    if (!(res > 0.02 * z[2])) return null;          // almost nothing left after removing infrared
    return 100 * Math.log2(ir / (res * wb) / gain) / CALIB_GAIN_STOPS;
  };
  const red = solve(z[0] - base.k_r * z[2], base.r_gain, cfg.wb_r);
  const green = solve(z[1] - base.k_g * z[2], base.g_gain, cfg.wb_g);
  if (red === null) return { ok: false, reason: "red" };
  if (green === null) return { ok: false, reason: "green" };
  const cl = (v) => Math.max(-100, Math.min(100, Math.round(v)));
  return { ok: true, red: cl(red), green: cl(green), clamped: cl(red) !== Math.round(red) || cl(green) !== Math.round(green) };
}

// The input to the method for one linear pixel, already scaled by the
// normalisation factor (the first steps of makePixelFn).
export function methodInput(cfg, r, g, b) {
  if (cfg.protect_highlights !== false) { const m = Math.max(r, g, b); if (m > 1) { r /= m; g /= m; b /= m; } }
  const z = [c01(r), c01(g), c01(b)];
  return cfg.model_space === "srgb" ? z.map(srgbEnc) : z;
}

// look.choke
export function choke(cfg, look) {
  const f = (look.foliage || 0) / 100;
  let p = { ...cfg.method_params };
  if (f === 0 || cfg.method !== "subtract") return p;
  p = { ...SUBTRACT_DEFAULTS, ...p };
  const dk = f > 0 ? CHOKE_PINKER : CHOKE_REDDER;
  const irLvl = p.ir_gain * cfg.wb_ir;
  [["k_r", "r_gain", "wb_r"], ["k_g", "g_gain", "wb_g"]].forEach(([k, gain, wb], i) => {
    const c0 = p[k] + irLvl / (p[gain] * cfg[wb]);
    let nk = Math.max(0, p[k] + Math.abs(f) * dk[i]);
    nk = Math.min(nk, c0 - 0.4);
    p[gain] = irLvl / ((c0 - nk) * cfg[wb]);
    p[k] = nk;
  });
  return p;
}

const srgbEnc = (x) => { x = c01(x); return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055; };
const srgbDec = (x) => { x = c01(x); return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
const smoothPos = (x) => { let t = x / 0.7; t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };

// Build the per-pixel function for one config. Returns fn(r, g, b, out) that
// takes linear camera RGB scaled by the normalisation factor and writes display
// sRGB (0..1) into out[0..2].
export function makePixelFn(cfg) {
  const look = cfg.look || {};
  const P = choke({ ...cfg, method_params: calibrate(cfg) }, look);
  const method = cfg.method;
  const linear = cfg.model_space === "linear";
  const anyLook = Object.keys(DEFAULT_LOOK).some((k) => look[k]);

  // method parameters
  let mfn;
  if (method === "subtract") {
    const p = { ...SUBTRACT_DEFAULTS, ...P };
    mfn = (z1, z2, z3, o) => {
      o[0] = c01(z3 * p.ir_gain);
      o[1] = c01((z1 - p.k_r * z3) * p.r_gain);
      o[2] = c01((z2 - p.k_g * z3) * p.g_gain);
    };
  } else if (method === "infrachrome") {
    const p = { ...INFRACHROME_DEFAULTS, ...P };
    const shape = (v, g) => 1 - Math.pow(1 - c01(v), g);
    const unshape = (v, g) => 1 - Math.pow(1 - c01(v), 1 / g);
    const fby = Math.max(p.frac_by, EPS_M), frx = Math.max(p.frac_rx, EPS_M), fgx = Math.max(p.frac_gx, EPS_M);
    mfn = (z1, z2, z3, o) => {
      const ir = unshape(z3 / fby, p.gamma_by);
      o[0] = ir;
      o[1] = unshape((z1 - p.frac_ry * shape(ir, p.gamma_ry)) / frx, p.gamma_rx);
      o[2] = unshape((z2 - p.frac_gy * shape(ir, p.gamma_gy)) / fgx, p.gamma_gx);
    };
  } else throw new Error("Unknown method: " + method);

  // look.apply_wb
  const t = (look.temp || 0) / 100, n = (look.tint || 0) / 100;
  const wbOn = !(t === 0 && n === 0);
  const m0 = 2 ** (t * TEMP_STOPS + n * TINT_STOPS * 0.5), m1 = 2 ** (-n * TINT_STOPS), m2 = 2 ** (-t * TEMP_STOPS + n * TINT_STOPS * 0.5);

  // look.apply_ratios
  const h = (look.sky_hue || 0) / 100, v = (look.sky_vibrance || 0) / 100, s = (look.skin || 0) / 100;
  const sg = (look.skin_green || 0) / 100, f = method !== "subtract" ? (look.foliage || 0) / 100 : 0;
  const ratiosOn = !(h === 0 && v === 0 && s === 0 && f === 0 && sg === 0);
  const fe = 1 - f * FOLIAGE_FALLBACK_POWER;
  const target = h < 0 ? SKY_AZURE : SKY_TEAL;
  const vk = v * (v > 0 ? SKY_DEEP : SKY_MUTE);
  const ratios = (o) => {   // in place on o (linear)
    const ir = Math.max(o[0], 0) + EPS;
    const lir = Math.log(ir);
    let lg = Math.log(Math.max(o[1], 0) + EPS) - lir;
    let lb = Math.log(Math.max(o[2], 0) + EPS) - lir;
    const blue = smoothPos(lb);
    const lbPos = Math.max(lb, 0);
    if (f) { if (lg < 0) lg *= fe; if (lb < 0) lb *= fe; }
    if (sg) {
      const below = smoothPos(-lb / 0.6 * 0.7);
      const d = lg - SKIN_GREEN_CENTRE;
      const w = (d >= 0 ? 1 : Math.exp(-((d / 0.35) ** 2))) * below;
      lg = lg - sg * w * (SKIN_GREEN_SHIFT + 0.7 * Math.max(d, 0));
    }
    if (s) {
      const w = Math.exp(-((lg / SKIN_SIGMA) ** 2));
      if (lb < 0) lb = lb * (1 + s * SKIN_POWER * w);
    }
    if (h) {
      const a = Math.abs(h) * blue;
      if (lbPos > 1e-3) lg = lg + (lbPos * target - lg) * a;
    }
    if (v) { const k = 1 + vk * blue; lb *= k; lg *= k; }
    o[0] = Math.max(o[0], 0);
    o[1] = Math.max(Math.exp(lg) * ir - EPS, 0);
    o[2] = Math.max(Math.exp(lb) * ir - EPS, 0);
  };

  // pipeline._expose
  const ev = cfg.exposure_ev || 0, hl = cfg.highlights || 0;
  const ha = Math.abs(hl) / 100;
  const evMul = 2 ** ev;
  let expose = null;
  if (!(ev === 0 && ha === 0)) {
    const k0 = ev !== 0 ? 0.6 : 1.0;
    let k, sh, lift = false;
    if (hl < 0) { k = k0 - (k0 - 0.3) * ha; sh = (1 - k) * (1 + 3.0 * ha); }
    else if (hl > 0 && ev !== 0) { k = k0 + (0.92 - k0) * ha; sh = 1 - k; }
    else if (hl > 0) lift = true;
    else { k = k0; sh = 1 - k0; }
    if (lift) expose = (x) => { x = Math.max(x, 0) * evMul; const tt = Math.min(Math.max((x - 0.3) / 0.7, 0), 1);
                                return x + ha * 0.5 * tt * tt * (3 - 2 * tt) * (1 - c01(x)); };
    else if (k >= 1) expose = (x) => Math.max(x, 0) * evMul;
    else expose = (x) => { x = Math.max(x, 0) * evMul; return x > k ? k + (1 - k) * (1 - Math.exp(-(x - k) / sh)) : x; };
  }
  const sat = cfg.saturation, con = cfg.contrast;
  const wir = cfg.wb_ir, wr = cfg.wb_r, wg = cfg.wb_g, wr0 = wr, wg0 = wg;
  const srgbModel = cfg.model_space === "srgb";
  const protect = cfg.protect_highlights !== false;

  if (cfg.mono) {
    // Monochrome infrared: a weighted mix of the isolated infrared, visible red and
    // visible green channels, in linear light, then the same tone curve as colour.
    let wr = Math.max(0, +cfg.mono.red || 0) / 100, wgr = Math.max(0, +cfg.mono.green || 0) / 100;
    if (wr + wgr > 1) { const t2 = wr + wgr; wr /= t2; wgr /= t2; }
    const wi = 1 - wr - wgr;
    return (r, g, b, o) => {
      if (protect) { const m = r > g ? (r > b ? r : b) : (g > b ? g : b); if (m > 1) { r /= m; g /= m; b /= m; } }
      r = c01(r); g = c01(g); b = c01(b);
      if (srgbModel) { r = srgbEnc(r); g = srgbEnc(g); b = srgbEnc(b); }
      mfn(r, g, b, o);
      let a = o[0] * wir, rr = o[1] * wr0, gg = o[2] * wg0;
      if (!linear) { a = srgbDec(a); rr = srgbDec(rr); gg = srgbDec(gg); }
      let y = wi * a + wr * rr + wgr * gg;
      if (expose) y = expose(y);
      y = srgbEnc(y);
      if (con !== 1) { const x = c01(y); y = x + (x * x * (3 - 2 * x) - x) * (con - 1); }
      o[0] = o[1] = o[2] = c01(y);
    };
  }

  return (r, g, b, o) => {
    // normalised input, clipped. With protect_highlights, a pixel brighter than
    // white is scaled down as a whole so its colour ratios survive; clipping one
    // channel alone upsets the infrared subtraction (white turns pink/purple).
    if (protect) { const m = r > g ? (r > b ? r : b) : (g > b ? g : b); if (m > 1) { r /= m; g /= m; b /= m; } }
    r = c01(r); g = c01(g); b = c01(b);
    if (srgbModel) { r = srgbEnc(r); g = srgbEnc(g); b = srgbEnc(b); }
    mfn(r, g, b, o);
    o[0] *= wir; o[1] *= wr; o[2] *= wg;
    if (linear) {
      if (ratiosOn) ratios(o);
      if (wbOn) { o[0] *= m0; o[1] *= m1; o[2] *= m2; }
      if (expose) { o[0] = expose(o[0]); o[1] = expose(o[1]); o[2] = expose(o[2]); }
      o[0] = srgbEnc(o[0]); o[1] = srgbEnc(o[1]); o[2] = srgbEnc(o[2]);
    } else if (anyLook) {
      o[0] = srgbDec(o[0]); o[1] = srgbDec(o[1]); o[2] = srgbDec(o[2]);
      if (ratiosOn) ratios(o);
      if (wbOn) { o[0] *= m0; o[1] *= m1; o[2] *= m2; }
      o[0] = srgbEnc(o[0]); o[1] = srgbEnc(o[1]); o[2] = srgbEnc(o[2]);
    }
    if (sat !== 1) {
      const lum = o[0] * 0.2126 + o[1] * 0.7152 + o[2] * 0.0722;
      o[0] = lum + (o[0] - lum) * sat; o[1] = lum + (o[1] - lum) * sat; o[2] = lum + (o[2] - lum) * sat;
    }
    if (con !== 1) {
      for (let i = 0; i < 3; i++) { const x = c01(o[i]); const sc = x * x * (3 - 2 * x); o[i] = x + (sc - x) * (con - 1); }
    }
    o[0] = c01(o[0]); o[1] = c01(o[1]); o[2] = c01(o[2]);
  };
}

// numpy.percentile with linear interpolation, on a sorted array
function percentileSorted(a, pct) {
  const pos = (pct / 100) * (a.length - 1);
  const lo = Math.floor(pos), hi = Math.min(lo + 1, a.length - 1);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}

// Normalisation factor for a linear float RGB image (pipeline._normalize)
export function normFactor(lin, cfg) {
  const n = lin.length / 3, mx = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 3) mx[i] = Math.max(lin[j], lin[j + 1], lin[j + 2]);
  mx.sort();
  return cfg.white_point / Math.max(percentileSorted(mx, cfg.normalize_percentile), 1e-6);
}

// Same, for a full-size image given as 16-bit codes plus a code->linear table.
// Uses a histogram of codes so it needs no big float copy.
export function normFactorCodes(codes, lut, cfg) {
  const hist = new Uint32Array(65536), n = codes.length / 3;
  for (let j = 0; j < codes.length; j += 3) {
    let m = codes[j]; if (codes[j + 1] > m) m = codes[j + 1]; if (codes[j + 2] > m) m = codes[j + 2];
    hist[m]++;
  }
  const pos = (cfg.normalize_percentile / 100) * (n - 1);
  const lo = Math.floor(pos), frac = pos - lo;
  const at = (k) => { let c = 0; for (let i = 0; i < 65536; i++) { c += hist[i]; if (c > k) return lut[i]; } return lut[65535]; };
  const a = at(lo), b = at(Math.min(lo + 1, n - 1));
  return cfg.white_point / Math.max(a + (b - a) * frac, 1e-6);
}

// Convert a linear float RGB image (preview) to RGBA bytes.
export function renderLinear(lin, cfg, rgba) {
  const k = normFactor(lin, cfg), fn = makePixelFn(cfg), o = [0, 0, 0];
  const n = lin.length / 3;
  rgba = rgba || new Uint8ClampedArray(n * 4);
  for (let i = 0, j = 0, q = 0; i < n; i++, j += 3, q += 4) {
    fn(lin[j] * k, lin[j + 1] * k, lin[j + 2] * k, o);
    rgba[q] = Math.floor(o[0] * 255 + 0.5); rgba[q + 1] = Math.floor(o[1] * 255 + 0.5); rgba[q + 2] = Math.floor(o[2] * 255 + 0.5);
    rgba[q + 3] = 255;
  }
  return rgba;
}

// ---------------------------------------------------------------------------
// LibRaw in the browser always applies its BT.709 curve (power 0.45, toe 4.5) to
// 16-bit output, even when asked for linear. This is LibRaw's own gamma_curve(),
// inverted, so codes map back to the linear values rawpy gives the Python tool.
export function linearLUT() {
  const g = [0.45, 4.5, 0, 0, 0, 0], bnd = [0, 1];
  for (let i = 0; i < 48; i++) {
    g[2] = (bnd[0] + bnd[1]) / 2;
    bnd[((g[2] / g[1]) ** -g[0] - 1) / g[0] - 1 / g[2] > -1 ? 1 : 0] = g[2];
  }
  g[3] = g[2] / g[1]; g[4] = g[2] * (1 / g[0] - 1);
  const fwd = new Int32Array(65536);
  for (let i = 0; i < 65536; i++) {
    const r = i / 65536;
    fwd[i] = Math.floor(65536 * (r < g[3] ? r * g[1] : r ** g[0] * (1 + g[4]) - g[4]));
  }
  // for each output code, the middle of the linear codes that produce it
  const lut = new Float32Array(65536);
  let i = 0;
  for (let c = 0; c < 65536; c++) {
    while (i < 65536 && fwd[i] < c) i++;
    let j = i; while (j < 65536 && fwd[j] <= c) j++;
    lut[c] = ((i + j - 1) / 2) / 65535;
  }
  return lut;
}

// sRGB-encoded 8-bit image (JPEG/PNG) -> linear float, like io.load_image
export function linearFromRGBA(rgba, n) {
  const lin = new Float32Array(n * 3);
  for (let i = 0, j = 0, q = 0; i < n; i++, j += 3, q += 4) {
    lin[j] = srgbDec(rgba[q] / 255); lin[j + 1] = srgbDec(rgba[q + 1] / 255); lin[j + 2] = srgbDec(rgba[q + 2] / 255);
  }
  return lin;
}
