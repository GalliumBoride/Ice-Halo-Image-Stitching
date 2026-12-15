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

A **Tutorial** (top bar) walks through all of this with three sample photos; it opens by itself on the first visit.

1. **Guide lines.** Tick the ones you can see in your photos: circular halos (any radii), parhelia, parhelic circle, horizon, and computed arcs such as tangent, circumzenithal, supralateral and Parry arcs.
2. **Sun elevation.** Set it by hand, let the tool compute it from a photo's time and GPS position, or drag it into place while aligning the first photo.
3. **Align each photo.** The photo stays put in the middle; you drag the guide lines onto its halos, then press **Place on the sky**. The sun elevation then locks, and the next photo starts from where this one was. If the sun is in the photo, **Click the sun** does half the job in one click. A placed photo is locked; **Adjust this photo** unlocks it.
4. **Panorama.** Choose the lens and direction of the final picture (fisheye, rectilinear, stereographic or a whole-sky map). Erase anything you do not want from a photo.
5. **Export.** You get the image and a plain-language description of its lens parameters.

| While aligning | |
|---|---|
| Drag | move the guide lines. Before the sun elevation is locked, dragging up and down changes the sun elevation instead |
| Left + right drag | move the guide lines |
| Right-drag | rotate them about the centre |
| Left button + wheel | scale them quickly (changes the field of view); Shift + wheel scales finely |
| Wheel | zoom in to check details; changes nothing |
| Arrow keys, `[` `]`, `−` `=` | fine nudges |
| Hold Q | hide the guide lines to compare |
| S, Enter | click the sun, place on the sky |

In the panorama view the wheel also zooms in (the export frame stays as it is) and left button + wheel changes the field of view; Space + drag or the middle button pans a zoomed picture. The − / + buttons at the top right zoom in both views, and the number between them (or 0) fits the window again.

Dragging moves in one of two ways (switch at the top right of the picture): **Sky** changes only azimuth and elevation, so the horizon never tilts; **Screen** turns about the picture's own axes and keeps the grabbed point exactly under the pointer.

### On a phone or tablet

Touch screens are detected automatically, and the buttons, hints, help and tutorial switch to touch wording.

| Touch | |
|---|---|
| One finger | move the guide lines; before the sun elevation is locked, up and down changes the sun elevation |
| Two fingers | move the guide lines freely |
| Pinch | scale the guide lines (changes the field of view) |
| Twist | rotate the guide lines |
| Guides / Zoom switch | with Zoom, one finger pans and a pinch zooms in on the photo or the panorama; nothing changes |
| Panorama | one finger turns the view, two fingers move it, pinch changes the field of view, twist rotates |

On a phone the align buttons sit in a bar under the picture, and Video frames, Open / Save project and the language are in the ⋯ menu. Add `#touch` or `#mouse` to the address to force either set of wording.

## What makes it exact

