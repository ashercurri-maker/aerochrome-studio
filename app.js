// Aerochrome Studio, web version. Same sliders and conversion as the Mac tool,
// but everything runs in the browser: RAW files are decoded by LibRaw compiled
// to WebAssembly, and the conversion runs in a background worker (engine.js).
import LibRaw from "./vendor/libraw/index.js";
import { BUILTIN_PRESETS, DEFAULT_PRESET, DEFAULT_LOOK, BASIC_KEYS, HIE_FILTERS, loadConfig, configFor } from "./aero.js";

const SLIDERS = [
  ["g-mono", "mono.red", "Red light", 0, 100, 1, "None", "More", "linear-gradient(90deg,#3a3840,#c0392b)"],
  ["g-mono", "mono.green", "Green light", 0, 100, 1, "None", "More", "linear-gradient(90deg,#3a3840,#3f9b57)"],
  // group, key, label, min, max, step, left end, right end, track gradient
  ["g-wb", "look.temp", "Temperature", -100, 100, 1, "Blue", "Amber", "linear-gradient(90deg,#4a7fd6,#3a3840 50%,#d99a3a)"],
  ["g-wb", "look.tint", "Tint", -100, 100, 1, "Green", "Magenta", "linear-gradient(90deg,#4fae6a,#3a3840 50%,#c24fb0)"],
  ["g-foliage", "look.foliage", "Red ↔ Pink", -100, 100, 1, "Redder", "Pinker", "linear-gradient(90deg,#d0202a,#3a3840 50%,#f08ab0)"],
  ["g-sky", "look.sky_hue", "Blue ↔ Teal", -100, 100, 1, "Bluer", "Teal", "linear-gradient(90deg,#3d6fd8,#3a3840 50%,#2aa6a0)"],
  ["g-sky", "look.sky_vibrance", "Blue intensity", -100, 100, 1, "Muted", "Deep", "linear-gradient(90deg,#8a8996,#3a3840 50%,#1f46c8)"],
  ["g-skin", "look.skin", "Skin tone", -100, 100, 1, "White", "Yellow", "linear-gradient(90deg,#f2efe9,#3a3840 50%,#e2b43a)"],
  ["g-skin", "look.skin_green", "Green cast fix", 0, 100, 1, "Off", "Warmer", "linear-gradient(90deg,#3a3840,#d9a441)"],
  ["g-basic", "exposure_ev", "Exposure", -2, 5, 0.05, "Darker", "Brighter", ""],
  ["g-basic", "highlights", "Highlights", -100, 100, 1, "Pull down", "Lift", ""],
  ["g-basic", "contrast", "Contrast", 0.5, 2, 0.01, "Flat", "Punchy", ""],
  ["g-basic", "saturation", "Saturation", 0, 2, 0.01, "Muted", "Rich", ""],
  ["g-calib", "calib.ir_red", "Infrared removed from red", -100, 100, 1, "Less", "More", ""],
  ["g-calib", "calib.ir_green", "Infrared removed from green", -100, 100, 1, "Less", "More", ""],
  ["g-calib", "calib.ir", "Infrared strength", -100, 100, 1, "Weaker", "Stronger", "linear-gradient(90deg,#3a3840,#d0202a)"],
  ["g-calib", "calib.red", "Red light strength", -100, 100, 1, "Weaker", "Stronger", "linear-gradient(90deg,#3a3840,#3f9b57)"],
  ["g-calib", "calib.green", "Green light strength", -100, 100, 1, "Weaker", "Stronger", "linear-gradient(90deg,#3a3840,#3d6fd8)"],
];
const PRESET_NOTES = {
  triple_bandpass: "For a full-spectrum camera with a Tiffen #12 yellow filter plus a MidOpt triple bandpass filter.",
  hie_bw: "Black & white infrared like Kodak HIE: foliage and skin glow white, skies go dark. For the triple bandpass setup. Pick the lens filter below.",
  hie_bw_yellow: "Black & white infrared like Kodak HIE: foliage and skin glow white, skies go dark. For the yellow-filter-only setup (#12 or #15, ideally with a UV filter). Pick the lens filter below.",
  yellow_infrachrome: "For a full-spectrum camera with a Tiffen #12 or #15 yellow filter (no bandpass). A UV filter on top gives cleaner colour. The camera's white balance setting doesn't matter: the tool reads the raw sensor data. Tuned on one set of photos so far.",
};
const RAW_EXTS = ["dng", "cr2", "cr3", "crw", "nef", "nrw", "arw", "srf", "sr2", "raf", "orf", "rw2", "pef", "srw", "raw", "3fr", "iiq", "erf", "kdc", "mrw", "x3f", "rwl"];
const IMG_EXTS = ["jpg", "jpeg", "png"];

const $ = (id) => document.getElementById(id);
const isTouch = matchMedia("(pointer: coarse)").matches;
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
};

let files = [];            // [{id, file, name, ext}]
let current = null;        // id of the photo on screen
let edits = store.get("aero-edits", {});          // id -> settings
let userPresets = store.get("aero-presets", {});  // "user:slug" -> preset data
let myCalib = store.get("aero-calib-defaults", {}); // preset name -> calibration saved with "Use as my default"
let clipboard = null, presetDefaults = {}, values = {};
let inFlight = false, pending = false, showBefore = false;
let dirHandle = null;

