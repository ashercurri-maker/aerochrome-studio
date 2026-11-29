// Background worker: keeps the small linear previews, renders them when a slider
// moves, and does full-size exports. Nothing here touches the network.
import { configFor, renderLinear, neutralCalib, methodInput, makePixelFn, normFactor, normFactorCodes, linearLUT, linearFromRGBA } from "./aero.js";
import { encode as encodeJPEG } from "./vendor/jpeg-encoder.js";

const PREVIEW_EDGE = 1600;     // long edge of the preview, px (same as the Mac tool)
const THUMB_EDGE = 120;        // long edge of the list thumbnails
const thumbs = new Map();      // key -> tiny linear image, kept for every open photo
const LUT = linearLUT();
const cache = new Map();       // key -> {lin, w, h}; last 6 kept

// RAW codes (LibRaw's 16-bit output) or 8-bit RGBA -> linear float RGB
function toLinear(msg) {
  const n = msg.w * msg.h;
  if (msg.kind === "raw") {
    const c = msg.codes, lin = new Float32Array(n * 3);
    for (let i = 0; i < c.length; i++) lin[i] = LUT[c[i]];
    return lin;
  }
  return linearFromRGBA(msg.rgba, n);
}

// Studio.linear: box-downsample so the long edge is at most PREVIEW_EDGE
function downsample(lin, w, h, edge = PREVIEW_EDGE) {
  const f = Math.max(1, Math.ceil(Math.max(w, h) / edge));
  if (f === 1) return { lin, w, h };
  const W = Math.floor(w / f), H = Math.floor(h / f), out = new Float32Array(W * H * 3), inv = 1 / (f * f);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < f; dy++) {
      let j = ((y * f + dy) * w + x * f) * 3;
      for (let dx = 0; dx < f; dx++, j += 3) { r += lin[j]; g += lin[j + 1]; b += lin[j + 2]; }
    }
    const o = (y * W + x) * 3;
    out[o] = r * inv; out[o + 1] = g * inv; out[o + 2] = b * inv;
  }
  return { lin: out, w: W, h: H };
}

// Minimal baseline TIFF writer: 16-bit RGB, uncompressed (same as the Mac tool's TIFF)
function encodeTIFF16(rgb16, w, h) {
  const nTags = 10, ifdSize = 2 + nTags * 12 + 4, hdr = 8;
  const bpsOff = hdr + ifdSize, dataOff = bpsOff + 8;
  const buf = new ArrayBuffer(dataOff + rgb16.length * 2), dv = new DataView(buf);
  dv.setUint16(0, 0x4949); dv.setUint16(2, 42, true); dv.setUint32(4, hdr, true);
  let p = hdr; dv.setUint16(p, nTags, true); p += 2;
  const tag = (id, type, count, val) => { dv.setUint16(p, id, true); dv.setUint16(p + 2, type, true); dv.setUint32(p + 4, count, true);
    if (type === 3 && count === 1) dv.setUint16(p + 8, val, true); else dv.setUint32(p + 8, val, true); p += 12; };
  tag(256, 4, 1, w); tag(257, 4, 1, h); tag(258, 3, 3, bpsOff); tag(259, 3, 1, 1); tag(262, 3, 1, 2);
  tag(273, 4, 1, dataOff); tag(277, 3, 1, 3); tag(278, 4, 1, h); tag(279, 4, 1, rgb16.length * 2); tag(284, 3, 1, 1);
  dv.setUint32(p, 0, true);
  for (let i = 0; i < 3; i++) dv.setUint16(bpsOff + i * 2, 16, true);
  const out = new Uint16Array(buf, dataOff, rgb16.length);
  out.set(rgb16);   // little-endian platforms (all browsers in practice)
  return new Uint8Array(buf);
}

