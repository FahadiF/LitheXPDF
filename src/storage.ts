import type { PageRotation, ReadingFilter, RenderMode } from "./types";

export const MAX_TABS = 100;
export const MAX_RECENT_FILES = 10;
export const RECENT_STORAGE_KEY = "lithexpdf.recent";
export const RENDER_MODE_STORAGE_KEY = "lithexpdf.renderMode.v3";
export const RENDER_QUALITY_STORAGE_KEY = "lithexpdf.renderQuality.v1";
export const DEFAULT_PDF_STARTUP_PROMPT_KEY = "lithexpdf.defaultPdfStartupPrompt.v1";
export const DEFAULT_PDF_FIRST_RUN_SEEN_KEY = "lithexpdf.defaultPdfFirstRunSeen.v1";
export const SESSION_RESTORE_KEY = "lithexpdf.sessionRestore.v1";
export const SESSION_TABS_KEY = "lithexpdf.sessionTabs.v1";
export const READING_FILTER_KEY = "lithexpdf.readingFilter.v1";
export const AUTO_UPDATE_CHECK_KEY = "lithexpdf.autoUpdateCheck.v1";
export const SKIPPED_UPDATE_VERSION_KEY = "lithexpdf.skippedUpdateVersion.v1";

export interface SavedSession {
  tabs: Array<{ path: string; pageIndex: number; zoom: number; rotation: number }>;
  activeTabPath: string | undefined;
}

export function normalizeLocalPath(path: string): string {
  return path.toLowerCase().replaceAll("/", "\\");
}

export function normalizeRotation(value: number): PageRotation {
  const normalized = ((Math.round(value / 90) * 90) % 360 + 360) % 360;
  return normalized as PageRotation;
}

export function clampZoom(value: number): number {
  return Number.isFinite(value) ? Math.max(0.25, Math.min(4, value)) : 1;
}

export function readRenderMode(): RenderMode {
  try {
    const value = globalThis.localStorage?.getItem(RENDER_MODE_STORAGE_KEY);
    return value === "current" || value === "nearby" || value === "balanced" || value === "maximum"
      ? value
      : "balanced";
  } catch {
    return "balanced";
  }
}

export function readHighQualityRendering(): boolean {
  try {
    const value = globalThis.localStorage?.getItem(RENDER_QUALITY_STORAGE_KEY);
    return value === null || value === undefined ? true : value !== "false";
  } catch {
    return true;
  }
}

export function readRecentPaths(): string[] {
  try {
    const value: unknown = JSON.parse(globalThis.localStorage?.getItem(RECENT_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value
      .filter((path): path is string => typeof path === "string" && path.length > 0)
      .slice(0, MAX_RECENT_FILES);
  } catch {
    return [];
  }
}

export function readSessionRestoreEnabled(): boolean {
  try {
    const v = globalThis.localStorage?.getItem(SESSION_RESTORE_KEY);
    return v === null || v === "true";
  } catch {
    return true;
  }
}

export function readReadingFilter(): ReadingFilter {
  try {
    const v = globalThis.localStorage?.getItem(READING_FILTER_KEY);
    return v === "dark" || v === "sepia" ? v : "normal";
  } catch {
    return "normal";
  }
}

export function readAutoUpdateEnabled(): boolean {
  try {
    const v = globalThis.localStorage?.getItem(AUTO_UPDATE_CHECK_KEY);
    return v === null || v === "true";
  } catch {
    return true;
  }
}

export function readSkippedUpdateVersion(): string | null {
  try {
    return globalThis.localStorage?.getItem(SKIPPED_UPDATE_VERSION_KEY) ?? null;
  } catch {
    return null;
  }
}

export function readSavedSession(): SavedSession {
  try {
    const raw = globalThis.localStorage?.getItem(SESSION_TABS_KEY);
    if (!raw) return { tabs: [], activeTabPath: undefined };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as Record<string, unknown>).tabs)) {
      return { tabs: [], activeTabPath: undefined };
    }
    const p = parsed as Record<string, unknown>;
    const tabs = (p.tabs as unknown[])
      .filter((t): t is SavedSession["tabs"][number] => {
        if (!t || typeof t !== "object") return false;
        const tab = t as Record<string, unknown>;
        return typeof tab.path === "string" && tab.path.length > 0;
      })
      .slice(0, MAX_TABS);
    const activeTabPath = typeof p.activeTabPath === "string" ? p.activeTabPath : undefined;
    return { tabs, activeTabPath };
  } catch {
    return { tabs: [], activeTabPath: undefined };
  }
}