// ---- background engine ------------------------------------------------------
const engine = new Worker(new URL("./engine.js", import.meta.url), { type: "module" });
let nextId = 1;
const waiting = new Map();
const progressHandlers = new Map();
engine.onmessage = ({ data }) => {
  if (data.type === "progress") { progressHandlers.get(data.id)?.(data); return; }
  const w = waiting.get(data.id); if (!w) return;
  waiting.delete(data.id); progressHandlers.delete(data.id);
  if (data.type === "error") { const e = new Error(data.error); e.missing = data.missing; w.reject(e); } else w.resolve(data);
};
function ask(msg, transfer = [], onProgress) {
  const id = nextId++;
  if (onProgress) progressHandlers.set(id, onProgress);
  return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); engine.postMessage({ ...msg, id }, transfer); });
}

// ---- presets -----------------------------------------------------------------
function originalPresetData(name) { return BUILTIN_PRESETS[name] || userPresets[name] || BUILTIN_PRESETS[DEFAULT_PRESET]; }
// The preset as this browser uses it: the original, plus the user's own default calibration if they saved one
function presetData(name) {
  const p = originalPresetData(name), c = myCalib[presetExists(name) ? name : DEFAULT_PRESET];
  return c ? { ...p, calib: { ...(p.calib || {}), ...c } } : p;
}
function presetExists(name) { return !!(BUILTIN_PRESETS[name] || userPresets[name]); }
function presetLabel(name) { return BUILTIN_PRESETS[name]?.label || userPresets[name]?.label || name; }
function fillPresets(sel) {
  const opt = (k) => `<option value="${esc(k)}"${k === sel ? " selected" : ""}>${esc(presetLabel(k))}</option>`;
  const mine = Object.keys(userPresets);
  $("preset").innerHTML = `<optgroup label="Built in">${Object.keys(BUILTIN_PRESETS).map(opt).join("")}</optgroup>` +
    (mine.length ? `<optgroup label="My presets">${mine.map(opt).join("")}</optgroup>` : "");
  presetNote();
}
function presetNote() {
  const k = $("preset").value;
  $("preset-note").textContent = PRESET_NOTES[k] || (userPresets[k] ? (userPresets[k]._notes || "One of your saved presets.") : "");
  $("del-preset").disabled = !userPresets[k];
  modeUI();
}
function presetSliderValues(name) {
  const cfg = loadConfig(presetData(name)), out = {};
  for (const [, key] of SLIDERS) out[key] = key.startsWith("look.") ? (cfg.look[key.slice(5)] ?? 0)
    : key.startsWith("mono.") ? (cfg.mono?.[key.slice(5)] ?? 0)
    : key.startsWith("calib.") ? (cfg.calib?.[key.slice(6)] ?? 0) : cfg[key];
  return out;
}

// ---- sliders -------------------------------------------------------------------
function get(obj, path) { return path.split(".").reduce((o, k) => o?.[k], obj); }
function settingsFrom(vals) {
  const s = { preset: $("preset").value, look: {} };
  const mono = !!presetData(s.preset).mono;
  for (const [k, v] of Object.entries(vals)) {
    if (k.startsWith("look.")) s.look[k.slice(5)] = v;
    else if (k.startsWith("calib.")) (s.calib ||= {})[k.slice(6)] = v;
    else if (k.startsWith("mono.")) { if (mono) (s.mono ||= {})[k.slice(5)] = v; }
    else s[k] = v;
  }
  if (mono) s.mono.filter = filterFor(s.mono.red, s.mono.green);
  return s;
}
function fmt(key, v) {
  if (key === "exposure_ev") return (v > 0 ? "+" : "") + v.toFixed(2) + " EV";
  if (key.startsWith("mono.")) return Math.round(v) + "%";
  if (key.startsWith("look.") || key.startsWith("calib.") || key === "highlights") return (v > 0 ? "+" : "") + Math.round(v);
  return v.toFixed(2);
}
function buildSliders() {
  for (const [g, key, label, min, max, step, lo, hi, track] of SLIDERS) {
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = `<div class="top"><label for="s-${key}">${label}</label><output id="o-${key}" title="Click to reset"></output></div>
      <input type="range" id="s-${key}" min="${min}" max="${max}" step="${step}">
      <div class="ends"><span>${lo}</span><span>${hi}</span></div>`;
    $(g).appendChild(row);
    const r = row.querySelector("input");
    if (track) r.style.setProperty("--track", track);
    r.addEventListener("input", () => { values[key] = +r.value; $("o-" + key).textContent = fmt(key, +r.value); if (key.startsWith("mono.")) syncFilter(); changed(); });
    const reset = () => { setValue(key, presetDefaults[key]); changed(); };
    r.addEventListener("dblclick", reset);
    row.querySelector("output").addEventListener("click", reset);
  }
}
function setValue(key, v) { values[key] = v; $("s-" + key).value = v; $("o-" + key).textContent = fmt(key, v); }
function applyPreset(name) { presetDefaults = presetSliderValues(name); for (const [k, v] of Object.entries(presetDefaults)) setValue(k, v); syncFilter(); }
function loadSettings(s) {
  const name = s && s.preset && presetExists(s.preset) ? s.preset : (store.get("aero-last-preset", DEFAULT_PRESET));
  $("preset").value = presetExists(name) ? name : DEFAULT_PRESET; presetNote();
  applyPreset($("preset").value);
  if (s) for (const [, key] of SLIDERS) {
    const v = key.startsWith("look.") ? s.look?.[key.slice(5)] : key.startsWith("mono.") ? s.mono?.[key.slice(5)]
      : key.startsWith("calib.") ? s.calib?.[key.slice(6)] : s[key];
    if (v !== undefined) setValue(key, v);
  }
  syncFilter();
}
// ---- black & white (HIE) mode ---------------------------------------------------------
function filterFor(red, green) {
  for (const [k, f] of Object.entries(HIE_FILTERS)) if (f.red === +red && f.green === +green) return k;
  return "custom";
}
function syncFilter() { $("hie-filter").value = filterFor(values["mono.red"], values["mono.green"]); }
function modeUI() {   // show only the controls that do something for this preset
  const mono = !!presetData($("preset").value).mono;
  $("g-mono").style.display = mono ? "" : "none";
  for (const id of ["g-wb", "g-foliage", "g-sky", "g-skin"]) $(id).style.display = mono ? "none" : "";
  $("s-saturation").closest(".row").style.display = mono ? "none" : "";
  // Calibration only works on the subtract method (every built-in preset uses it)
  $("calib").style.display = loadConfig(presetData($("preset").value)).method === "subtract" ? "" : "none";
  calibBadge();
}
// "Calibration (adjusted)" in the panel title, so a changed calibration is never hidden
const CALIB_KEYS = SLIDERS.map(([, k]) => k).filter((k) => k.startsWith("calib."));
function calibBadge() {
  const on = CALIB_KEYS.some((k) => values[k]);
  const name = $("preset").value, mine = !!myCalib[name];
  const isMine = mine && CALIB_KEYS.every((k) => +values[k] === +presetDefaults[k]);
  $("calib-on").hidden = !on;
  $("calib-on").textContent = isMine ? "my default" : "adjusted";
  $("calib-restore").disabled = !mine;
  $("calib-save-default").disabled = isMine || (!mine && !on);
  $("calib-default-note").textContent = mine
    ? `Photos you open with ${presetLabel(name)} start with your saved calibration. Restore original goes back to the preset's own.`
    : `Happy with a calibration? Make it the starting point for every photo you open with ${presetLabel(name)}.`;
}
$("calib-reset").addEventListener("click", () => {
  for (const k of CALIB_KEYS) setValue(k, presetDefaults[k] ?? 0);
  changed();
});
$("calib-save-default").addEventListener("click", () => {
  const name = $("preset").value, c = {};
  for (const k of CALIB_KEYS) c[k.slice(6)] = +values[k];
  myCalib[name] = c; store.set("aero-calib-defaults", myCalib);
  presetDefaults = presetSliderValues(name);
  changed(); queueThumbs(files.map((f) => f.id));
  log(`This calibration is now your default for ${presetLabel(name)}.`);
});
$("calib-restore").addEventListener("click", () => {
  const name = $("preset").value;
  delete myCalib[name]; store.set("aero-calib-defaults", myCalib);
  presetDefaults = presetSliderValues(name);
  for (const k of CALIB_KEYS) setValue(k, presetDefaults[k]);
  changed(); queueThumbs(files.map((f) => f.id));
  log(`${presetLabel(name)} is back to its original calibration.`);
});