function exportImage(msg) {
  const cfg = configFor(msg.preset, msg.settings);
  const fn = makePixelFn(cfg), o = [0, 0, 0], n = msg.w * msg.h;
  let get, k;
  if (msg.kind === "raw") {
    const c = msg.codes;
    k = normFactorCodes(c, LUT, cfg);
    get = (j) => { fn(LUT[c[j]] * k, LUT[c[j + 1]] * k, LUT[c[j + 2]] * k, o); };
  } else {
    const lin = linearFromRGBA(msg.rgba, n);
    k = normFactor(lin, cfg);
    get = (j) => { fn(lin[j] * k, lin[j + 1] * k, lin[j + 2] * k, o); };
  }
  const wantJ = msg.formats.includes("jpg"), wantT = msg.formats.includes("tif");
  const rgba = wantJ ? new Uint8Array(n * 4) : null;
  // TIFF: write the 16-bit result over the input codes when we can (saves memory)
  const t16 = wantT ? (msg.kind === "raw" ? null : new Uint16Array(n * 3)) : null;
  const step = Math.max(1, Math.floor(msg.h / 20));
  for (let y = 0; y < msg.h; y++) {
    for (let x = 0, i = y * msg.w; x < msg.w; x++, i++) {
      const j = i * 3;
      get(j);
      if (rgba) { const q = i * 4; rgba[q] = Math.floor(o[0] * 255 + 0.5); rgba[q + 1] = Math.floor(o[1] * 255 + 0.5); rgba[q + 2] = Math.floor(o[2] * 255 + 0.5); rgba[q + 3] = 255; }
      if (wantT) { const t = t16 || msg.codes; t[j] = Math.floor(o[0] * 65535 + 0.5); t[j + 1] = Math.floor(o[1] * 65535 + 0.5); t[j + 2] = Math.floor(o[2] * 65535 + 0.5); }
    }
    if (y % step === 0) postMessage({ type: "progress", id: msg.id, stage: "convert", frac: y / msg.h });
  }
  const files = [];
  if (wantJ) {
    postMessage({ type: "progress", id: msg.id, stage: "jpeg", frac: 0 });
    files.push({ ext: "jpg", type: "image/jpeg", bytes: encodeJPEG({ data: rgba, width: msg.w, height: msg.h }, 95).data });
  }
  if (wantT) files.push({ ext: "tif", type: "image/tiff", bytes: encodeTIFF16(t16 || msg.codes, msg.w, msg.h) });
  return files;
}

onmessage = ({ data: msg }) => {
  try {
    if (msg.type === "load") {
      const d = downsample(toLinear(msg), msg.w, msg.h);
      cache.delete(msg.key); cache.set(msg.key, d);
      while (cache.size > 6) cache.delete(cache.keys().next().value);
      thumbs.set(msg.key, downsample(d.lin, d.w, d.h, THUMB_EDGE));
      postMessage({ type: "loaded", id: msg.id, w: d.w, h: d.h });
    } else if (msg.type === "has") {
      postMessage({ type: "has", id: msg.id, has: cache.has(msg.key), thumb: thumbs.has(msg.key) });
    } else if (msg.type === "thumb") {
      const t = thumbs.get(msg.key);
      if (!t) return postMessage({ type: "error", id: msg.id, error: "no thumbnail", missing: true });
      const rgba = renderLinear(t.lin, configFor(msg.preset, msg.settings));
      postMessage({ type: "rendered", id: msg.id, rgba, w: t.w, h: t.h }, [rgba.buffer]);
    } else if (msg.type === "render") {
      const d = cache.get(msg.key);
      if (!d) return postMessage({ type: "error", id: msg.id, error: "not loaded", missing: true });
      cache.delete(msg.key); cache.set(msg.key, d);
      const rgba = renderLinear(d.lin, configFor(msg.preset, msg.settings));
      postMessage({ type: "rendered", id: msg.id, rgba, w: d.w, h: d.h }, [rgba.buffer]);
    } else if (msg.type === "sample") {
      // Eyedropper: average a small patch of the preview and work out the
      // calibration that makes it neutral
      const d = cache.get(msg.key);
      if (!d) return postMessage({ type: "error", id: msg.id, error: "not loaded", missing: true });
      const cfg = configFor(msg.preset, msg.settings), k = normFactor(d.lin, cfg);
      const s = [0, 0, 0]; let n = 0, hot = false;
      const x0 = Math.round(msg.x), y0 = Math.round(msg.y), R = msg.r;
      for (let y = Math.max(0, y0 - R); y <= Math.min(d.h - 1, y0 + R); y++)
        for (let x = Math.max(0, x0 - R); x <= Math.min(d.w - 1, x0 + R); x++) {
          const j = (y * d.w + x) * 3;
          for (let c = 0; c < 3; c++) { s[c] += d.lin[j + c]; if (d.lin[j + c] > 0.98) hot = true; }
          n++;
        }
      if (!n) return postMessage({ type: "sampled", id: msg.id, result: { ok: false, reason: "outside" } });
      const z = methodInput(cfg, s[0] / n * k, s[1] / n * k, s[2] / n * k);
      const result = hot ? { ok: false, reason: "clipped" } : neutralCalib(cfg, z);
      postMessage({ type: "sampled", id: msg.id, result });
    } else if (msg.type === "export") {
      const files = exportImage(msg);
      postMessage({ type: "exported", id: msg.id, files }, files.map((f) => f.bytes.buffer));
    } else if (msg.type === "forget") {
      for (const k of [...cache.keys()]) if (k.startsWith(msg.prefix)) cache.delete(k);
      for (const k of [...thumbs.keys()]) if (k.startsWith(msg.prefix)) thumbs.delete(k);
    }
  } catch (e) {
    postMessage({ type: "error", id: msg.id, error: String((e && e.message) || e) });
  }
};
