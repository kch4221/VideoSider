# Eye-Care Wallpapers (Tracked Defaults + Local Custom Overrides)

This directory contains VideoSider's Bilibili eye-care watercolor wallpapers and supports local custom overrides without dirtying Git:

## Tracked Default Wallpapers
- `eyecare-green-default.jpg` — 1344×756 progressive 4:4:4 JPEG, original green forest cartoon-animal watercolor illustration (sky `#E2F0E1`).
- `eyecare-cream-default.jpg` — 1344×756 progressive 4:4:4 JPEG, original buttercream meadow cartoon-animal watercolor illustration (sky `#F8F2DC`).

## Local Custom Override (Gitignored)
- All other image files in this directory (`*.jpg`, `*.jpeg`, `*.png`, `*.webp`, including `eyecare-green.jpg` and `eyecare-cream.jpg`) are gitignored.
- To override either default locally without committing custom images, place your own `eyecare-green.jpg` and/or `eyecare-cream.jpg` in this directory and run `./scripts/build-extension.sh`.
- At build time, `extension/scripts/build.mjs` (via `extension/scripts/wallpaperResolver.mjs`) resolves each slot with priority:
  1. Local override (`eyecare-green.jpg` / `eyecare-cream.jpg`)
  2. Tracked original default (`eyecare-green-default.jpg` / `eyecare-cream-default.jpg`)
  3. Omitted (graceful solid-theme fallback)
- The winning file is copied to `extension/dist/wallpapers/eyecare-green.jpg` / `eyecare-cream.jpg` (keeping runtime extension URLs unchanged), and build-time defines select matching top-sky backdrop colors for seamless 16:10 display (`#E2F0E1` / `#F8F2DC` for defaults; `#E0EEDC` / `#F4EFD2` for local overrides).

## Missing-Image Safety
- Deleting all wallpaper files (both overrides and defaults) still builds and runs with zero errors: unavailable illustration presets are omitted from `extension/dist/manifest.json` (`web_accessible_resources`) and hidden in UI pickers, and saved illustration presets resolve silently to their built-in solid eye-care equivalents (`green-solid` / `cream-solid`).