// Eyedropper: click a white or grey spot to set Red / Green light strength
let picking = false;
function setPicking(on) {
  picking = on && !!current;
  $("main").classList.toggle("picking", picking);
  $("eyedrop").classList.toggle("on", picking);
  $("eyedrop").textContent = picking ? "Now click the photo… (Esc to cancel)" : "Pick something white or grey";
}
$("eyedrop").addEventListener("click", () => {
  if (!current) { $("pick-msg").textContent = "Open a photo first."; return; }
  setPicking(!picking);
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && picking) setPicking(false); });
$("view").addEventListener("click", async (e) => {
  if (!picking) return;
  setPicking(false);
  const cv = $("view"), rect = cv.getBoundingClientRect();
  const x = (e.clientX - rect.left) / rect.width * cv.width, y = (e.clientY - rect.top) / rect.height * cv.height;
  const f = files.find((x) => x.id === current);
  const settings = settingsFrom(values), preset = presetData(settings.preset);
  try {
    const key = await ensureLoaded(f, configFor(preset, settings));
    const { result: r } = await ask({ type: "sample", key, preset, settings, x, y, r: 4 });
    const msg = {
      clipped: "That spot is blown out in the original photo, so its colour can't be measured. Pick a white or grey that isn't overexposed.",
      dark: "That spot is too dark to measure. Pick a brighter white or grey.",
      red: "After removing infrared, that spot has almost no red light left. Lower Infrared removed from red a little and try again.",
      green: "After removing infrared, that spot has almost no green light left. Lower Infrared removed from green a little and try again.",
      outside: "Click inside the photo.",
    };
    if (!r.ok) { $("pick-msg").textContent = msg[r.reason]; return; }
    setValue("calib.red", r.red); setValue("calib.green", r.green); changed();
    $("pick-msg").textContent = r.clamped
      ? `Set Red light ${fmt("calib.red", r.red)} and Green light ${fmt("calib.green", r.green)}. That spot needed more than the sliders allow, so it's only partly neutral. Try another spot, or check that it really is white or grey.`
      : `Set Red light ${fmt("calib.red", r.red)} and Green light ${fmt("calib.green", r.green)}, so the spot you picked is now neutral. Pick again any time.`;
  } catch (err) { $("pick-msg").textContent = "Couldn't measure that spot: " + err.message; }
});

// ---- per-photo settings ----------------------------------------------------------
let saveTimer = null;
function persist() { clearTimeout(saveTimer); saveTimer = setTimeout(() => store.set("aero-edits", edits), 300); }
function changed() {
  calibBadge();
  if (current) { edits[current] = settingsFrom(values); persist(); markEdited(); }
  render();
}
function markEdited() { document.querySelectorAll("#list .item").forEach((el) => el.classList.toggle("edited", !!edits[el.dataset.id])); }

