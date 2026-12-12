import type { LocalRect, TextSpan } from "./types";

export function coalesceTextSpans(rawSpans: TextSpan[]): TextSpan[] {
  if (rawSpans.length <= 1) return rawSpans;
  const result: TextSpan[] = [];
  let current: TextSpan = { ...rawSpans[0]! };

  for (let i = 1; i < rawSpans.length; i++) {
    const next = rawSpans[i]!;
    const verticalDiff = Math.abs(next.y - current.y);
    const minH = Math.min(current.h, next.h);
    const sameLine = verticalDiff <= minH * 0.35;
    const gap = next.x - (current.x + current.w);

    const isCurrentSpace = current.t === " " || current.t.endsWith(" ");
    const isNextSpace = next.t === " " || next.t.startsWith(" ");
    const isNormalWordGap = gap >= -1.5 && gap <= Math.max(2.0, current.h * 0.22);

    if (sameLine && !isCurrentSpace && !isNextSpace && isNormalWordGap) {
      current.t += next.t;
      current.w = Math.max(current.w, next.x + next.w - current.x);
      current.h = Math.max(current.h, next.h);
    } else {
      if (sameLine && gap > Math.max(2.0, current.h * 0.22) && !isCurrentSpace && !isNextSpace) {
        current.t += " ";
        current.w = Math.max(current.w, next.x - current.x);
      }
      result.push(current);
      current = { ...next };
    }
  }
  result.push(current);
  return result;
}

export function mergeLineRects(clientRects: DOMRect[], slotRect: DOMRect): LocalRect[] {
  if (clientRects.length === 0) return [];
  const raw: LocalRect[] = clientRects
    .map((cr) => ({
      x: cr.left - slotRect.left,
      y: cr.top - slotRect.top,
      w: cr.width,
      h: cr.height,
    }))
    .filter((r) => r.w > 0 && r.h > 0);

  if (raw.length === 0) return [];

  raw.sort((a, b) => {
    const minH = Math.min(a.h, b.h);
    if (Math.abs(a.y - b.y) > minH * 0.4) {
      return a.y - b.y;
    }
    return a.x - b.x;
  });

  const merged: LocalRect[] = [];
  let current: LocalRect = { ...raw[0]! };

  for (let i = 1; i < raw.length; i++) {
    const next = raw[i]!;
    const vOverlap = Math.min(current.y + current.h, next.y + next.h) - Math.max(current.y, next.y);
    const minH = Math.min(current.h, next.h);
    const isSameLine = vOverlap >= minH * 0.4;
    const maxGap = Math.max(20, current.h * 1.6);
    const isHorizontalAdjacent = next.x <= current.x + current.w + maxGap;

    if (isSameLine && isHorizontalAdjacent) {
      const right = Math.max(current.x + current.w, next.x + next.w);
      const top = Math.min(current.y, next.y);
      const bottom = Math.max(current.y + current.h, next.y + next.h);
      current.x = Math.min(current.x, next.x);
      current.y = top;
      current.w = right - current.x;
      current.h = bottom - top;
    } else {
      merged.push(current);
      current = { ...next };
    }
  }
  merged.push(current);
  return merged;
}
