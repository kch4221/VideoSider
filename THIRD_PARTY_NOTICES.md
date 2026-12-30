# Third-Party Notices

## Live2D Model Assets (`extension/public/live2d/gemini-neko/`)

- **Upstream source**: [`iswhater/gemini-neko-live2d`](https://github.com/iswhater/gemini-neko-live2d)
- **Original artwork**: **ZipZipPipe**
- **License**: **CC BY-NC-SA 4.0** (Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International) — https://creativecommons.org/licenses/by-nc-sa/4.0/
- **Modifications**: Texture layers were converted and optimized to local RGBA WebP assets for Chrome MV3 extension bundling. These assets are for personal, non-commercial use only under the terms of CC BY-NC-SA 4.0; please preserve original author attribution and ShareAlike requirements when redistributing derivatives.

## Optional Local Wallpapers (`extension/public/wallpapers/`)

- Local eye-care wallpaper images (`eyecare-green.jpg` and `eyecare-cream.jpg`) are gitignored and **not** distributed in this repository.
- The extension detects available local wallpapers at build time and automatically falls back to built-in solid eye-care themes (`green-solid` / `cream-solid`) with zero errors when those images are omitted.
