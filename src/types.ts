import type { InvokeArgs } from "@tauri-apps/api/core";
import type { BookmarkStore } from "./bookmarks";

export type RenderMode = "current" | "nearby" | "balanced" | "maximum";
export type PageRotation = 0 | 90 | 180 | 270;
export type PageImageFormat = "png" | "jpg" | "pdf";
export type PrintScope = "currentPage" | "allPages" | "range";
export type ReadingFilter = "normal" | "dark" | "sepia";
export type SidebarTab = "thumbnails" | "outline" | "bookmarks";

export interface ReaderTab {
  id: string;
  path: string;
  name: string;
  pageIndex: number;
  zoom: number;
  rotation: PageRotation;
  scrollTop: number;
  scrollLeft: number;
  password?: string;
}

export interface TextSpan {
  t: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SearchRect {
  matchIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OutlineItem {
  depth: number;
  pageIndex: number | null;
  title: string;
}

export interface PageLink {
  kind: "page" | "uri";
  x: number;
  y: number;
  w: number;
  h: number;
  targetPage?: number;
  uri?: string;
}

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_notes: string;
  release_url: string;
  asset_name: string | null;
  asset_download_url: string | null;
  arch: string;
}

export interface LocalRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OpenPdfResult {
  document_id: string;
  generation: number;
  page_count: number;
  page_width_points: number;
  page_height_points: number;
}

export interface RenderIdentity {
  documentId: string;
  generation: number;
  pageIndex: number;
  tabId?: Uint8Array;
}

export interface ParsedPage {
  requestId: bigint;
  width: number;
  height: number;
  png: Uint8Array;
}

export interface TextSearchMatch {
  page_index: number;
  text: string;
}

export interface TextSearchResponse {
  matches: TextSearchMatch[];
  truncated: boolean;
}

export interface ReaderBridge {
  pickPdf(): Promise<string | string[] | null>;
  invoke<T>(command: string, args?: InvokeArgs): Promise<T>;
  isDesktop?: boolean;
  createObjectURL?(blob: Blob): string;
  revokeObjectURL?(url: string): void;
  bookmarks?: BookmarkStore;
  savePageImage?(
    format: PageImageFormat,
    pageNumber: number,
    data: ArrayBuffer,
    documentName?: string,
  ): Promise<boolean>;
}
