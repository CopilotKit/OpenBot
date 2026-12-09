# OpenBot Desktop icons

The app icon is the design's, from Figma: OpenBot (MASTER), section "App Icon" (`8185:29696`),
frame "OpenBot Icon (Light)" (`8185:30684`). It is the orb on a white rounded square, drawn on
Apple's 1024px app icon template. Two masters here are the source of every other file:

| File | What it is |
| --- | --- |
| `icon.png` | The frame as the design draws it: the rounded square across the whole 1024×1024 canvas, transparent outside it. |
| `orb.png` | The frame's orb layer alone, transparent around it, the orb 960px across in the middle of 1024×1024 as the earlier master had it. |

[`generate.ts`](generate.ts) writes the rest with the locked `tauri icon`, which does every
resampling:

| File | From | Used by |
| --- | --- | --- |
| `32x32.png`, `128x128.png`, `128x128@2x.png` | `icon.png` | Linux packages (`bundle.icon`) |
| `icon.ico` (16, 24, 32, 48, 64, 256) | `icon.png` | Windows, the installer and uninstaller |
| `icon.icns` | `icon.png` scaled to 824×824, 100px in from each edge of 1024 | macOS |
| `tray.png` (64×64) | `orb.png` | The tray on every platform (`src/tray.rs`) |

`app/scripts/web-icons.ts` draws the web app's favicon and home-screen icons from `orb.png`.

## Why two shapes

macOS shows an app icon as a rounded square 824px across, with 100px clear around it on the
1024px canvas, and the system icons in the Dock are drawn that way. `tauri icon` copies its
source into the `.icns` as it is, so a full-canvas `.icns` would be about a quarter bigger than
its neighbours in the Dock. `generate.ts` adds the margin first. It adds no shadow, because the
design draws none.

Windows and Linux add no shape and no margin of their own, so `icon.ico` and the PNGs keep the
whole canvas, and the mark stays as large as it can at 16 and 32 pixels.

[`../../scripts/app-icons.test.ts`](../../scripts/app-icons.test.ts) holds the files to both.

## Making them again

When the design changes:

1. Export `8185:30684` at 1× as a PNG and save it as `icon.png`. Its "Grid" and "App Icon Shape"
   layers stay hidden. The frame clips everything to the rounded square, and the corners must
   come out transparent.
2. Export the frame's orb (the `Orb` instance in "4 – Layer") alone, scale it to 960px, and
   center it on a transparent 1024×1024 canvas as `orb.png`.
3. From the repository root, after `bun install` there and in `desktop/`, run:

   ```sh
   bun desktop/src-tauri/icons/generate.ts
   bun app/scripts/web-icons.ts
   ```

   `tauri icon` writes the `.icns` chunks in a different order on each run, so the file's bytes
   change even when its images don't.

The masters in this commit were put together from the frame's layers as Figma's Dev Mode serves
them. These are the background gradient (#ffffff to #ececec), the orb image with its glow, and
the "Specular Highlights" rim, clipped to the template's shape. Rendered in Chromium, the result
differs from Figma's own render of the frame by 0.7 of 255 on average. The differences are only
on anti-aliased edges.

## Not here yet

The design also draws a Dark and a Clear/Tinted icon, for macOS 26. An `.icns`, an `.ico` or a
PNG has one look, so those need an Icon Composer `.icon` file compiled into the app's
`Assets.car`. Tauri's bundler does that for an `.icon` listed in `bundle.icon`. It needs a newer
`@tauri-apps/cli` than the one locked here, and Xcode 26 on the macOS build machine.

`Square*Logo.png` and `StoreLogo.png` are Windows Store sizes. Nothing builds a Store package,
so they are placeholders, and `generate.ts` leaves them alone.

The menu icons in `menu/` are drawn by `menu/draw.py`.