// ---- decoding -------------------------------------------------------------------
function wbOptions(wb) {
  if (wb === "camera") return { useCameraWb: true };
  if (wb === "auto") return { useAutoWb: true };
  if (wb === "unity") return { userMul: [1, 1, 1, 1] };
  const m = [...wb]; if (m.length === 3) m.push(m[1]);
  return { userMul: m };
}
// Same LibRaw settings as io.load_image: linear-ish 16-bit, raw camera colour, no auto-brightening.
async function decodeRaw(file, wb, half, id) {
  const raw = new LibRaw();
  try {
    const buf = new Uint8Array(await file.arrayBuffer());
    await raw.open(buf, { outputBps: 16, outputColor: 0, noAutoBright: true, highlight: 0, halfSize: half, ...wbOptions(wb) });
    if (id && !photoMeta[id]) { try { photoMeta[id] = await raw.metadata(true); if (id === current) showInfo(); } catch (e) {} }
    const img = await raw.imageData();
    if (!img || !img.data || img.data.BYTES_PER_ELEMENT !== 2) throw new Error("this RAW format could not be decoded");
    return { kind: "raw", codes: img.data, w: img.width, h: img.height };
  } finally { raw.dispose(); }
}
async function decodeImage(file) {
  const bmp = await createImageBitmap(file);
  const c = new OffscreenCanvas(bmp.width, bmp.height), ctx = c.getContext("2d");
  ctx.drawImage(bmp, 0, 0);
  const d = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
  return { kind: "img", rgba: d, w: bmp.width, h: bmp.height };
}
function decode(f, wb, half) {
  if (f.ext === "raw") return decodeRaw(f.file, wb, half, f.id);
  return decodeImage(f.file).then((d) => { photoMeta[f.id] ||= { width: d.w, height: d.h }; return d; });
}

// ---- photo info ("i" button) ------------------------------------------------------------
const photoMeta = {};   // id -> LibRaw metadata
function infoRows(f) {
  const m = photoMeta[f.id] || {}, rows = [];
  const add = (k, v) => { if (v !== undefined && v !== null && v !== "" && !(typeof v === "number" && !isFinite(v))) rows.push([k, v]); };
  add("File", f.name);
  const cam = [m.camera_make, m.camera_model].filter(Boolean).join(" ");
  add("Camera", cam);
  const lens = m.lens && (m.lens.Lens || m.lens.makernotes?.Lens);
  add("Lens", lens && lens.trim());
  if (m.focal_len > 0) add("Focal length", `${+m.focal_len.toFixed(1)} mm` + (m.lens?.FocalLengthIn35mmFormat > 0 && m.lens.FocalLengthIn35mmFormat !== m.focal_len ? ` (${m.lens.FocalLengthIn35mmFormat} mm full-frame equivalent)` : ""));
  if (m.shutter > 0) add("Shutter", m.shutter >= 0.3 ? `${+m.shutter.toFixed(1)} s` : `1/${Math.round(1 / m.shutter)} s`);
  if (m.aperture > 0) add("Aperture", `f/${+m.aperture.toFixed(1)}`);
  if (m.iso_speed > 0) add("ISO", Math.round(m.iso_speed));
  if (m.timestamp) {   // camera clock time (RAWs store no time zone)
    const d = new Date(m.timestamp);
    if (!isNaN(d) && d.getUTCFullYear() > 1990) add("Taken", d.toLocaleString(undefined, { timeZone: "UTC", dateStyle: "medium", timeStyle: "medium" }));
  }
  if (m.width) { const sw = m.flip === 5 || m.flip === 6; const w = sw ? m.height : m.width, h = sw ? m.width : m.height; add("Dimensions", `${w} × ${h} (${(w * h / 1e6).toFixed(1)} MP)`); }
  if (m.color_data?.raw_bps) add("Bit depth", `${m.color_data.raw_bps}-bit RAW`);
  add("File size", f.file.size >= 1e6 ? `${(f.file.size / 1e6).toFixed(1)} MB` : `${Math.round(f.file.size / 1e3)} KB`);
  if (!m.camera_model && f.ext === "raw") add("Note", "Reading camera details…");
  return rows;
}
function showInfo() {
  if (!$("info").classList.contains("open")) return;
  const f = files.find((x) => x.id === current);
  if (!f) { $("info").classList.remove("open"); $("info-btn").setAttribute("aria-expanded", "false"); return; }
  $("info-body").innerHTML = infoRows(f).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(String(v))}</dd>`).join("");
}
$("info-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  const open = !$("info").classList.contains("open");
  $("info").classList.toggle("open", open); $("info-btn").setAttribute("aria-expanded", String(open));
  showInfo();
});
document.addEventListener("click", (e) => { if (!e.target.closest("#info")) { $("info").classList.remove("open"); $("info-btn").setAttribute("aria-expanded", "false"); } });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { $("info").classList.remove("open"); $("info-btn").setAttribute("aria-expanded", "false"); } });
const wbKey = (f, wb) => f.id + "|" + (f.ext === "raw" ? JSON.stringify(wb) : "img");

async function ensureLoaded(f, cfg) {
  const key = wbKey(f, cfg.raw_wb);
  if ((await ask({ type: "has", key })).has) return key;
  $("badge").textContent = "Decoding " + f.name + "…";
  const d = await decode(f, cfg.raw_wb, true);
  const buf = d.kind === "raw" ? d.codes.buffer : d.rgba.buffer;
  await ask({ type: "load", key, ...d }, [buf]);
  return key;
}

// ---- preview ----------------------------------------------------------------------
async function render() {
  if (!current) return;
  if (inFlight) { pending = true; return; }
  inFlight = true; pending = false;
  $("busy").classList.add("on");
  const vals = showBefore ? presetDefaults : values;
  const id = current, f = files.find((x) => x.id === id);
  try {
    const settings = settingsFrom(vals), preset = presetData(settings.preset);
    const cfg = configFor(preset, settings);
    let key = await ensureLoaded(f, cfg), r;
    try { r = await ask({ type: "render", key, preset, settings }); }
    catch (e) { if (!e.missing) throw e; key = await ensureLoaded(f, cfg); r = await ask({ type: "render", key, preset, settings }); }
    if (current !== id) throw null;
    const cv = $("view");
    if (cv.width !== r.w || cv.height !== r.h) { cv.width = r.w; cv.height = r.h; }
    cv.getContext("2d").putImageData(new ImageData(r.rgba, r.w, r.h), 0, 0);
    cv.classList.add("on"); $("welcome").style.display = "none"; $("main").classList.remove("empty");
    if (!showBefore) refreshCurrentThumb();
    $("badge").textContent = showBefore ? "Before (preset only)" : f.name;
    $("badge").classList.toggle("before", showBefore);
  } catch (e) {
    if (e && current === id) $("badge").textContent = "Couldn't open " + (f ? f.name : "photo") + ": " + e.message;
  }
  inFlight = false;
  $("busy").classList.remove("on");
  if (pending && current) render();
}

// ---- open / close -------------------------------------------------------------------
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const extOf = (n) => (n.includes(".") ? n.split(".").pop().toLowerCase() : "");
const stem = (n) => (n.includes(".") ? n.slice(0, n.lastIndexOf(".")) : n);
function addFiles(list) {
  const added = [], skipped = [];
  for (const file of list) {
    const e = extOf(file.name);
    const kind = RAW_EXTS.includes(e) ? "raw" : IMG_EXTS.includes(e) || file.type === "image/jpeg" || file.type === "image/png" ? "img" : null;
    if (!kind) { if (!file.name.startsWith(".")) skipped.push(file.name); continue; }
    if (stem(file.name).endsWith("_aero")) continue;   // our own exports
    const id = `${file.name}|${file.size}|${file.lastModified}`;
    if (!files.some((x) => x.id === id)) files.push({ id, file, name: file.name, ext: kind });
    added.push(id);
  }
  showFiles();
  if (skipped.length) log(`Skipped ${skipped.length} file(s) that aren't photos this tool can read: ${skipped.slice(0, 5).join(", ")}${skipped.length > 5 ? "…" : ""}`);
  if (isTouch && added.length && added.every((id) => files.find((f) => f.id === id).ext === "img"))
    log("That came in as a JPEG. For the best results open the RAW file: tap Open photos…, then Choose File (Browse) and find the RAW in Files.");
  if (added.length) select(added[0]);
}
function showFiles() {
  $("clear-all").hidden = !files.length;
  $("list").innerHTML = files.length ? "" : '<p class="hint" style="margin:0 8px">No photos open yet.</p>';
  for (const f of files) {
    const row = document.createElement("div");
    row.className = "item" + (f.id === current ? " on" : "") + (edits[f.id] ? " edited" : "");
    row.dataset.id = f.id;
    row.innerHTML = `<span class="dot" title="Edited"></span><canvas class="thumb" aria-hidden="true"></canvas><button class="name" title="${esc(f.name)}">${esc(f.name)}</button><button class="x" title="Close" aria-label="Close ${esc(f.name)}">×</button>`;
    row.querySelector(".name").onclick = () => select(f.id);
    row.querySelector(".x").onclick = () => closeFile(f.id);
    row.querySelector(".thumb").onclick = () => select(f.id);
    $("list").appendChild(row);
    drawThumb(f.id);
  }
  queueThumbs();
}

