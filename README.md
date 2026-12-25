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

**Compare a single photo.** After alignment, choose **Photo + guides** at the top right. The tool decodes the original at full resolution, draws the selected guides using the photo’s own lens and orientation, and saves a PNG. You can skip sky placement. Zoom, pan, masks and processing leave the underlying image unchanged. Step 5 also offers this option for the selected photo.

**Diffuse and subanthelic arcs.** Under **More guide lines**, select Greenler or Tränkle. With horizontal columns, `315673` and `3157` trace their respective total internal reflection boundaries. With Parry orientation, `3157` defaults to the full subanthelic preset, including `3145`, `3157` and their mirrors. Turn off completion to see just the requested branch. Visibility depends on sun elevation. Inputs such as `3-1-5-7` also work. Separate face numbers for pyramid paths.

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
- **Panorama preview and export use the same shader**. With B−R enabled, you can also export a color panorama while keeping the current preview settings.

## Features

- Lens models for photos: rectilinear, and equidistant, equal-area, stereographic and orthographic fisheye. The starting field of view is read from the photo's 35 mm-equivalent focal length; the 22° halo then calibrates it. The field of view can be read and typed along the long or the short edge (converted through the lens formula). The scale is not tied to the frame or its resolution: a fisheye whose round image is smaller than the frame (say a 16:9 all-sky video frame where the circle only fills the height) is set by its short edge or scaled freely, and an edge that reaches past the image circle is marked as such.
- Sun elevation from the photo's time and GPS (NOAA solar position, with refraction).
- Guide lines: circular halos of any radius, parhelia, 120° parhelia, anthelion, subsun, subparhelia, 120° subparhelia, parhelic and subparhelic circles, horizon, elevation circles, azimuth lines; tangent/circumscribed, circumzenithal, circumhorizontal, supralateral, infralateral, Parry and Lowitz arcs; the helic, subhelic and subanthelic arcs, the Wegener and Tricker anthelic arcs and the four Tape arcs (ray paths 1-4, 1-5, 4-1, 5-1 in Parry crystals); plus any custom light path. Paths whose whole set of orientations collapses onto one curve (subhelic, Tricker) are drawn as that curve, up to its exact end points. An arc that cannot form at the current sun elevation is marked.
- **Video frames**: cut a halo video into stills (every N seconds, over a chosen range) and add them straight to the stitching, or save them to a folder (a .zip download where the browser cannot write folders).
- **Video: fully automatic** (on by default): add the frames of a halo video and nothing has to be fitted by hand. The page works out four things by itself, in this order:
  1. **Estimate the field of view.** The page estimates the lens from camera motion (`src/vid/calib.js`) and checks it against the 22° halo. It samples the inner edge in 24 directions, fitting a centre in each frame with an expected edge radius of about 21.7°. When the motion estimate is uncertain and the halo is hard to find, it tries other scales and checks any promising fit again in a narrower window. Overlap at the end of a turn can further refine the scale.
  2. **Track the camera.** During a fast pan, consistent motion on either side of a poor match gives the image matcher a new starting point. The page checks overlap, motion and matches across several frames to distinguish a continuous pan from a cut. If a portrait video breaks up repeatedly, it can retry with less weight on nearby objects at the bottom of the frame.
  3. **Locate the sun.** A brightness percentile keeps isolated bright pixels from hiding a dimmer solar disk. When several spots compete, the page checks for the 22° and 46° halos around each one. A clear winner with at least nine matching directions on the 22° halo takes priority. Otherwise the size and persistence of the bright spots decide. The page refines the solar centre, rejects edges inconsistent with the ring in each frame and solves the camera directions again (`src/vid/anchor.js`, `src/vid/pilot.js`).
  4. **Find the zenith and solar elevation.** The page looks for continuous arcs of the parhelic circle with contrast on both sides. It checks the result against the symmetry of the halos and the assumption of a roughly level camera. Where the arc is visible across several source frames, its constant elevation helps refine each camera direction. The panorama retains these per-frame corrections (`src/vid/parhelic.js`, `src/vid/graph.js`).
  - If the sun is near the edge, a bright sundog can be mistaken for it. The program checks for a recurring upper tangent arc apex about 22° above the sun and a sundog at the same elevation. It uses these landmarks only when they identify a unique candidate.
  - Without a reliable parhelic circle, the program fits the shapes of tangent or circumscribed arcs, supralateral and infralateral arcs, and circumzenithal and circumhorizontal arcs to the measured sky (`src/vid/arcfit.js`). It checks both wings, the background on either side, and competing fits. A short bright band near the horizon needs additional evidence to be overruled. A circular halo alone cannot fix the vertical. Weak or ambiguous arcs leave the previous estimate in place. The result message identifies the method. Lock a known solar elevation before importing a video to keep it fixed.
  - The analysis view shows which pixels and sun candidates were checked and how the sequence fits together. For a zenith derived from halo arcs, the final sky map and sample frames show the fitted curves. Each count gives the matched and visible samples for one arc. The parhelic circle appears when it supplied the reference. **Skip** ends the replay. **Hide details** hides the analysis without changing the result.
  - To help alignment, choose **Adjust** and place one or two frames on the sky. The other frames in an automatic group follow the new estimate. You can also start with automatic alignment off, place a frame, then click **Auto-stitch** above the thumbnails. Tracking images are retained for this step. Manual orientations carry extra weight. A placement that conflicts with reliable sky measurements or several other marks gets less weight. Choose **Check mark** to inspect the difference. A single mark with no independent reference sets the absolute orientation.
  - **Change video** opens the file picker even after a clip is loaded. You can also drop a new clip on the preview. Existing frames stay in the project. Each video has its own tracking group.
  - A shot without the sun (the part after a cut, say) cannot be put on the sky automatically. Its frames stay unplaced; fit one of them and that part follows at once.
  - **Still photos** also support **Auto-stitch** after one or two manual placements. Import overlapping photos in capture order in one batch. Use the same dimensions, projection and focal length. If metadata is missing, check that the zoom stayed fixed. The program matches adjacent and alternate photos in both directions without assuming a continuous camera pan.
  - Works for a video shot without zooming, with a rectilinear lens (fisheye video has not been tried), with something in the picture that does not move against the sky: the halos themselves or distant scenery. Stabilised video is fine (the picture is matched, not the gyro data). Logos and captions that stay fixed on the picture are found, ignored, and erased from the frames (the Restore tool brings them back).
  - In the 640-pixel synthetic test (`BIG=1 node tools/test-vid.mjs`), the camera turns 172°. Orientation errors across the 44 frames have a median of about 0.10° and a maximum of about 0.16°. The 24 frames after a cut have no sun and stay available for manual alignment. In real footage, parallax can cause double images of nearby trees, buildings and people. Check the halo edges and the seam where a turn closes even when every frame has been placed.
  - Accuracy, one hand-fitted frame: 0.13° at worst on the synthetic sky (median 0.05°); on the broadcast clip 0.14° (median), 0.3° at worst within a shot.
  - Tracking uses small images about 640 pixels on the long side, usually 0.25 s apart and down to about 0.125 s apart on short clips. Your chosen interval still determines the photos in the panorama. Matching uses band-passed brightness and red/blue ratio (`src/vid/register.js`). The solver combines neighbouring frames, longer matches and views of the same sky later in the clip.
  - The program also checks neighbouring frames with a pixel shift when a third frame is available. Agreement increases the weight of the existing match. If both rotations look plausible, the solver reduces its weight. A new rotation can replace the original only when it fits both image comparisons better and agrees more closely with the overall camera path.
  - When a recognised halo arc appears in several frames, the program measures how far its bright band sits from the same arc in other frames. It corrects motion across the arc and leaves motion along it to frame matching. About a third of the arc sample positions are reserved for checking the result. The program rolls back a shot if those points fail to improve enough, other reliable matches deteriorate too much or any frame turns by more than 1.5°. A well located shot with a clear parhelic circle across most frames keeps its original poses.
  - If tracking breaks, the program estimates a pixel shift, refines it as a camera rotation and checks the result against a third frame. Only verified matches become weak constraints. A shot that still has no sun or connection to a located shot needs a manual anchor.
  - For consecutive breaks, a second pass uses a wider filter to track faint colour bands. It checks the reverse motion, fine detail and frames on both sides. If closing a loop produces an implausible turn along the circumzenithal arc, a separate fit redistributes only the azimuth change between two fixed endpoints. It must improve both adjacent and skipped-frame matches. The absolute bearing of a smooth arc can still be uncertain.
  - **Field of view and fast pans** is optional. For a fixed rectilinear lens you can enter the angle across the long edge of the actual video, in degrees. Leave it blank to calibrate automatically. For fast pans, denser tracking halves the target time step within the 480-frame budget. It leaves the selected photos unchanged. Changing zoom during a shot is unsupported.
