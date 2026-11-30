# Ice Halo Image Stitching

**English** · [中文](README.zh-CN.md)

Stitch several photos of one ice-halo display into a single sky panorama, using the halos themselves as the anchor.

**Try it online: <https://galliumboride.github.io/Ice-Halo-Image-Stitching/>**

The whole tool is one HTML file. You can also download [`dist/IceHaloImageStitching.html`](dist/IceHaloImageStitching.html) and double-click it. It runs offline in any current browser, and your photos never leave your computer.

![Aligning a photo: the photo stays put, the guide lines are dragged onto the halos](docs/screenshot-align.png)
![Panorama view of three placed photos](docs/screenshot-panorama.png)

## Why halos

Ordinary panorama software matches clouds and landmarks between photos. A halo display has neither: the sky is featureless, the clouds drift, and over a few minutes the sun moves too.

But halos stay fixed relative to the sun. If the theoretical halo lines sit exactly on the halos in a photo, that pins down where the photo points relative to the sun. Do it for each photo and they all land in the same sun-fixed sky, with no feature matching at all.

## How to use it

1. **Guide lines.** Tick the ones you can see in your photos: circular halos (any radii), parhelia, parhelic circle, horizon, and computed arcs such as tangent, circumzenithal, supralateral and Parry arcs.
2. **Sun elevation.** Set it by hand, or let the tool compute it from a photo's time and GPS position.
3. **Align each photo.** The photo stays put in the middle; you drag the guide lines onto its halos, then press **Place on the sky**. The next photo starts from where this one was. If the sun is in the photo, **Click the sun** does half the job in one click.
4. **Panorama.** Choose the lens and direction of the final picture (fisheye, rectilinear, stereographic or a whole-sky map). Erase anything you do not want from a photo.
5. **Export.** You get the image and a plain-language description of its lens parameters.

| While aligning | |
|---|---|
| Drag | move the guide lines |
| Right-drag | rotate them about the centre |
| Shift + wheel | scale them (changes the field of view) |
| Wheel | zoom in to check details; changes nothing |
| Arrow keys, `[` `]`, `−` `=` | fine nudges |
| Hold Q | hide the guide lines to compare |
| S, Enter | click the sun, place on the sky |

## What makes it exact

- **A photo is a camera.** Each photo is described by a lens model, a field of view and a direction (azimuth from the sun, elevation, rotation). While you align, the view *is* that camera, so the photo is shown undistorted and nothing is approximated.
- **The photo cannot be dragged, on purpose.** Sliding a photo sideways is not the same as turning the camera. For a 65° photo, sliding it 5° off centre already puts its edges 1.7° off; 20° off centre gives 7.7°. Moving the guide lines instead means you are turning the camera, which is exact.
- **Halo arcs come from the light-point engine** of [Light-Point Halo Tracer](https://github.com/GalliumBoride/Light-Point-Trace), unchanged. They are checked here against closed-form results: the circumzenithal arc's elevation, the point where the tangent arc touches the 22° halo, and the parhelion position all agree to four decimals.
- **Preview and export use the same shader**, so the exported image is what you saw.

## Features

- Lens models for photos: rectilinear, and equidistant, equal-area, stereographic and orthographic fisheye. The starting field of view is read from the photo's 35 mm-equivalent focal length; the 22° halo then calibrates it.
- Sun elevation from the photo's time and GPS (NOAA solar position, with refraction).
- Guide lines: circular halos of any radius, parhelia, 120° parhelia, anthelion, subsun, parhelic and subparhelic circles, horizon, elevation circles, azimuth lines; tangent/circumscribed, circumzenithal, circumhorizontal, supralateral, infralateral, Parry, Lowitz, Wegener and subhelic arcs; plus any custom light path.
- Blending: feathered or overwrite. Exposure matching compares brightness only where photos overlap, so the photo with the sun in it is not wrongly darkened.
- Per-photo brightness, stacking order and an erase/restore brush.
- Export up to 8192 px (PNG or JPEG), optionally with the guide lines drawn in.
- **The exported description** says in words what projection the panorama uses, where the sun, zenith and horizon are in pixels, how to measure an angle on it, which values to enter in a halo simulator to match it, and how each photo was placed.
- Save and reopen a project. Alignments are also remembered in the browser: add the same photos again and they snap back into place.
- English and Chinese.

## Build

```
npm install
npm run build      # src/ → dist/IceHaloImageStitching.html and docs/index.html
npm test           # geometry, sun position and halo-arc checks
npm run serve      # optional local preview
```

`tools/steps-flow.mjs` drives the built page in headless Chrome through the whole workflow with three synthetic photos whose true cameras are known.

## Notes

- Photos larger than 4096 px on the long side are scaled down for the GPU.
- Lens distortion beyond the ideal lens formula is not modelled. Phone and most camera JPEGs are already corrected.
- All photos share one sun elevation. For a set shot over many minutes, use the middle of the interval.

This is the web version of the Image Fitter stitching tool from the author's desktop simulator.

MIT License.