// ---- thumbnails -------------------------------------------------------------------
// Each open photo gets a tiny render of its converted look. They are made one at a
// time in the background from the same half-size decode the preview uses, and the
// photo being edited updates its thumbnail shortly after the sliders stop.
const thumbData = {};             // id -> {rgba, w, h}
const staleThumbs = new Set();
let thumbBusy = false;
const waits = {};                 // how long a thumbnail has waited for the preview's decode
function drawThumb(id) {
  const t = thumbData[id], row = [...document.querySelectorAll("#list .item")].find((el) => el.dataset.id === id);
  if (!t || !row) return;
  const c = row.querySelector(".thumb");
  c.width = t.w; c.height = t.h;
  c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(t.rgba), t.w, t.h), 0, 0);
  c.classList.add("on");
}
function settingsOf(id) {
  return id === current ? settingsFrom(values) : (edits[id] || { preset: store.get("aero-last-preset", DEFAULT_PRESET) });
}
function queueThumbs(ids) {
  for (const f of files) if (!thumbData[f.id]) staleThumbs.add(f.id);
  for (const id of ids || []) staleThumbs.add(id);
  if (!thumbBusy) thumbWorker();
}
async function thumbWorker() {
  thumbBusy = true;
  while (staleThumbs.size) {
    // the photo on screen first, then the others in list order
    const id = staleThumbs.has(current) ? current : files.find((f) => staleThumbs.has(f.id))?.id;
    if (!id) { staleThumbs.clear(); break; }
    staleThumbs.delete(id);
    const f = files.find((x) => x.id === id); if (!f) continue;
    if (busyExport) { staleThumbs.add(id); await new Promise((r) => setTimeout(r, 1500)); continue; }
    try {
      const settings = settingsOf(id), preset = presetData(settings.preset), cfg = configFor(preset, settings);
      const key = wbKey(f, cfg.raw_wb);
      if (!(await ask({ type: "has", key })).thumb) {
        // the preview decodes the photo on screen; others wait until the preview is idle
        if ((id === current && (waits[id] = (waits[id] || 0) + 1) < 60) || inFlight) { staleThumbs.add(id); await new Promise((r) => setTimeout(r, 300)); continue; }
        const d = await decode(f, cfg.raw_wb, true);
        await ask({ type: "load", key, ...d }, [d.kind === "raw" ? d.codes.buffer : d.rgba.buffer]);
      }
      const r = await ask({ type: "thumb", key, preset, settings });
      if (files.some((x) => x.id === id)) { thumbData[id] = { rgba: r.rgba, w: r.w, h: r.h }; drawThumb(id); }
    } catch (e) { /* a photo that can't be decoded just keeps an empty thumbnail */ }
  }
  thumbBusy = false;
}
let thumbTimer = null;
function refreshCurrentThumb() { clearTimeout(thumbTimer); const id = current; thumbTimer = setTimeout(() => id && queueThumbs([id]), 250); }
function closeFile(id) {
  files = files.filter((f) => f.id !== id); delete thumbData[id];
  engine.postMessage({ type: "forget", prefix: id + "|" });
  if (current === id) current = null;
  showFiles();
  if (!current && files.length) select(files[0].id);
  if (!current) emptyView();
}
function emptyView() {
  $("view").classList.remove("on"); $("welcome").style.display = ""; $("main").classList.add("empty"); $("badge").textContent = "";
  loadSettings(null);   // no photo: show the preset's own values
  enablePhotoControls(false);
}
// Sliders and per-photo buttons only make sense with a photo open.
function enablePhotoControls(on) {
  for (const [, key] of SLIDERS) $("s-" + key).disabled = !on;
  for (const id of ["reset", "copy", "exp-one", "exp-all"]) $(id).disabled = !on || (busyExport && id.startsWith("exp"));
  $("paste").disabled = $("paste-all").disabled = !on || !clipboard;
}
function select(id) {
  current = id;
  enablePhotoControls(true);
  document.querySelectorAll("#list .item").forEach((el) => el.classList.toggle("on", el.dataset.id === id));
  loadSettings(edits[id]);
  render();
  showInfo();
}
$("clear-all").onclick = () => { for (const f of files) { engine.postMessage({ type: "forget", prefix: f.id + "|" }); delete thumbData[f.id]; } files = []; staleThumbs.clear(); current = null; showFiles(); emptyView(); };