- Blending: feathered or overwrite. Exposure matching compares brightness only where photos overlap, so the photo with the sun in it is not wrongly darkened. White-balance matching does the same for the colour cast (red, green and blue separately), for video frames and phone photos shot with automatic white balance.
- Per-photo brightness, stacking order and an erase/restore brush.
- Panorama export supports a long edge of up to 8192 px (PNG or JPEG), optionally with guides. Photo + guides uses the original dimensions within browser canvas and memory limits.
- **Image processing** (left panel, bottom), for faint halos, as the HaloCam site does it after IceHaloStacker (`src/app/proc.js`, shaders in `src/app/gl.js`): **USM** (unsharp mask, the picture + amount × (picture − its blur); default 500 %, radius 2° of sky), then **B−R** (blue minus red, one grey picture). The B−R weights are either fitted to the sky part by part (Sky-Color Regression, Ayatsuka 2024; windows of ±40° of sky; the default, because fixed weights turn the blue sky of most cameras white) or IceHaloStacker's fixed ones (red −170 %, green +50 %, blue +200 %). It changes what is shown, in both views, and the export, not the photos. The radius and the windows are in degrees of sky, so the screen and the export look the same; the blur and the fit are worked out on a small copy of the whole picture first, so the tiles of a large export join without seams. Checked pixel by pixel against the HaloCam site's own Python (`stackwork.py`) on the same export: USM median difference 1.9 of 255 (correlation 0.998), B−R with fixed weights 1.9 (0.993). With the fitted weights the difference is larger (median 11), almost all from one deliberate change: the blur here leaves out the empty parts of the panorama, where the HaloCam code blurs the black outside its lens circle in and gets a bright rim that then enters the fit.
- **The exported description** says in words what projection the panorama uses, where the sun, zenith and horizon are in pixels, how to measure an angle on it, which values to enter in a halo simulator to match it, and how each photo was placed.
- Save and reopen a project. Alignments are also remembered in the browser: add the same photos again and they snap back into place.
- English and Chinese. Chinese opens by default for visitors whose browser is set to Chinese or whose time zone is in China; a language chosen by hand is remembered.

