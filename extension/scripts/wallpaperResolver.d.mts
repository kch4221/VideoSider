export type WallpaperPresetId = 'green-cartoon' | 'cream-cartoon';
export type WallpaperSourceKind = 'override' | 'default';

export interface WallpaperSlotConfig {
  presetId: WallpaperPresetId;
  outputFilename: string;
  overrideFilename: string;
  defaultFilename: string;
}

export interface ResolvedWallpaperEntry {
  presetId: WallpaperPresetId;
  sourceKind: WallpaperSourceKind;
  sourceFilename: string;
  sourcePath: string;
  outputFilename: string;
}

export interface WallpaperDefinesResult {
  availableWallpaperPresets: WallpaperPresetId[];
  wallpaperSourceMap: Partial<Record<WallpaperPresetId, WallpaperSourceKind>>;
  define: {
    __AVAILABLE_WALLPAPER_PRESETS__: string;
    __BUNDLED_WALLPAPER_SOURCES__: string;
  };
}

export declare const WALLPAPER_SLOTS: readonly WallpaperSlotConfig[];

export declare function resolveBundledWallpapers(
  wallpapersDir: string,
  fileExists?: (path: string) => boolean
): ResolvedWallpaperEntry[];

export declare function buildWallpaperDefines(
  resolvedWallpapers: readonly ResolvedWallpaperEntry[]
): WallpaperDefinesResult;