const pick = () => $("file-in").click();
$("pick").onclick = pick; $("pick2").onclick = pick;
$("file-in").onchange = (e) => { addFiles([...e.target.files]); e.target.value = ""; };
if (!isTouch && "webkitdirectory" in $("dir-in")) { $("pick-dir").style.display = ""; $("pick-dir").onclick = () => $("dir-in").click(); }
$("dir-in").onchange = (e) => { addFiles([...e.target.files].sort((a, b) => a.name.localeCompare(b.name))); e.target.value = ""; };
if (isTouch) { $("open-hint").textContent = "On a phone, tap Choose File (or Browse) to pick RAW files from Files or iCloud Drive. The Photos library may hand over a JPEG instead of the RAW."; }
else $("file-in").accept = [...RAW_EXTS, ...IMG_EXTS].map((e) => "." + e).join(",");

// drag and drop anywhere
let dragDepth = 0;
addEventListener("dragenter", (e) => { if (e.dataTransfer?.types?.includes("Files")) { dragDepth++; $("main").classList.add("drag"); e.preventDefault(); } });
addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("main").classList.remove("drag"); } });
addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", async (e) => {
  e.preventDefault(); dragDepth = 0; $("main").classList.remove("drag");
  const items = [...(e.dataTransfer?.items || [])], out = [];
  const walk = async (entry) => {
    if (!entry) return;
    if (entry.isFile) out.push(await new Promise((res, rej) => entry.file(res, rej)));
    else if (entry.isDirectory) {
      const rd = entry.createReader();
      for (;;) { const batch = await new Promise((res, rej) => rd.readEntries(res, rej)); if (!batch.length) break; for (const b of batch) await walk(b); }
    }
  };
  if (items.length && items[0].webkitGetAsEntry) { for (const entry of items.map((i) => i.webkitGetAsEntry())) await walk(entry); }
  else out.push(...(e.dataTransfer?.files || []));
  addFiles(out.sort((a, b) => a.name.localeCompare(b.name)));
});

// ---- before / after ------------------------------------------------------------------
function setBefore(on) { if (showBefore !== on) { showBefore = on; render(); } }
document.addEventListener("keydown", (e) => { if (e.key === "\\" && !e.repeat && e.target.type !== "text") setBefore(true); });
document.addEventListener("keyup", (e) => { if (e.key === "\\") setBefore(false); });
$("view").addEventListener("pointerdown", () => { if (!picking) setBefore(true); });
addEventListener("pointerup", () => setBefore(false));
addEventListener("pointercancel", () => setBefore(false));
$("view").addEventListener("contextmenu", (e) => e.preventDefault());

$("preset").addEventListener("change", () => { store.set("aero-last-preset", $("preset").value); presetNote(); applyPreset($("preset").value); changed(); });
$("reset").addEventListener("click", () => {
  if (current) { delete edits[current]; store.set("aero-edits", edits); markEdited(); }
  loadSettings(null); render();
  if (current) log(`Reset ${nameOf(current)} to the ${presetLabel($("preset").value)} preset.`);
});

