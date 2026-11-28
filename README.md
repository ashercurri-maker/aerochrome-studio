# Aerochrome Studio

**Turn full-spectrum infrared photos into Kodak Aerochrome style false colour, right in your browser.** You get red foliage and deep blue skies with no software to install. It's free.

**Open it:** https://ashercurri-maker.github.io/aerochrome-studio/

- **Private.** Your photos never leave your computer or phone. Everything runs in the browser, and nothing is uploaded.
- **RAW files.** It reads Sony ARW, DNG, Canon CR2/CR3, Nikon NEF, Fuji RAF, Olympus ORF, Panasonic RW2 and more, plus JPEG and PNG.
- **Simple sliders.** Each slider is a look, not a channel-mixer number:
  - White balance: temperature and tint
  - Foliage: red ↔ pink
  - Sky and water: blue ↔ teal, and blue intensity
  - Skin: tone, and a fix for a green cast
  - Exposure, highlights, contrast and saturation
- **No halos.** Every adjustment works inside the colour conversion itself rather than through hue masks, so you never get halos around leaves.
- **Presets.** One colour preset for each filter setup (triple bandpass and yellow filter), plus a Kodak HIE style black & white infrared preset for each. The B&W presets let you pick the lens filter you'd have used with HIE: #87, #29, #25 red, orange or yellow. You can save your own looks and share them as files.
- **Per-photo settings,** with copy and paste between photos.
- **Export.** Full-size JPEGs, plus an optional 16-bit TIFF for further editing.
- **Works offline and installs as an app.**
  - Chrome or Edge on a computer: click *Install* in the address bar.
  - Safari on a Mac: *File › Add to Dock*.
  - iPhone: *Share › Add to Home Screen*.

## The colour shifts
Kodak Aerochrome was a colour infrared film. Each of its three layers recorded a different band of light and printed as a different colour. With the yellow filter it was shot through, blue light was blocked:

| Light recorded | Shows up as |
|---|---|
| Infrared | Red |
| Red | Green |
| Green | Blue |

That swap gives the familiar look:
- **Foliage turns red to magenta.** Healthy leaves and grass reflect a lot of infrared.
- **Red things turn yellow.** Red flowers, brick and clothing reflect red and infrared, which print as green plus red, so they come out yellow.
- **Green things that don't reflect infrared turn blue or purple.** Green paint, plastic and cars are examples.
- **Skies and water stay blue,** and **skin goes pale and waxy.**

Aerochrome Studio rebuilds those three layers from a full-spectrum digital capture and maps them the same way.

## Which preset should I use?
| Your camera setup | Preset |
|---|---|
| Full-spectrum camera + Tiffen #12 yellow + MidOpt triple bandpass | *Triple bandpass* |
| Full-spectrum camera + Tiffen #12 or #15 yellow only (set a custom white balance on foliage) | *Yellow filter* (still being tuned) |
| Either setup, for black & white infrared | *Kodak HIE B&W* for your setup |

With the yellow-only setup, adding a UV filter alongside the yellow filter can give cleaner colour separation.

## On iPhone
Tap **Open photos…**, then **Choose File** to pick RAW files from Files or iCloud Drive. The Photos library may give the page a JPEG instead of the RAW. When an export finishes, tap **Save** to put the results in Photos.

## For developers
It's a static site with no build step. Serve the folder with any web server, for example `python3 -m http.server`. Opening `index.html` straight from disk won't work.
- `aero.js`: the conversion.
- `engine.js`: a worker that renders previews and exports.
- `app.js`: the interface.
- `vendor/libraw`: LibRaw compiled to WebAssembly.

The conversion is a port of the original Python tool and is tested against it pixel by pixel. After changing any file, bump `VERSION` in `sw.js` so installed copies pick up the update.

MIT licence. See [LICENSE](LICENSE), including the third-party notices.
