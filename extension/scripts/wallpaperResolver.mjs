import { existsSync } from 'fs';
import { resolve } from 'path';

export const WALLPAPER_SLOTS = [
  {
    presetId: 'green-cartoon',
    outputFilename: 'eyecare-green.jpg',
    overrideFilename: 'eyecare-green.jpg',
    defaultFilename: 'eyecare-green-default.jpg',
  },
  {
    presetId: 'cream-cartoon',
    outputFilename: 'eyecare-cream.jpg',
    overrideFilename: 'eyecare-cream.jpg',
    defaultFilename: 'eyecare-cream-default.jpg',
  },
];

/**
 * Resolves each eye-care cartoon wallpaper slot at build time using priority:
 * 1. Local gitignored override (`eyecare-green.jpg` / `eyecare-cream.jpg`)
 * 2. Tracked original default (`eyecare-green-default.jpg` / `eyecare-cream-default.jpg`)
 * 3. Omitted (graceful solid eye-care fallback, zero build error)
 */
export function resolveBundledWallpapers(wallpapersDir, fileExists = existsSync) {
  const resolved = [];
  for (const slot of WALLPAPER_SLOTS) {
    const overridePath = resolve(wallpapersDir, slot.overrideFilename);
    if (fileExists(overridePath)) {
      resolved.push({
        presetId: slot.presetId,
        sourceKind: 'override',
        sourceFilename: slot.overrideFilename,
        sourcePath: overridePath,
        outputFilename: slot.outputFilename,
      });
      continue;
    }

    const defaultPath = resolve(wallpapersDir, slot.defaultFilename);
    if (fileExists(defaultPath)) {
      resolved.push({
        presetId: slot.presetId,
        sourceKind: 'default',
        sourceFilename: slot.defaultFilename,
        sourcePath: defaultPath,
        outputFilename: slot.outputFilename,
      });
    }
  }
  return resolved;
}

export function buildWallpaperDefines(resolvedWallpapers) {
  const availableWallpaperPresets = resolvedWallpapers.map((w) => w.presetId);
  const wallpaperSourceMap = Object.fromEntries(
    resolvedWallpapers.map((w) => [w.presetId, w.sourceKind])
  );
  return {
    availableWallpaperPresets,
    wallpaperSourceMap,
    define: {
      __AVAILABLE_WALLPAPER_PRESETS__: JSON.stringify(availableWallpaperPresets),
      __BUNDLED_WALLPAPER_SOURCES__: JSON.stringify(wallpaperSourceMap),
    },
  };
}