// ---- copy / paste ---------------------------------------------------------------------
function doCopy() {
  if (!current) return;
  clipboard = JSON.parse(JSON.stringify(settingsFrom(values)));
  $("paste").disabled = $("paste-all").disabled = false;
  log(`Copied settings from ${nameOf(current)}.`);
}
function doPaste() {
  if (!current || !clipboard) return;
  edits[current] = JSON.parse(JSON.stringify(clipboard)); store.set("aero-edits", edits); markEdited();
  loadSettings(edits[current]); render();
  log(`Pasted settings onto ${nameOf(current)}.`);
}
function doPasteAll() {
  if (!clipboard) return;
  for (const f of files) edits[f.id] = JSON.parse(JSON.stringify(clipboard));
  store.set("aero-edits", edits); markEdited();
  if (current) { loadSettings(edits[current]); render(); }
  queueThumbs(files.map((f) => f.id));
  log(`Pasted settings onto all ${files.length} open photos.`);
}
const nameOf = (id) => files.find((f) => f.id === id)?.name || "";
$("copy").addEventListener("click", doCopy);
$("paste").addEventListener("click", doPaste);
$("paste-all").addEventListener("click", doPasteAll);
document.addEventListener("keydown", (e) => {
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.target.type === "text") return;
  const k = e.key.toLowerCase();
  if (k === "c") { e.preventDefault(); doCopy(); }
  if (k === "v") { e.preventDefault(); doPaste(); }
});

// ---- my presets ------------------------------------------------------------------------
const slugify = (s) => s.trim().replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") || "my_look";
// Studio.save_preset: the base preset's data with this photo's slider values
function presetFromValues(label) {
  const s = settingsFrom(values), base = presetData(s.preset), cfg = configFor(base, s);
  const data = JSON.parse(JSON.stringify(base));
  delete data.label;
  for (const k of BASIC_KEYS) data[k] = cfg[k];
  data.look = cfg.look;
  if (Object.values(cfg.calib).some((v) => v)) data.calib = cfg.calib; else delete data.calib;
  if (cfg.mono) data.mono = cfg.mono;
  data._notes = `Saved from Aerochrome Studio on ${new Date().toISOString().slice(0, 16).replace("T", " ")}, based on ${s.preset.replace(/^user:/, "")}.`;
  return { ...data, label };
}
$("save").addEventListener("click", () => {
  const label = $("pname").value.trim();
  if (!label) { $("pname").focus(); $("pname").placeholder = "Type a name first"; return; }
  const key = "user:" + slugify(label);
  userPresets[key] = presetFromValues(label);
  store.set("aero-presets", userPresets);
  fillPresets(key); presetDefaults = { ...values }; changed();
  log(`Saved preset "${label}". It's in the Preset menu under My presets.`);
});
$("del-preset").addEventListener("click", () => {
  const k = $("preset").value; if (!userPresets[k]) return;
  const label = userPresets[k].label; delete userPresets[k]; store.set("aero-presets", userPresets);
  fillPresets(DEFAULT_PRESET); applyPreset(DEFAULT_PRESET); changed();
  log(`Deleted preset "${label}".`);
});
$("share-preset").addEventListener("click", () => {
  const label = $("pname").value.trim() || presetLabel($("preset").value);
  const data = presetFromValues(label);
  const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
  deliver([{ name: slugify(label) + ".json", blob }], "preset");
});
$("load-preset").addEventListener("click", () => $("preset-in").click());
$("preset-in").addEventListener("change", async (e) => {
  const file = e.target.files[0]; e.target.value = ""; if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!["subtract", "infrachrome"].includes(data.method)) throw new Error("not an Aerochrome preset");
    const label = data.label || stem(file.name).replace(/_/g, " ");
    const key = "user:" + slugify(label);
    userPresets[key] = { ...data, label }; store.set("aero-presets", userPresets);
    fillPresets(key); applyPreset(key); changed();
    log(`Loaded preset "${label}".`);
  } catch (err) { log("Couldn't load that preset: " + err.message); }
});

// ---- export -------------------------------------------------------------------------------
const canPickFolder = "showDirectoryPicker" in window && !isTouch;
const canShareFiles = isTouch && navigator.canShare && navigator.canShare({ files: [new File([""], "a.jpg", { type: "image/jpeg" })] });
let readyToSave = [];
let busyExport = false;

function destHint() {
  if (canShareFiles) $("dest-hint").textContent = "When the export is done, tap Save to put the photos in Photos (TIFFs go to Files).";
  else if (canPickFolder && $("dest").value === "folder") $("dest-hint").textContent = dirHandle ? `Saving into the folder "${dirHandle.name}".` : "You'll be asked which folder when you export.";
  else $("dest-hint").textContent = "Files are saved to your browser's download folder, named like DSC01234_aero.jpg.";
}
if (canPickFolder) { $("dest-wrap").style.display = ""; $("dest").value = store.get("aero-dest", "downloads"); }
$("dest").addEventListener("change", () => { store.set("aero-dest", $("dest").value); if ($("dest").value !== "folder") dirHandle = null; destHint(); });
$("quick").checked = store.get("aero-quick", false); $("tiff").checked = store.get("aero-tiff", false);
$("quick").addEventListener("change", () => { store.set("aero-quick", $("quick").checked); $("tiff").disabled = $("quick").checked; });
$("tiff").addEventListener("change", () => store.set("aero-tiff", $("tiff").checked));
$("tiff").disabled = $("quick").checked;

