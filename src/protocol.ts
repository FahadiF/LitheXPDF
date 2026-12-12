import type {
  OutlineItem,
  PageLink,
  ParsedPage,
  RenderIdentity,
  SearchRect,
  TextSearchMatch,
  TextSearchResponse,
  TextSpan,
} from "./types";

export const HEADER = 20;
export const IMAGE_MAX = 32 * 1024 * 1024;
export const METADATA_MAX = 4 * 1024;
export const MAX_DIMENSION = 8192;
export const MAX_PIXELS = 8_388_608;
export const MAX_SEARCH_RESULTS = 250;
export const MAX_SEARCH_EXCERPT_BYTES = 128;
export const PROTOCOL_VERSION = 2;
export const PAGE_KIND = 0x8003;
export const MAX_TEXT_LAYER_BYTES = 60 * 1024;
export const MAX_CONTROL_BYTES = 64 * 1024;

export function parseRenderResponse(buffer: ArrayBuffer, expected: RenderIdentity): ParsedPage {
  if (buffer.byteLength < HEADER + 42 || buffer.byteLength > HEADER + IMAGE_MAX + METADATA_MAX) {
    throw new Error("The PDF worker returned an invalid response size.");
  }
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (bytes[0] !== 0x50 || bytes[1] !== 0x44 || bytes[2] !== 0x46 || bytes[3] !== 0x57) {
    throw new Error("The PDF worker response magic bytes are invalid.");
  }
  if (view.getUint16(4, false) !== PROTOCOL_VERSION) {
    throw new Error("Unsupported PDF worker protocol version.");
  }
  if (view.getUint16(6, false) !== PAGE_KIND) {
    throw new Error("Unexpected PDF worker response kind.");
  }
  const requestId = view.getBigUint64(8, false);
  const payloadLength = view.getUint32(16, false);
  if (requestId === 0n || payloadLength < 42 || HEADER + payloadLength !== buffer.byteLength) {
    throw new Error("The PDF worker response length is invalid.");
  }
  if (expected.tabId && !equalBytes(bytes.subarray(20, 36), expected.tabId)) {
    throw new Error("The rendered page belongs to a different document.");
  }
  const generation = view.getBigUint64(36, false);
  const pageIndex = view.getUint32(44, false);
  const width = view.getUint32(48, false);
  const height = view.getUint32(52, false);
  const contentType = view.getUint16(56, false);
  const imageLength = view.getUint32(58, false);
  if (generation !== BigInt(expected.generation) || pageIndex !== expected.pageIndex) {
    throw new Error("The rendered page is stale.");
  }
  if (contentType !== 1 || imageLength === 0 || imageLength > IMAGE_MAX || 42 + imageLength !== payloadLength) {
    throw new Error("The rendered page payload is invalid.");
  }
  if (width === 0 || height === 0 || width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) {
    throw new Error("The rendered page dimensions exceed bounds.");
  }
  const png = bytes.subarray(62, 62 + imageLength);
  if (png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) {
    throw new Error("The PDF worker image is not a PNG.");
  }
  return { requestId, width, height, png };
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function uuidBytes(value: string): Uint8Array {
  const normalized = value.replaceAll("-", "");
  if (!/^[0-9a-f]{32}$/i.test(normalized)) throw new Error("Invalid document identity");
  return Uint8Array.from(normalized.match(/../g)!, (byte) => Number.parseInt(byte, 16));
}

export function validateTextSearchResponse(value: unknown, pageCount: number): TextSearchResponse {
  if (!value || typeof value !== "object") throw new Error("Worker returned malformed search results.");
  const candidate = value as { matches?: unknown; truncated?: unknown };
  if (!Array.isArray(candidate.matches) || typeof candidate.truncated !== "boolean" || candidate.matches.length > MAX_SEARCH_RESULTS) {
    throw new Error("Worker returned malformed search results.");
  }
  const matches: TextSearchMatch[] = candidate.matches.map((entry) => {
    if (!entry || typeof entry !== "object") throw new Error("Worker returned an invalid search result entry.");
    const pageIndex = (entry as { page_index?: unknown }).page_index;
    const text = (entry as { text?: unknown }).text;
    if (
      typeof pageIndex !== "number"
      || !Number.isSafeInteger(pageIndex)
      || pageIndex < 0
      || pageIndex >= pageCount
      || typeof text !== "string"
      || text.length === 0
      || new TextEncoder().encode(text).length > MAX_SEARCH_EXCERPT_BYTES
    ) {
      throw new Error("Worker returned an invalid search result entry.");
    }
    return { page_index: pageIndex, text };
  });
  return { matches, truncated: candidate.truncated };
}

export function parseTextLayerBuffer(buffer: ArrayBuffer): TextSpan[] {
  if (!buffer || buffer.byteLength < 4 || buffer.byteLength > MAX_TEXT_LAYER_BYTES) return [];
  const view = new DataView(buffer);
  const count = view.getUint32(0, false);
  const spans: TextSpan[] = [];
  const decoder = new TextDecoder("utf-8");
  let offset = 4;
  for (let i = 0; i < count; i++) {
    if (offset + 18 > buffer.byteLength) break;
    const x = view.getFloat32(offset, false);
    const y = view.getFloat32(offset + 4, false);
    const w = view.getFloat32(offset + 8, false);
    const h = view.getFloat32(offset + 12, false);
    const textLen = view.getUint16(offset + 16, false);
    offset += 18;
    if (offset + textLen > buffer.byteLength) break;
    const t = decoder.decode(new Uint8Array(buffer, offset, textLen));
    offset += textLen;
    if (Number.isFinite(x) && Number.isFinite(y) && w > 0 && h > 0 && t.length > 0) {
      spans.push({ t, x, y, w, h });
    }
  }
  return spans;
}

export function parseSearchRectsBuffer(buffer: ArrayBuffer): SearchRect[] {
  if (!buffer || buffer.byteLength < 4 || buffer.byteLength > MAX_CONTROL_BYTES) return [];
  const view = new DataView(buffer);
  const count = view.getUint32(0, false);
  const rects: SearchRect[] = [];
  let offset = 4;
  for (let i = 0; i < count; i++) {
    if (offset + 18 > buffer.byteLength) break;
    const matchIndex = view.getUint16(offset, false);
    const x = view.getFloat32(offset + 2, false);
    const y = view.getFloat32(offset + 6, false);
    const w = view.getFloat32(offset + 10, false);
    const h = view.getFloat32(offset + 14, false);
    offset += 18;
    if (Number.isFinite(x) && Number.isFinite(y) && w > 0 && h > 0) {
      rects.push({ matchIndex, x, y, w, h });
    }
  }
  return rects;
}

export function parseOutlineBuffer(buffer: ArrayBuffer): OutlineItem[] {
  if (!buffer || buffer.byteLength < 4 || buffer.byteLength > MAX_CONTROL_BYTES) return [];
  const view = new DataView(buffer);
  const count = view.getUint32(0, false);
  const decoder = new TextDecoder("utf-8");
  const items: OutlineItem[] = [];
  let offset = 4;
  for (let i = 0; i < count; i++) {
    if (offset + 7 > buffer.byteLength) break;
    const depth = view.getUint8(offset);
    const rawPage = view.getInt32(offset + 1, false);
    const titleLen = view.getUint16(offset + 5, false);
    offset += 7;
    if (offset + titleLen > buffer.byteLength) break;
    const title = decoder.decode(new Uint8Array(buffer, offset, titleLen));
    offset += titleLen;
    if (title.length > 0) {
      items.push({ depth, pageIndex: rawPage >= 0 ? rawPage : null, title });
    }
  }
  return items;
}

export function parsePageLinksBuffer(buffer: ArrayBuffer): PageLink[] {
  if (!buffer || buffer.byteLength < 4 || buffer.byteLength > MAX_CONTROL_BYTES) return [];
  const view = new DataView(buffer);
  const count = view.getUint32(0, false);
  const decoder = new TextDecoder("utf-8");
  const links: PageLink[] = [];
  let offset = 4;
  for (let i = 0; i < count; i++) {
    if (offset + 17 > buffer.byteLength) break;
    const kindByte = view.getUint8(offset);
    const x = view.getFloat32(offset + 1, false);
    const y = view.getFloat32(offset + 5, false);
    const w = view.getFloat32(offset + 9, false);
    const h = view.getFloat32(offset + 13, false);
    offset += 17;
    if (kindByte === 1) {
      if (offset + 4 > buffer.byteLength) break;
      const targetPage = view.getUint32(offset, false);
      offset += 4;
      if (Number.isFinite(x) && Number.isFinite(y) && w > 0 && h > 0) {
        links.push({ kind: "page", x, y, w, h, targetPage });
      }
    } else if (kindByte === 2) {
      if (offset + 2 > buffer.byteLength) break;
      const uriLen = view.getUint16(offset, false);
      offset += 2;
      if (offset + uriLen > buffer.byteLength) break;
      const uri = decoder.decode(new Uint8Array(buffer, offset, uriLen));
      offset += uriLen;
      if (Number.isFinite(x) && Number.isFinite(y) && w > 0 && h > 0 && uri.length > 0) {
        links.push({ kind: "uri", x, y, w, h, uri });
      }
    } else {
      break;
    }
  }
  return links;
}

export function targetDimensions(cssWidth: number, pageWidth: number, pageHeight: number): [number, number] {
  const width = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : 1000;
  if (!Number.isFinite(pageWidth) || !Number.isFinite(pageHeight) || pageWidth <= 0 || pageHeight <= 0) {
    throw new Error("The PDF page has invalid dimensions.");
  }
  const ratio = pageHeight / pageWidth;
  const scale = Math.min(1, 8192 / width, 8192 / (width * ratio), Math.sqrt(8_388_608 / (width * width * ratio)));
  return [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(width * ratio * scale))];
}