- **A photo is a camera.** Each photo is described by a lens model, a field of view and a direction (azimuth from the sun, elevation, rotation). While you align, the view *is* that camera, so the photo is shown undistorted and nothing is approximated.
- **The photo cannot be dragged, on purpose.** Sliding a photo sideways is not the same as turning the camera. For a 65° photo, sliding it 5° off centre already puts its edges 1.7° off; 20° off centre gives 7.7°. Moving the guide lines instead means you are turning the camera, which is exact.
- **Halo arcs come from the light-point engine** of [Light-Point Halo Tracer](https://github.com/GalliumBoride/Light-Point-Trace), unchanged, run the same way that tool runs it: the caustic together with the lines that join it to the exact end points, so an arc does not break into pieces. They are checked here against closed-form results: the circumzenithal arc's elevation, the point where the tangent arc touches the 22° halo, and the parhelion position all agree to four decimals.
- **No waiting for the slow arcs.** Arcs from crystals with two free angles (tangent, lateral, Lowitz, Wegener, subhelic, Tricker) take the engine 0.3–3 s each in a browser. They are computed in advance with that engine for every 0.1° of sun elevation from −10° to 90° and stored in the page (about 0.5 MB), so they appear at once. On a 0.1° step the stored line is the engine's within 0.045°; between steps the page interpolates, then, once the sun stays put, has the engine compute the exact line in the background and swaps it in a few seconds later. Plate and Parry arcs take a few milliseconds and are always computed live.
- **Preview and export use the same shader**, so the exported image is what you saw.

## Features

- Lens models for photos: rectilinear, and equidistant, equal-area, stereographic and orthographic fisheye. The starting field of view is read from the photo's 35 mm-equivalent focal length; the 22° halo then calibrates it. The field of view can be read and typed along the long or the short edge (converted through the lens formula). The scale is not tied to the frame or its resolution: a fisheye whose round image is smaller than the frame (say a 16:9 all-sky video frame where the circle only fills the height) is set by its short edge or scaled freely, and an edge that reaches past the image circle is marked as such.
- Sun elevation from the photo's time and GPS (NOAA solar position, with refraction).
- Guide lines: circular halos of any radius, parhelia, 120° parhelia, anthelion, subsun, subparhelia, 120° subparhelia, parhelic and subparhelic circles, horizon, elevation circles, azimuth lines; tangent/circumscribed, circumzenithal, circumhorizontal, supralateral, infralateral, Parry and Lowitz arcs; the helic, subhelic and subanthelic arcs, the Wegener and Tricker anthelic arcs and the four Tape arcs (ray paths 1-4, 1-5, 4-1, 5-1 in Parry crystals); plus any custom light path. Paths whose whole set of orientations collapses onto one curve (subhelic, Tricker) are drawn as that curve, up to its exact end points. An arc that cannot form at the current sun elevation is marked.
- **Video frames**: cut a halo video into stills (every N seconds, over a chosen range) and add them straight to the stitching, or save them to a folder (a .zip download where the browser cannot write folders).
- **Video: fully automatic** (on by default): add the frames of a halo video and nothing has to be fitted by hand. The page works out four things by itself, in this order:
  1. **Field of view**, from how the picture turns: two frames only line up over their whole overlap when the lens is right (`src/vid/calib.js`). If the camera comes back to where it has been, "it must close" corrects the field of view further. **The 22° halo then checks it as a ruler**: in every frame that shows the sun, the halo's inner edge is measured in 24 directions and has to lie on a circle 21.7° from a centre fitted per frame (`ringLens` in `src/vid/anchor.js`); no frame matching is involved. If the two differ by less than 1 % the motion value is kept; if they differ by more, the halo wins. The motion value is good to 0.2 % when all goes well, but in hand-held video it is often 2 % off and was 8 % off in one test clip, which is enough to make the halos on either side of the sun land in different places; the halo is steady (the same clip sampled two ways: 1.0836 and 1.0832, where motion gave 1.078 and 1.097), but "the inner edge is at 21.7°" is itself only good to about 0.5 %.
  2. **How the camera turned** from frame to frame (as before, see "How" below).
  3. **The sun**: first the round blown-out spot that all frames agree on. When there is more than one (street lights, reflections off windows or snow, lens ghosts), **each candidate is unwrapped around itself on the already-stitched sky** (across = direction around it, down = angle from it) and, like a halo recogniser, the inner edges of the 22° and 46° halos are checked: in how many of 24 directions the edge falls on one circle round it of about 21.7° (46°: about 45.4°). On five real videos the sun gets 10–24, parhelia, reflections and random sky points 0–8; at least 9 and a clear lead decide it, otherwise the brightest is kept (`sunCandidates`, `haloScore`, `pickSuns` in `pilot.js`). Two candidates that find the same ring (the sun and a ghost beside it) count as one, and the one nearer the ring's centre is kept. On the synthetic sky a decoy spot bigger than the sun and seen in more frames is told apart by its halo; going by brightness alone picks the decoy and puts the whole shot 37° off. The chosen sun is then moved to the centre of the 22° ring, because the spot itself is pulled off by thin cloud and lens flare. After that **each frame is held to its own halo**: its inner-edge points must lie on the circle around the sun when the camera directions are solved again (`ringUnary`, and the `unary` terms in `src/vid/graph.js`). Frame matching alone only knows how one frame turned relative to another, and the error it gathers along the way shows first where it is easiest to see: as a doubled halo next to the sun. How far a frame turned about the sun still comes from the matching.
  4. **The zenith and the sun elevation**: from the parhelic circle (the circle through the sun around the zenith) when there is one, checked against the left–right symmetry of the halos and against "a hand-held camera is roughly level" (`src/vid/anchor.js`).
  - When it is done, a message says what the zenith was taken from and how sure it is. Without a parhelic circle the zenith can be off by a degree or two (symmetry axis) or by several degrees (level camera only); the message says so, and says when two candidates were nearly as good.
  - While it runs, the stage shows what is being measured (`src/app/scanfx.js`): the frame being processed with its sample points and how far each has moved since the other frame of the pair, the blown-out spots that are candidates for the sun, when there is more than one each candidate unwrapped around itself with the 22° and 46° edge points and the radial profile, and the sky map around the sun with the measured points of the 22° ring, the symmetry axis and the parhelic circle. Beside it runs a list of the numbers as they come, and below it a timeline of which frames matched. These are the real intermediate results; nothing is drawn for show. It does not slow the analysis down (same time with it on and off in the test); at the end it takes about three seconds to go through what was found, which Skip ends at once. "Hide details" turns the display off; the result is the same either way.
  - You can always take over: pick a frame, press Adjust alignment, fit it and place it again. The other frames follow, and your lens replaces the automatic one. Or press Cancel while it runs and fit one frame by hand: that is the previous workflow, unchanged.
  - A shot without the sun (the part after a cut, say) cannot be put on the sky automatically. Its frames stay unplaced; fit one of them and that part follows at once.
  - Works for a video shot without zooming, with a rectilinear lens (fisheye video has not been tried), with something in the picture that does not move against the sky: the halos themselves or distant scenery. Stabilised video is fine (the picture is matched, not the gyro data). Logos and captions that stay fixed on the picture are found, ignored, and erased from the frames (the Restore tool brings them back).
  - Accuracy, fully automatic: on a synthetic sky with exactly known cameras (640-px frames) the field of view comes out 0.15 % off, the sun elevation 19.95° for 20°, and the worst frame is 0.12° off after turning 172° (median 0.07°). On a real 28 s broadcast clip (two shots) the field of view is 0.2 % off, the sun elevation 21.35° for 21.30°, and the frames agree with an independent per-frame solution to 0.23° (median), 0.67° at worst. How well the halos near the sun stack, measured as how far each frame's own 22° ring sits from the ring of all frames together (median / 90 % / worst): three phone clips went from 0.26° / 0.39° / 0.79°, 0.45° / 1.13° / 2.45° and 0.45° / 1.13° / 1.77° to 0.16° / 0.26° / 0.41°, 0.25° / 0.73° / 2.58° and 0.19° / 0.38° / 0.81° with the halo used as described above (the broadcast clip was at 0.06° before and after); the parhelia, which take no part in any of it, tightened as well. Four more clips from phones and a drone (720p–1080p, 19–37 s) were all placed, in 17–39 s each, with the guide lines on the halos; one of them (vertical, buildings close by, no clear parhelic circle) was reported as uncertain. Nearby objects (trees, people, buildings) show parallax and will not line up; the sky does.
  - Accuracy, one hand-fitted frame: 0.13° at worst on the synthetic sky (median 0.05°); on the broadcast clip 0.14° (median), 0.3° at worst within a shot.
  - How: between the frames to stitch, smaller frames about 0.25 s apart are taken (640 px). Each pair of frames differs by a rotation only, found by maximising the correlation of band-passed brightness and red/blue ratio (`src/vid/register.js`). Neighbouring frames move too little to be trusted on their own (anything fixed on the picture pulls the result towards "no motion"), so the main constraints are direct matches between frames 0.18 and 0.36 of the field of view apart, plus frames that see the same part of the sky again much later; all of them are solved together (`src/vid/graph.js`, `src/vid/pilot.js`). Takes 15–40 s for a 20–40 s video.
- Blending: feathered or overwrite. Exposure matching compares brightness only where photos overlap, so the photo with the sun in it is not wrongly darkened. White-balance matching does the same for the colour cast (red, green and blue separately), for video frames and phone photos shot with automatic white balance.
- Per-photo brightness, stacking order and an erase/restore brush.
- Export up to 8192 px (PNG or JPEG), optionally with the guide lines drawn in.
- **Image processing** (left panel, bottom), for faint halos, as the HaloCam site does it after IceHaloStacker (`src/app/proc.js`, shaders in `src/app/gl.js`): **USM** (unsharp mask, the picture + amount × (picture − its blur); default 500 %, radius 2° of sky), then **B−R** (blue minus red, one grey picture). The B−R weights are either fitted to the sky part by part (Sky-Color Regression, Ayatsuka 2024; windows of ±40° of sky; the default, because fixed weights turn the blue sky of most cameras white) or IceHaloStacker's fixed ones (red −170 %, green +50 %, blue +200 %). It changes what is shown, in both views, and the export, not the photos. The radius and the windows are in degrees of sky, so the screen and the export look the same; the blur and the fit are worked out on a small copy of the whole picture first, so the tiles of a large export join without seams. Checked pixel by pixel against the HaloCam site's own Python (`stackwork.py`) on the same export: USM median difference 1.9 of 255 (correlation 0.998), B−R with fixed weights 1.9 (0.993). With the fitted weights the difference is larger (median 11), almost all from one deliberate change: the blur here leaves out the empty parts of the panorama, where the HaloCam code blurs the black outside its lens circle in and gets a bright rim that then enters the fit.
- **The exported description** says in words what projection the panorama uses, where the sun, zenith and horizon are in pixels, how to measure an angle on it, which values to enter in a halo simulator to match it, and how each photo was placed.
- Save and reopen a project. Alignments are also remembered in the browser: add the same photos again and they snap back into place.
- English and Chinese. Chinese opens by default for visitors whose browser is set to Chinese or whose time zone is in China; a language chosen by hand is remembered.

## Build

```
npm install
npm run build      # src/ → dist/IceHaloImageStitching.html and docs/index.html
npm test           # geometry, sun position, halo-arc checks (incl. no broken arcs) and video stitching (fully automatic and from one hand-fitted frame) on a synthetic sky
npm run bake       # recompute the stored arcs with the engine (several minutes; only after changing the engine or the presets)
npm run test:baked # stored arcs vs. the engine at random sun elevations
npm run serve      # optional local preview
```

`tools/steps-flow.mjs`, `tools/steps-v2.mjs` and `tools/steps-phone.mjs` (390 × 844 with real touch events) drive the built page in headless Chrome (`node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-v2.mjs`): the whole workflow with three synthetic photos whose true cameras are known, every drag and wheel gesture, video frames and the full tutorial. `tools/steps-video-auto.mjs` runs the fully automatic video stitching in the page on a real video of your own (`VIDEO=<path> node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-video-auto.mjs`; with `TRUTH=<json>` it compares every frame with known camera directions, and `CANCEL=1` tests cancelling and fitting one frame by hand); `tools/steps-fx.mjs` (same `VIDEO=`) takes a screenshot at every stage of the display described above and can time the run with and without it (`SHOTS=0`, `NOFX=1`); `BIG=1 node tools/test-vid.mjs` repeats the synthetic-sky check at the 640-px size the page uses. `tools/steps-proc.mjs` checks the image processing on exported pictures (grey output, mid-grey sky, no seams between the tiles of a 6144-px export, settings kept); with `OUT=<folder>` it saves the four exports for the comparison with the HaloCam Python. Add `#fresh,notour` to the page address to start without the saved state or the tutorial (`nofx` also leaves out the analysis display).

## Notes

- Photos larger than 4096 px on the long side are scaled down for the GPU.
- Lens distortion beyond the ideal lens formula is not modelled. Phone and most camera JPEGs are already corrected.
- All photos share one sun elevation. For a set shot over many minutes, use the middle of the interval.

This is the web version of the Image Fitter stitching tool from the author's desktop simulator.

MIT License.
