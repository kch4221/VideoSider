# Optional Local Eye-Care Wallpapers

Optional local Bilibili eye-care wallpaper images (`eyecare-green.jpg` and `eyecare-cream.jpg`) are gitignored and intentionally omitted from version control.

- At build time, `extension/scripts/build.mjs` inspects this directory and bundles only the wallpaper files that exist into `extension/dist/wallpapers/`, updating `extension/dist/manifest.json` (`web_accessible_resources`) accordingly.
- When either or both images are absent, VideoSider builds and runs with zero errors, hides unavailable illustration presets in UI pickers, and silently resolves any saved illustration preset to its built-in solid eye-care equivalent (`green-solid` / `cream-solid`).
- To enable local custom wallpapers, place `eyecare-green.jpg` and/or `eyecare-cream.jpg` in this directory and re-run `./scripts/build-extension.sh`.