async function uniqueName(dir, name) {
  const s = stem(name), e = name.slice(s.length);
  for (let n = 1; ; n++) {
    const cand = n === 1 ? name : `${s}-${n}${e}`;
    try { await dir.getFileHandle(cand); } catch (err) { return cand; }
  }
}
async function deliver(outs, kind) {
  if (kind !== "preset" && dirHandle) {
    for (const o of outs) {
      const fh = await dirHandle.getFileHandle(await uniqueName(dirHandle, o.name), { create: true });
      const w = await fh.createWritable(); await w.write(o.blob); await w.close();
    }
    return;
  }
  if (canShareFiles && kind !== "preset") { readyToSave.push(...outs); return; }
  for (const o of outs) {
    const a = document.createElement("a"); a.href = URL.createObjectURL(o.blob); a.download = o.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    await new Promise((r) => setTimeout(r, 400));   // browsers drop downloads fired too quickly
  }
}
function showSaveButton() {
  const b = $("saveout");
  if (!readyToSave.length) { b.style.display = "none"; return; }
  const n = readyToSave.length;
  b.textContent = `Save ${n} file${n > 1 ? "s" : ""}`;
  b.style.display = "block";
}
$("saveout").addEventListener("click", async () => {
  const fl = readyToSave.map((o) => new File([o.blob], o.name, { type: o.blob.type }));
  try { await navigator.share({ files: fl }); readyToSave = []; showSaveButton(); log("Saved."); }
  catch (e) { if (e.name !== "AbortError") log("Couldn't open the Save sheet: " + e.message); }
});

async function exportRun(ids) {
  if (busyExport || !ids.length) return;
  if (canPickFolder && $("dest").value === "folder" && !dirHandle) {
    try { dirHandle = await showDirectoryPicker({ mode: "readwrite", id: "aero-export" }); destHint(); }
    catch (e) { return; }
  }
  busyExport = true; readyToSave = []; showSaveButton();
  $("exp-one").disabled = $("exp-all").disabled = true;
  const prog = $("prog"); prog.style.display = "block"; prog.max = ids.length; prog.value = 0;
  const quick = $("quick").checked, formats = quick ? ["jpg"] : ($("tiff").checked ? ["jpg", "tif"] : ["jpg"]);
  const lines = []; let failed = 0;
  const say = (t) => log(`Exporting ${Math.min(lines.length + 1, ids.length)}/${ids.length}…\n${lines.join("\n")}${t ? "\n" + t : ""}`);
  for (let i = 0; i < ids.length; i++) {
    const f = files.find((x) => x.id === ids[i]); if (!f) continue;
    const settings = f.id === current ? settingsFrom(values) : (edits[f.id] || { preset: store.get("aero-last-preset", DEFAULT_PRESET) });
    const preset = presetData(settings.preset), cfg = configFor(preset, settings);
    try {
      say(`${f.name}: reading the RAW…`);
      const d = await decode(f, cfg.raw_wb, quick);
      const buf = d.kind === "raw" ? d.codes.buffer : d.rgba.buffer;
      const r = await ask({ type: "export", ...d, preset, settings, formats }, [buf], (p) => {
        prog.value = i + (p.stage === "jpeg" ? 0.9 : p.frac * 0.85);
        say(`${f.name}: ${p.stage === "jpeg" ? "saving JPEG…" : "converting…"}`);
      });
      const outs = r.files.map((o) => ({ name: `${stem(f.name)}_aero.${o.ext}`, blob: new Blob([o.bytes], { type: o.type }) }));
      await deliver(outs, "photo");
      lines.push(`ok   ${f.name} → ${outs.map((o) => o.name).join(", ")}`);
    } catch (e) {
      failed++;
      const mem = /memory|allocation|RangeError/i.test(String(e && e.message)) ? " (not enough memory: try Quick half-size JPEGs)" : "";
      lines.push(`FAIL ${f.name}: ${e.message}${mem}`);
    }
    prog.value = i + 1;
  }
  const where = dirHandle ? `Saved in "${dirHandle.name}".` : canShareFiles ? "Tap Save below to keep them." : "Saved to your downloads.";
  log(`Exported ${ids.length - failed} of ${ids.length}.\n${lines.join("\n")}\n${failed ? `${failed} failed. ` : ""}${ids.length - failed ? where : ""}`);
  showSaveButton();
  $("exp-one").disabled = $("exp-all").disabled = false; busyExport = false;
}
$("exp-one").addEventListener("click", () => current && exportRun([current]));
$("exp-all").addEventListener("click", () => exportRun(files.map((f) => f.id)));

function log(t) { const l = $("log"); l.style.display = "block"; l.textContent = t; l.scrollTop = l.scrollHeight; }

// ---- install as an app / offline ------------------------------------------------------------
let installEvt = null;
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; $("install").style.display = "block"; });
$("install").addEventListener("click", async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $("install").style.display = "none"; });
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  // When a new version of the app installs itself, switch to it: straight away if
  // no photos are open, otherwise offer a reload so nobody loses their place.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController) return;
    if (!files.length) location.reload();
    else log("A new version of Aerochrome Studio is ready. Reload the page to use it (your settings are kept).");
  });
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((reg) => reg.update()).catch(() => {});
}

$("hie-filter").innerHTML = Object.entries(HIE_FILTERS).map(([k, f]) => `<option value="${k}">${esc(f.label)}</option>`).join("") + '<option value="custom" disabled>Custom mix</option>';
$("hie-filter").addEventListener("change", () => {
  const f = HIE_FILTERS[$("hie-filter").value]; if (!f) return;
  setValue("mono.red", f.red); setValue("mono.green", f.green); changed();
});

// ---- start ------------------------------------------------------------------------------------
buildSliders();
fillPresets(store.get("aero-last-preset", DEFAULT_PRESET));
loadSettings(null);
destHint();
showFiles();
enablePhotoControls(false);
// tests and power users: expose a tiny handle
window.aeroStudio = { addFiles, exportRun, get files() { return files; }, get current() { return current; } };