## Review an alignment in a project file

After automatic alignment, select a frame and choose **Adjust**. For example, enable the upper tangent and circumzenith arcs and enter “Both arcs clear, no parhelic circle visible” in the optional **Observation** field in step 3. Place the frame, wait for alignment to finish and choose **Save project**. The JSON contains both the automatic estimate and your correction. Observations have no effect on alignment.

| What to check | Project JSON (version 2) |
|---|---|
| Guides | `photos[].placement.guides` captures the selected radii, guide IDs, elevation and azimuth values, arcs and custom paths at manual placement. Check `shown` for overlay visibility and the arc status for availability. `analysis.selectedGuides` reflects the selection at save time. `observation` records what you saw. |
| Source frame | Match `photos[].frame.videoId` to `videos[].id` for the filename, dimensions, duration and `selection` settings. `index` counts selected frames from zero, independent of layer order. `timeSec` is the requested time. `mediaTimeSec` is the browser-reported frame timestamp in seconds or `null` if unavailable. |
| Placement | `placement.method` is `manual`, `anchor`, `propagated`, `auto`, `unplaced` or `restored` for older placements of unknown origin. `anchorTrackingIndices` and `frame.trackingIndex` refer to the same video's `tracking.timesSec`, which includes intermediate tracking frames. |
| Manual alignment | `placement.manualPose` preserves the original placement. `placement.fit` records the reference, weight, outlier flag and angle `residualDeg` between the mark and the fitted pose. A new sky fit can appear in `videos[].reanalysis` alongside the original `automatic`. |
| Reconnected frames | Entries with `method: "window"` in `registration.pixelOffsets[]` include two-sided checks when available. `sweep` records any trial redistribution, its acceptance and the scores before and after it. `stepDeg` is the relative rotation at the break. `skip` compares frames two tracking steps apart. These scores measure image agreement, not absolute accuracy. |
| Position and correction | `az/el/roll` are sun-relative azimuth, elevation and image rotation in degrees. For placed frames, `sky` gives focal length in original pixels, horizontal and vertical fields of view, camera axes, corner directions clockwise from top left and pixel positions of the sun and zenith. Out-of-frame points and invalid directions are `null`. When available, compare `autoPose` with the final camera and read the angular change in `sky.rotationFromAutoDeg`. |
| Zenith without a parhelic circle | Match `frame.autoComponent` to `videos[].automatic.shots[].component`. Check `zenith.how.rho` (`parhelic`, `arcs`, `mirror` or `level`), `how.h`, `confidence` and `detail.arcFit`. Check `accepted` before using a candidate. `arcs` lists the matched templates and sample counts. `rival` is the strongest other score divided by the best score. `sunPick.landmarks` identifies the bright spots used to distinguish the sun from a sundog. Shots without a located sun have null `sun` and `zenith`. |
| Tracking breaks | `selection.fixedFovDeg` and `denseTracking` record the import options. In `registration.pixelOffsets[]`, `a` and `b` index the tracking frames. `dx` and `dy` give the initial shift from A to B in tracking pixels, positive right and down. `corr` measures the initial match. For accepted links, `check` is the third frame and `cross` its brightness correlation. Use the saved poses for the final spherical placement. `cutsAfter` lists unresolved breaks. After a manual lens refit, `registration` and `frame.component` refer to the latest solve. `automatic.registration` keeps the original result. |
| Relative tracking | Each entry in `registration.pixelChecks[]` gives the proposed `action` (`keep`, `agree`, `ambiguous` or `replace`), weight multiplier and whether the change was `applied`. Where available, `deltaDeg` measures the disagreement between rotations and `cross` / `pixelCross` score the two candidates on the third frame. |
| Arc alignment | `automatic.shots[].balance` records acceptance or the reason for retaining a shot. `beforeDeg` / `afterDeg` are mean absolute offsets on the reserved arc observations for the original and trial solutions. They measure consistency across frames. Absolute pointing accuracy requires a separate reference. Accepted trials list each tracking frame in `frames[]` with its index `k`, rotation change `movedDeg` and number of arc samples used `arcPoints`. |

Older projects still open. The file contains filenames, notes, settings and any erase masks. Keep the source media separately. To resume, open the project and add photos with the same names and dimensions, or extract frames from the original video with the same range, interval, filename prefix, format and automatic alignment setting.

## Build

```
npm install
npm run build      # src/ → dist/IceHaloImageStitching.html and docs/index.html
npm test           # geometry, sun position, arcs, project format and stitching on a synthetic sky
node tools/cdp.mjs dist/IceHaloImageStitching.html tools/steps-project.mjs  # headless Chrome, project save and reopen, frame extraction and manual correction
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
