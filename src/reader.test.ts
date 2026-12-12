import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  coalesceTextSpans,
  mergeLineRects,
  parseOutlineBuffer,
  parsePageLinksBuffer,
  parseRenderResponse,
  parseSearchRectsBuffer,
  PdfReaderUi,
  type ReaderBridge,
} from "./reader";
import { LocalBookmarkStore, type Bookmark, type BookmarkStore } from "./bookmarks";
import { installThemeToggle } from "./theme";

const stylesheet = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

const id = "00112233445566778899aabbccddeeff";
const tab = Uint8Array.from(id.match(/../g)!.map((x) => Number.parseInt(x, 16)));

function pageFrame(pageIndex = 0, generation = 7, image = [0x89, 0x50, 0x4e, 0x47], documentId = id, width = 640, height = 480): ArrayBuffer {
  const payloadLength = 42 + image.length;
  const buffer = new ArrayBuffer(20 + payloadLength);
  const bytes = new Uint8Array(buffer);
  bytes.set([0x50, 0x44, 0x46, 0x57]);
  const view = new DataView(buffer);
  view.setUint16(4, 2, false); view.setUint16(6, 0x8003, false); view.setBigUint64(8, 19n, false); view.setUint32(16, payloadLength, false);
  bytes.set(documentId === id ? tab : Uint8Array.from(documentId.match(/../g)!.map((x) => Number.parseInt(x, 16))), 20); view.setBigUint64(36, BigInt(generation), false); view.setUint32(44, pageIndex, false);
  view.setUint32(48, width, false); view.setUint32(52, height, false); view.setUint16(56, 1, false); view.setUint32(58, image.length, false);
  bytes.set(image, 62);
  return buffer;
}

describe("bounded render response parsing", () => {
  it("accepts a matching PNG envelope and validates its identity and dimensions", () => {
    const result = parseRenderResponse(pageFrame(), { documentId: id, generation: 7, pageIndex: 0, tabId: tab });
    expect(result.requestId).toBe(19n);
    expect(result.width).toBe(640);
    expect([...result.png]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
  it("keeps the hidden display override in the stylesheet", () => {
    expect(stylesheet).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
  });
  it("uses flex layout for workspace and scales toolbar subtly when maximized", () => {
    expect(stylesheet).toMatch(/\.workspace\s*\{[^}]*display:\s*flex;/s);
    expect(stylesheet).toMatch(/\.viewer\s*\{[^}]*flex:\s*1\s+1\s+auto;/s);
    expect(stylesheet).toMatch(/\.loading-state\s*\{[^}]*display:\s*flex;/s);
    expect(stylesheet).toMatch(/:root\[data-window-maximized="true"\]\s+\.tool-btn\s+svg/);
  });
  it("rejects stale page, wrong tab, bad length, and invalid bitmap bounds", () => {
    expect(() => parseRenderResponse(pageFrame(1), { documentId: id, generation: 7, pageIndex: 0 })).toThrow(/stale/);
    expect(() => parseRenderResponse(pageFrame(), { documentId: id, generation: 7, pageIndex: 0, tabId: new Uint8Array(16) })).toThrow(/different document/);
    const overflow = pageFrame(); new DataView(overflow).setUint32(16, 0xffffffff, false);
    expect(() => parseRenderResponse(overflow, { documentId: id, generation: 7, pageIndex: 0 })).toThrow(/size|length/);
    const huge = pageFrame(); new DataView(huge).setUint32(48, 8192, false); new DataView(huge).setUint32(52, 8192, false);
    expect(() => parseRenderResponse(huge, { documentId: id, generation: 7, pageIndex: 0 })).toThrow(/dimensions/);
  });
});

describe("reader image lifecycle", () => {
  beforeEach(() => {
    document.head.innerHTML = `<style>${stylesheet}</style>`;
    const storageValues = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storageValues.get(key) ?? null,
        setItem: (key: string, value: string) => { storageValues.set(key, value); },
        removeItem: (key: string) => { storageValues.delete(key); },
        clear: () => storageValues.clear(),
        key: (index: number) => [...storageValues.keys()][index] ?? null,
        get length() { return storageValues.size; },
      } as Storage,
    });
    document.body.innerHTML = `<main>
      <button id="open-button"></button><button id="close-button"></button><button id="previous-button"></button><button id="next-button"></button>
      <input id="page-number" type="number"/><span id="page-total"></span><span id="document-name"></span><span id="status-text"></span><span id="page-size"></span>
      <button id="bookmark-current"></button><button id="bookmarks-toggle"></button><button id="bookmarks-panel-close"></button>
      <aside id="bookmarks-panel" hidden><p id="bookmarks-empty"></p><ul id="bookmark-list"></ul></aside>
      <form id="search-form"><input id="search-input"/><button id="search-button"></button></form>
      <input id="search-match-case" type="checkbox"/><input id="search-whole-word" type="checkbox"/>
      <aside id="search-panel" hidden><button id="search-panel-close"></button><p id="search-summary"></p><ol id="search-results"></ol></aside>
      <button id="theme-toggle"></button><button id="menu-export-png"></button><button id="menu-export-jpg"></button>
      <dialog id="print-dialog">
        <p id="print-document-summary"></p><p id="print-current-summary"></p>
        <p id="print-all-summary"></p><p id="print-range-summary"></p>
        <input id="print-all-pages" type="radio" name="print-scope" value="allPages" />
        <input id="print-range-start" type="number" /><input id="print-range-end" type="number" />
        <p id="print-error" hidden></p><button id="print-confirm" type="button"></button>
      </dialog>
      <section id="viewer"><div id="loading-state" class="loading-state" hidden></div><div id="page-stack" class="page-stack" hidden><img id="page-image" hidden></div><div id="empty-state" class="empty-state"></div><div id="error-state" class="error-state" hidden></div></section></main>`;
  });

  it("exports the current page as a bounded PNG through the native save bridge", async () => {
    const savePageImage = vi.fn(async () => true);
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 2, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") return pageFrame(Number(args?.pageIndex ?? 0)) as never;
        return undefined as never;
      }),
      savePageImage,
      createObjectURL: () => "blob:export-test",
      revokeObjectURL: () => undefined,
    };
    const ui = new PdfReaderUi(document, bridge);
    const button = document.querySelector<HTMLButtonElement>("#menu-export-png")!;
    expect(button.disabled).toBe(true);
    await ui.open("C:\\Documents\\sample.pdf");
    expect(button.disabled).toBe(false);
    button.click();
    await vi.waitFor(() => expect(savePageImage).toHaveBeenCalledWith("png", 1, expect.any(ArrayBuffer), "sample.pdf"));
    expect(bridge.invoke).toHaveBeenCalledWith("render_page", expect.objectContaining({
      pageIndex: 0, width: 1224, height: 1584, zoom: 1,
    }));
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    await ui.close();
  });

  it("exports the current page as a mocked JPEG with document name and clean failure recovery", async () => {
    const savePageImage = vi.fn(async () => true);
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const originalCreateImageBitmap = (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
    const closeBitmap = vi.fn();
    (globalThis as { createImageBitmap?: unknown }).createImageBitmap = vi.fn(async () => ({
      width: 612, height: 792, close: closeBitmap,
    }));
    const fillRect = vi.fn();
    const drawImage = vi.fn();
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      fillStyle: "",
      fillRect,
      drawImage,
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback, type?: string) {
      callback(new Blob([jpegBytes], { type: type ?? "image/jpeg" }));
    };

    try {
      const bridge: ReaderBridge = {
        pickPdf: async () => null,
        invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
          if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 2, page_width_points: 612, page_height_points: 792 } as never;
          if (command === "render_page") return pageFrame(Number(args?.pageIndex ?? 0)) as never;
          return undefined as never;
        }),
        savePageImage,
        createObjectURL: () => "blob:export-jpg-test",
        revokeObjectURL: () => undefined,
      };
      const ui = new PdfReaderUi(document, bridge);
      const jpgButton = document.querySelector<HTMLButtonElement>("#menu-export-jpg")!;
      expect(jpgButton.disabled).toBe(true);
      await ui.open("C:\\Documents\\sample.pdf");
      expect(jpgButton.disabled).toBe(false);
      jpgButton.click();
      await vi.waitFor(() => expect(savePageImage).toHaveBeenCalledWith("jpg", 1, expect.any(ArrayBuffer), "sample.pdf"));
      const [, , payload] = savePageImage.mock.calls[0] as unknown as [string, number, ArrayBuffer, string];
      expect([...new Uint8Array(payload)]).toEqual([...jpegBytes]);
      expect(closeBitmap).toHaveBeenCalledTimes(1);
      await ui.close();
    } finally {
      (globalThis as { createImageBitmap?: unknown }).createImageBitmap = originalCreateImageBitmap;
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toBlob = origToBlob;
    }
  });

  it("starts with the loading indicator and page image hidden", () => {
    expect(document.querySelector<HTMLElement>("#loading-state")?.hidden).toBe(true);
    expect(document.querySelector<HTMLImageElement>("#page-image")?.hidden).toBe(true);
  });

  it("revokes the prior page URL and rejects an image response that arrives after close", async () => {
    let releaseRender!: (value: ArrayBuffer) => void;
    const revoked: string[] = [];
    let urls = 0;
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 2, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page" && args?.pageIndex === 1) return await new Promise<ArrayBuffer>((resolve) => { releaseRender = resolve; }) as never;
        if (command === "render_page") return pageFrame(0) as never;
        return undefined as never;
      }),
      createObjectURL: () => `blob:test-${++urls}`,
      revokeObjectURL: (url) => revoked.push(url),
    };
    const ui = new PdfReaderUi(document, bridge);
    const image = document.querySelector<HTMLImageElement>("#page-image")!;
    await ui.open("C:\\sample.pdf");
    expect(document.querySelectorAll(".page-slot")).toHaveLength(2);
    expect((document.querySelector("#page-image") as HTMLImageElement).src).toContain("blob:test-1");
    (document.querySelector("#page-image") as HTMLImageElement).dispatchEvent(new Event("load"));
    expect((document.querySelector("#loading-state") as HTMLElement).hidden).toBe(true);
    expect(document.querySelector("#status-text")?.textContent).toBe("Ready");
    const next = document.querySelector<HTMLButtonElement>("#next-button")!;
    next.click();
    await Promise.resolve();
    await ui.close();
    expect(bridge.invoke).toHaveBeenCalledWith("cancel_render", expect.objectContaining({ requestToken: expect.any(String) }));
    expect(revoked).toContain("blob:test-1");
    releaseRender(pageFrame(1, 7, [0x89, 0x50, 0x4e, 0x47], id));
    await Promise.resolve(); await Promise.resolve();
    expect(urls).toBe(1);
    expect(image.hasAttribute("src")).toBe(false);
    expect(document.querySelectorAll(".page-slot")).toHaveLength(0);
  });

  it("does not show the centered loader or clear the current image while navigating", async () => {
    let releaseRender!: (value: ArrayBuffer) => void;
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 2, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page" && args?.pageIndex === 1) return await new Promise<ArrayBuffer>((resolve) => { releaseRender = resolve; }) as never;
        if (command === "render_page") return pageFrame(0) as never;
        return undefined as never;
      }),
      createObjectURL: () => "blob:navigation",
      revokeObjectURL: vi.fn(),
    };
    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\navigation.pdf");
    const image = document.querySelector<HTMLImageElement>("#page-image")!;
    image.dispatchEvent(new Event("load"));
    const originalSrc = image.src;
    document.querySelector<HTMLButtonElement>("#next-button")!.click();
    await Promise.resolve();
    expect(document.querySelector<HTMLElement>("#loading-state")?.hidden).toBe(true);
    expect(image.src).toBe(originalSrc);
    releaseRender(pageFrame(1));
    await Promise.resolve();
    await Promise.resolve();
    expect(image.src).toBe("blob:navigation");
    await ui.close();
  });

  it("keeps the previous image through a distant page jump until the new image decodes", async () => {
    let releaseRender!: (value: ArrayBuffer) => void;
    let urls = 0;
    const revoked: string[] = [];
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 8, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page" && args?.pageIndex === 7) return await new Promise<ArrayBuffer>((resolve) => { releaseRender = resolve; }) as never;
        if (command === "render_page") return pageFrame(Number(args?.pageIndex ?? 0)) as never;
        return undefined as never;
      }),
      createObjectURL: (blob) => `blob:distant-${++urls}-${blob.size}`,
      revokeObjectURL: (url) => revoked.push(url),
    };
    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\distant-jump.pdf");
    const originalImage = document.querySelector<HTMLImageElement>("#page-image")!;
    originalImage.dispatchEvent(new Event("load"));
    const pageInput = document.querySelector<HTMLInputElement>("#page-number")!;
    pageInput.value = "8";
    pageInput.dispatchEvent(new Event("change"));
    await Promise.resolve();

    expect(originalImage.isConnected).toBe(true);
    expect(originalImage.hasAttribute("src")).toBe(true);
    expect(revoked).toHaveLength(0);

    releaseRender(pageFrame(7));
    await Promise.resolve();
    await Promise.resolve();
    const replacement = document.querySelector<HTMLImageElement>("#page-image")!;
    expect(replacement.dataset.pageIndex).toBe("7");
    expect(originalImage.isConnected).toBe(true);
    replacement.dispatchEvent(new Event("load"));
    expect(originalImage.isConnected).toBe(false);
    expect(revoked).toHaveLength(1);
    await ui.close();
  });

  it("warms nearby page images shortly after opening and reuses them during navigation", async () => {
    vi.useFakeTimers();
    const calls: number[] = [];
    let urls = 0;
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 3, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") {
          const pageIndex = Number(args?.pageIndex ?? 0);
          calls.push(pageIndex);
          return pageFrame(pageIndex) as never;
        }
        return undefined as never;
      }),
      createObjectURL: () => "blob:prefetch-" + (++urls),
      revokeObjectURL: vi.fn(),
    };
    try {
      const ui = new PdfReaderUi(document, bridge);
      await ui.open("C:\\prefetch.pdf");
      await vi.advanceTimersByTimeAsync(249);
      expect(calls).toEqual([0]);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toEqual([0, 1]);
      expect(urls).toBe(2);
      expect(document.querySelector('.page-image[data-page-index="1"]')?.getAttribute("src")).toBe("blob:prefetch-2");
      await vi.advanceTimersByTimeAsync(16);
      expect(calls).toEqual([0, 1, 2]);
      expect(urls).toBe(3);
      document.querySelector<HTMLButtonElement>("#next-button")!.click();
      await Promise.resolve();
      await Promise.resolve();
      expect(calls).toEqual([0, 1, 2]);
      expect(urls).toBe(3);
      await ui.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("preloads 3 pages ahead by default when opening a 7-page document", async () => {
    vi.useFakeTimers();
    const calls: number[] = [];
    let urls = 0;
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 7, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") {
          const pageIndex = Number(args?.pageIndex ?? 0);
          calls.push(pageIndex);
          return pageFrame(pageIndex, 7, [0x89, 0x50, 0x4e, 0x47], id, 1200, 1553) as never;
        }
        return undefined as never;
      }),
      createObjectURL: () => `blob:seven-${++urls}`,
      revokeObjectURL: vi.fn(),
    };
    try {
      const ui = new PdfReaderUi(document, bridge);
      await ui.open("C:\\seven-pages.pdf");
      await vi.advanceTimersByTimeAsync(600);
      expect(calls).toEqual([0, 1, 2, 3]);
      expect(document.querySelectorAll(".page-image")).toHaveLength(4);
      await ui.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops prefetching when the decoded-image budget cannot hold another page", async () => {
    vi.useFakeTimers();
    localStorage.setItem("lithexpdf.renderMode.v4", "balanced");
    const calls: number[] = [];
    const revoked: string[] = [];
    let urls = 0;
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 20, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") {
          const pageIndex = Number(args?.pageIndex ?? 0);
          calls.push(pageIndex);
          return pageFrame(pageIndex, 7, [0x89, 0x50, 0x4e, 0x47], id, 4096, 2048) as never;
        }
        return undefined as never;
      }),
      createObjectURL: () => `blob:large-${++urls}`,
      revokeObjectURL: (url) => revoked.push(url),
    };
    try {
      const ui = new PdfReaderUi(document, bridge);
      await ui.open("C:\\large-pages.pdf");
      await vi.advanceTimersByTimeAsync(1_500);
      expect(calls).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
      expect(document.querySelectorAll(".page-image")).toHaveLength(8);
      expect(revoked).toContain("blob:large-9");
      await ui.close();
      expect(revoked).toHaveLength(9);
    } finally {
      vi.useRealTimers();
    }
  });

  it("discards an in-flight prefetched result after navigation changes", async () => {
    vi.useFakeTimers();
    let releasePrefetch!: (value: ArrayBuffer) => void;
    const calls: number[] = [];
    let urls = 0;
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 3, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") {
          const pageIndex = Number(args?.pageIndex ?? 0);
          calls.push(pageIndex);
          if (pageIndex === 1) return await new Promise<ArrayBuffer>((resolve) => { releasePrefetch = resolve; }) as never;
          return pageFrame(pageIndex) as never;
        }
        return undefined as never;
      }),
      createObjectURL: () => "blob:stale-" + (++urls),
      revokeObjectURL: vi.fn(),
    };
    try {
      const ui = new PdfReaderUi(document, bridge);
      await ui.open("C:\\stale-prefetch.pdf");
      await vi.advanceTimersByTimeAsync(250);
      expect(calls).toEqual([0, 1]);

      const next = document.querySelector<HTMLButtonElement>("#next-button")!;
      next.click(); // Promote the in-flight render for page 2.
      next.click(); // Move away before that render completes.
      await Promise.resolve();
      await Promise.resolve();
      releasePrefetch(pageFrame(1));
      await Promise.resolve();
      await Promise.resolve();
      expect(calls).toEqual([0, 1, 2]);
      expect(document.querySelector<HTMLInputElement>("#page-number")?.value).toBe("3");
      expect(urls).toBe(2);
      await ui.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels the delayed prefetch when the document closes", async () => {
    vi.useFakeTimers();
    const calls: number[] = [];
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 2, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") {
          calls.push(Number(args?.pageIndex ?? 0));
          return pageFrame(Number(args?.pageIndex ?? 0)) as never;
        }
        return undefined as never;
      }),
      createObjectURL: () => "blob:close-prefetch",
      revokeObjectURL: vi.fn(),
    };
    try {
      const ui = new PdfReaderUi(document, bridge);
      await ui.open("C:\\close-prefetch.pdf");
      await ui.close();
      await vi.advanceTimersByTimeAsync(250);
      expect(calls).toEqual([0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows an error and leaves no stale image when render fails", async () => {
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 1, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") throw new Error("corrupt PDF page");
        return undefined as never;
      }),
      createObjectURL: () => "blob:unused",
      revokeObjectURL: vi.fn(),
    };
    const image = document.querySelector<HTMLImageElement>("#page-image")!;
    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\bad.pdf");
    expect(document.querySelector("#error-state")?.textContent).toContain("corrupt PDF page");
    expect(image.hasAttribute("src")).toBe(false);
  });

  it("renders the page nearest the scroll viewport after scrolling settles", async () => {
    vi.useFakeTimers();
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 3, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") return pageFrame(Number(args?.pageIndex ?? 0)) as never;
        return undefined as never;
      }),
      createObjectURL: () => "blob:scroll",
      revokeObjectURL: vi.fn(),
    };
    try {
      const ui = new PdfReaderUi(document, bridge);
      await ui.open("C:\\scroll.pdf");
      const viewer = document.querySelector<HTMLElement>("#viewer")!;
      const slots = [...document.querySelectorAll<HTMLElement>(".page-slot")];
      Object.defineProperty(viewer, "clientHeight", { configurable: true, value: 400 });
      slots.forEach((slot, index) => {
        Object.defineProperty(slot, "offsetTop", { configurable: true, value: index * 500 });
        Object.defineProperty(slot, "offsetHeight", { configurable: true, value: 400 });
      });
      viewer.scrollTop = 500;
      viewer.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(100);
      await Promise.resolve();
      expect(bridge.invoke).toHaveBeenCalledWith("render_page", expect.objectContaining({ pageIndex: 1 }));
      expect(document.querySelector<HTMLInputElement>("#page-number")?.value).toBe("2");
      expect(document.querySelector("#page-total")?.textContent).toBe("/ 3");
    } finally {
      vi.useRealTimers();
    }
  });

  it("navigates past five pages with a bounded decoded-image window and releases all URLs on close", async () => {
    const revoked: string[] = [];
    let urls = 0;
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 7, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") return pageFrame(Number(args?.pageIndex ?? 0)) as never;
        return undefined as never;
      }),
      createObjectURL: () => `blob:long-${++urls}`,
      revokeObjectURL: (url) => revoked.push(url),
    };
    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\long.pdf");
    const next = document.querySelector<HTMLButtonElement>("#next-button")!;

    expect(document.querySelectorAll(".page-slot")).toHaveLength(7);
    expect(document.querySelector<HTMLImageElement>("#page-image")?.closest<HTMLElement>(".page-slot")?.dataset.pageIndex).toBe("0");
    for (let pageIndex = 1; pageIndex < 7; pageIndex++) {
      next.click();
      expect(document.querySelector<HTMLInputElement>("#page-number")?.value).toBe(String(pageIndex + 1));
      expect(document.querySelector("#page-total")?.textContent).toBe("/ 7");
      await Promise.resolve();
      const activeImage = document.querySelector<HTMLImageElement>("#page-image");
      expect(activeImage?.closest<HTMLElement>(".page-slot")?.dataset.pageIndex).toBe(String(pageIndex));
      expect(document.querySelectorAll(".page-image").length).toBeLessThanOrEqual(3);
    }
    expect(next.disabled).toBe(true);
    expect(revoked.length).toBeGreaterThan(0);
    await ui.close();
    expect(revoked).toHaveLength(7);
    expect(document.querySelectorAll(".page-image")).toHaveLength(0);
    expect(document.querySelectorAll(".page-slot")).toHaveLength(0);
  });

  it("keeps object URLs bounded while visiting fifty pages", async () => {
    vi.useFakeTimers();
    const revoked: string[] = [];
    let urls = 0;
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 50, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") return pageFrame(Number(args?.pageIndex ?? 0)) as never;
        return undefined as never;
      }),
      createObjectURL: () => `blob:fifty-${++urls}`,
      revokeObjectURL: (url) => revoked.push(url),
    };
    try {
      const ui = new PdfReaderUi(document, bridge);
      await ui.open("C:\\fifty-pages.pdf");
      const next = document.querySelector<HTMLButtonElement>("#next-button")!;
      for (let pageIndex = 1; pageIndex < 50; pageIndex++) {
        next.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      }
      expect(document.querySelector<HTMLInputElement>("#page-number")?.value).toBe("50");
      expect(document.querySelectorAll(".page-image").length).toBeLessThanOrEqual(3);
      expect(urls).toBe(50);
      expect(revoked.length).toBeGreaterThanOrEqual(47);
      await ui.close();
      expect(revoked).toHaveLength(50);
      expect(document.querySelectorAll(".page-image")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fits mixed page dimensions without stretching the shared image", async () => {
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 2, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") return pageFrame(Number(args?.pageIndex ?? 0), 7, [0x89, 0x50, 0x4e, 0x47], id, 300, 600) as never;
        return undefined as never;
      }),
      createObjectURL: () => "blob:portrait",
      revokeObjectURL: vi.fn(),
    };
    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\mixed-size.pdf");
    const image = document.querySelector<HTMLImageElement>("#page-image")!;
    const slot = image.closest<HTMLElement>(".page-slot");
    expect(slot?.style.aspectRatio).toBe("300 / 600");
    expect(stylesheet).toMatch(/\.page-image\s*\{[^}]*width:\s*100%[^}]*height:\s*auto/s);
    await ui.close();
  });

  it("jumps to a typed page number and rejects values outside the document", async () => {
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 7, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") return pageFrame(Number(args?.pageIndex ?? 0)) as never;
        return undefined as never;
      }),
      createObjectURL: () => "blob:jump",
      revokeObjectURL: vi.fn(),
    };
    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\jump.pdf");
    const input = document.querySelector<HTMLInputElement>("#page-number")!;
    input.value = "6";
    input.dispatchEvent(new Event("change"));
    await Promise.resolve();
    expect(bridge.invoke).toHaveBeenCalledWith("render_page", expect.objectContaining({ pageIndex: 5 }));
    expect(input.value).toBe("6");
    input.value = "8";
    input.dispatchEvent(new Event("change"));
    expect(input.getAttribute("aria-invalid")).toBe("true");
    await ui.close();
  });

  it("persists bookmarks for a document and jumps from its bookmark list", async () => {
    const saved = new Map<string, Bookmark[]>();
    const bookmarks: BookmarkStore = {
      load: async (path) => saved.get(path) ?? [],
      save: async (path, value) => { saved.set(path, value); },
    };
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      bookmarks,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 4, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") return pageFrame(Number(args?.pageIndex ?? 0)) as never;
        return undefined as never;
      }),
      createObjectURL: () => "blob:bookmark",
      revokeObjectURL: vi.fn(),
    };
    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\bookmarked.pdf");
    document.querySelector<HTMLButtonElement>("#next-button")!.click();
    await Promise.resolve();
    document.querySelector<HTMLButtonElement>("#bookmark-current")!.click();
    await Promise.resolve();
    expect(saved.get("C:\\bookmarked.pdf")).toEqual([{ pageNumber: 2, label: "Page 2" }]);
    await ui.close();
    await ui.open("C:\\bookmarked.pdf");
    document.querySelector<HTMLButtonElement>("#bookmarks-toggle")!.click();
    const bookmarkButton = document.querySelector<HTMLButtonElement>(".bookmark-open")!;
    bookmarkButton.click();
    await Promise.resolve();
    expect(bridge.invoke).toHaveBeenCalledWith("render_page", expect.objectContaining({ pageIndex: 1 }));
    expect(document.querySelector<HTMLElement>("#bookmarks-panel")!.hidden).toBe(true);
    document.querySelector<HTMLButtonElement>("#bookmarks-toggle")!.click();
    document.querySelector<HTMLButtonElement>(".bookmark-remove")!.click();
    await Promise.resolve();
    expect(saved.get("C:\\bookmarked.pdf")).toEqual([]);
    expect(document.querySelectorAll(".bookmark-open")).toHaveLength(0);
    await ui.close();
  });

  it("searches through the worker bridge and jumps from a text result", async () => {
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 3, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") return pageFrame(Number(args?.pageIndex ?? 0)) as never;
        if (command === "search_text") return { matches: [{ page_index: 2, text: "LitheXPDF search fixture" }], truncated: false } as never;
        return undefined as never;
      }),
      createObjectURL: () => "blob:search",
      revokeObjectURL: vi.fn(),
    };
    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\search.pdf");
    const input = document.querySelector<HTMLInputElement>("#search-input")!;
    input.value = "LitheXPDF";
    document.querySelector<HTMLInputElement>("#search-match-case")!.checked = true;
    document.querySelector<HTMLFormElement>("#search-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
    expect(bridge.invoke).toHaveBeenCalledWith("search_text", expect.objectContaining({ query: "LitheXPDF", matchCase: true }));
    expect(document.querySelector("#search-summary")?.textContent).toContain("1 match");
    document.querySelector<HTMLButtonElement>("#search-results button")!.click();
    await Promise.resolve();
    expect(bridge.invoke).toHaveBeenCalledWith("render_page", expect.objectContaining({ pageIndex: 2 }));
    await ui.close();
  });

  it("rejects a search result page outside the active document", async () => {
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") return { document_id: id, generation: 7, page_count: 2, page_width_points: 612, page_height_points: 792 } as never;
        if (command === "render_page") return pageFrame(Number(args?.pageIndex ?? 0)) as never;
        if (command === "search_text") return { matches: [{ page_index: 2, text: "outside document" }], truncated: false } as never;
        return undefined as never;
      }),
      createObjectURL: () => "blob:search-invalid",
      revokeObjectURL: vi.fn(),
    };
    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\invalid-search.pdf");
    const input = document.querySelector<HTMLInputElement>("#search-input")!;
    input.value = "outside";
    document.querySelector<HTMLFormElement>("#search-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve(); await Promise.resolve();
    expect(document.querySelector("#search-summary")?.textContent).toContain("invalid search result entry");
    expect(document.querySelector("#search-results")?.textContent).toBe("");
    await ui.close();
  });

  it("ignores a search response after the document generation changes", async () => {
    let resolveSearch!: (value: { matches: { page_index: number; text: string }[]; truncated: boolean }) => void;
    let opens = 0;
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") {
          opens++;
          return { document_id: opens === 1 ? id : "ffeeddccbbaa99887766554433221100", generation: opens + 6, page_count: 2, page_width_points: 612, page_height_points: 792 } as never;
        }
        if (command === "render_page") return pageFrame(Number(args?.pageIndex ?? 0), Number(args?.generation ?? 7), undefined, String(args?.documentId ?? id)) as never;
        if (command === "search_text") return await new Promise<{ matches: { page_index: number; text: string }[]; truncated: boolean }>((resolve) => { resolveSearch = resolve; }) as never;
        return undefined as never;
      }),
      createObjectURL: () => `blob:stale-${opens}`,
      revokeObjectURL: vi.fn(),
    };
    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\old.pdf");
    const input = document.querySelector<HTMLInputElement>("#search-input")!;
    input.value = "old query";
    document.querySelector<HTMLFormElement>("#search-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await ui.open("C:\\new.pdf");
    resolveSearch({ matches: [{ page_index: 1, text: "old result" }], truncated: false });
    await Promise.resolve(); await Promise.resolve();
    expect(document.querySelector("#search-results")?.textContent).not.toContain("old result");
    await ui.close();
  });

  it("uses percentage positioning and isolates textLayerCache across documents", async () => {
    function encodeTextLayer(text: string): ArrayBuffer {
      const encoded = new TextEncoder().encode(text);
      const buf = new ArrayBuffer(4 + 18 + encoded.byteLength);
      const view = new DataView(buf);
      view.setUint32(0, 1, false);
      view.setFloat32(4, 100, false);
      view.setFloat32(8, 200, false);
      view.setFloat32(12, 50, false);
      view.setFloat32(16, 12, false);
      view.setUint16(20, encoded.byteLength, false);
      new Uint8Array(buf, 22).set(encoded);
      return buf;
    }

    let currentDoc = "docA";
    let generation = 0;
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") {
          currentDoc = String(args?.path).includes("docB") ? "docB" : "docA";
          generation++;
          return {
            document_id: String(args?.documentId ?? id),
            generation,
            page_count: 1,
            page_width_points: 500,
            page_height_points: 1000,
          } as never;
        }
        if (command === "render_page") {
          const gen = Number(args?.generation ?? generation);
          const docId = String(args?.documentId ?? id);
          return pageFrame(0, gen, [0x89, 0x50, 0x4e, 0x47], docId) as never;
        }
        if (command === "get_text_layer") {
          return encodeTextLayer(currentDoc === "docA" ? "Alpha" : "Beta") as never;
        }
        return undefined as never;
      }),
      createObjectURL: () => "blob:text-layer-test",
      revokeObjectURL: () => undefined,
    };

    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\Docs\\docA.pdf");
    await vi.waitFor(() => {
      const span = document.querySelector<HTMLElement>(".text-layer span");
      expect(span?.textContent).toBe("Alpha");
      expect(span?.style.left).toBe("20.0000%");
      expect(span?.style.top).toBe("20.0000%");
      expect(span?.style.width).toBe("10.0000%");
      expect(span?.style.height).toBe("1.2000%");
    });

    await ui.open("C:\\Docs\\docB.pdf");
    await vi.waitFor(() => {
      const span = document.querySelector<HTMLElement>(".text-layer span");
      expect(span?.textContent).toBe("Beta");
    });
    await ui.close();
  });
});

describe("theme preference", () => {
  it("restores, toggles, and persists the selected theme", () => {
    document.body.innerHTML = `<button id="theme-toggle"></button>`;
    const values = new Map<string, string>([["lithexpdf.theme", "light"]]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    } as unknown as Storage;
    installThemeToggle(document.documentElement, storage);
    expect(document.documentElement.dataset.theme).toBe("light");
    document.querySelector<HTMLButtonElement>("#theme-toggle")!.click();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(values.get("lithexpdf.theme")).toBe("dark");
  });

  it("stores document bookmarks under a path-derived key without storing the path", async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    } as unknown as Storage;
    const store = new LocalBookmarkStore(storage);
    await store.save("C:\\Documents\\Research.pdf", [{ pageNumber: 9, label: "Page 9" }]);
    const [key, value] = [...values.entries()][0];
    expect(key).toMatch(/^lithexpdf\.bookmarks\.[a-f0-9]{64}$/);
    expect(key).not.toContain("Research");
    expect(JSON.parse(value)).toEqual([{ pageNumber: 9, label: "Page 9" }]);
    expect(await store.load("c:/documents/research.PDF")).toEqual([{ pageNumber: 9, label: "Page 9" }]);
  });
});

describe("text selection and coalescing", () => {
  it("coalesces adjacent character spans into word spans with natural spaces", () => {
    // "REST APIs"
    const rawSpans = [
      { t: "R", x: 10, y: 20, w: 8, h: 14 },
      { t: "E", x: 18, y: 20, w: 7, h: 14 },
      { t: "S", x: 25, y: 20, w: 7, h: 14 },
      { t: "T", x: 32, y: 20, w: 8, h: 14 },
      // gap for space
      { t: "A", x: 48, y: 20, w: 8, h: 14 },
      { t: "P", x: 56, y: 20, w: 7, h: 14 },
      { t: "I", x: 63, y: 20, w: 4, h: 14 },
      { t: "s", x: 67, y: 20, w: 6, h: 14 },
    ];
    const coalesced = coalesceTextSpans(rawSpans);
    expect(coalesced.length).toBe(2);
    expect(coalesced[0]!.t).toBe("REST ");
    expect(coalesced[0]!.x).toBe(10);
    expect(coalesced[0]!.w).toBe(38); // 48 - 10
    expect(coalesced[1]!.t).toBe("APIs");
    expect(coalesced[1]!.x).toBe(48);
    expect(coalesced[1]!.w).toBe(25); // 73 - 48
  });

  it("merges adjacent rects on the same line into a single continuous highlight box", () => {
    const slotRect = { left: 100, top: 100, right: 600, bottom: 800, width: 500, height: 700 } as DOMRect;
    const clientRects = [
      { left: 150, top: 120, right: 180, bottom: 136, width: 30, height: 16 } as DOMRect,
      { left: 180, top: 120, right: 220, bottom: 136, width: 40, height: 16 } as DOMRect,
      { left: 228, top: 120, right: 270, bottom: 136, width: 42, height: 16 } as DOMRect,
      // next line
      { left: 150, top: 142, right: 210, bottom: 158, width: 60, height: 16 } as DOMRect,
    ];
    const merged = mergeLineRects(clientRects, slotRect);
    expect(merged.length).toBe(2);
    // Line 1: merged from 150 to 270 relative to slotRect.left(100) -> x: 50, w: 120
    expect(merged[0]!.x).toBe(50);
    expect(merged[0]!.y).toBe(20);
    expect(merged[0]!.w).toBe(120);
    expect(merged[0]!.h).toBe(16);
    // Line 2: x: 50, y: 42, w: 60, h: 16
    expect(merged[1]!.x).toBe(50);
    expect(merged[1]!.y).toBe(42);
    expect(merged[1]!.w).toBe(60);
    expect(merged[1]!.h).toBe(16);
  });
});

describe("phase 2 protocol parsers and reader workflows", () => {
  function encodeSearchRects(rects: Array<{ matchIndex: number; x: number; y: number; w: number; h: number }>): ArrayBuffer {
    const buf = new ArrayBuffer(4 + rects.length * 18);
    const view = new DataView(buf);
    view.setUint32(0, rects.length, false);
    let offset = 4;
    for (const r of rects) {
      view.setUint16(offset, r.matchIndex, false);
      view.setFloat32(offset + 2, r.x, false);
      view.setFloat32(offset + 6, r.y, false);
      view.setFloat32(offset + 10, r.w, false);
      view.setFloat32(offset + 14, r.h, false);
      offset += 18;
    }
    return buf;
  }

  function encodeOutline(items: Array<{ depth: number; pageIndex: number; title: string }>): ArrayBuffer {
    const encoder = new TextEncoder();
    const encoded = items.map((item) => ({ ...item, bytes: encoder.encode(item.title) }));
    const totalBytes = 4 + encoded.reduce((sum, item) => sum + 7 + item.bytes.byteLength, 0);
    const buf = new ArrayBuffer(totalBytes);
    const view = new DataView(buf);
    view.setUint32(0, encoded.length, false);
    let offset = 4;
    for (const item of encoded) {
      view.setUint8(offset, item.depth);
      view.setInt32(offset + 1, item.pageIndex, false);
      view.setUint16(offset + 5, item.bytes.byteLength, false);
      offset += 7;
      new Uint8Array(buf, offset, item.bytes.byteLength).set(item.bytes);
      offset += item.bytes.byteLength;
    }
    return buf;
  }

  function encodePageLinks(
    links: Array<
      | { kind: "page"; x: number; y: number; w: number; h: number; targetPage: number }
      | { kind: "uri"; x: number; y: number; w: number; h: number; uri: string }
    >,
  ): ArrayBuffer {
    const encoder = new TextEncoder();
    const parts = links.map((l) => (l.kind === "uri" ? { ...l, bytes: encoder.encode(l.uri) } : l));
    const totalBytes = 4 + parts.reduce((sum, p) => sum + 17 + (p.kind === "page" ? 4 : 2 + p.bytes.byteLength), 0);
    const buf = new ArrayBuffer(totalBytes);
    const view = new DataView(buf);
    view.setUint32(0, parts.length, false);
    let offset = 4;
    for (const p of parts) {
      view.setUint8(offset, p.kind === "page" ? 1 : 2);
      view.setFloat32(offset + 1, p.x, false);
      view.setFloat32(offset + 5, p.y, false);
      view.setFloat32(offset + 9, p.w, false);
      view.setFloat32(offset + 13, p.h, false);
      offset += 17;
      if (p.kind === "page") {
        view.setUint32(offset, p.targetPage, false);
        offset += 4;
      } else {
        view.setUint16(offset, p.bytes.byteLength, false);
        offset += 2;
        new Uint8Array(buf, offset, p.bytes.byteLength).set(p.bytes);
        offset += p.bytes.byteLength;
      }
    }
    return buf;
  }

  function mountFullPhase2Dom(): Map<string, string> {
    document.head.innerHTML = `<style>${stylesheet}</style>`;
    const storageValues = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storageValues.get(key) ?? null,
        setItem: (key: string, value: string) => { storageValues.set(key, value); },
        removeItem: (key: string) => { storageValues.delete(key); },
        clear: () => storageValues.clear(),
        key: (index: number) => [...storageValues.keys()][index] ?? null,
        get length() { return storageValues.size; },
      } as Storage,
    });
    document.body.innerHTML = `<main>
      <button id="open-button"></button><button id="close-button"></button>
      <button id="previous-button"></button><button id="next-button"></button>
      <button id="sidebar-toggle"></button>
      <button id="reading-filter-toggle" data-filter="normal"></button>
      <button id="find-toggle"></button>
      <input id="page-number" type="number"/><span id="page-total"></span>
      <span id="document-name"></span><span id="status-text"></span><span id="page-size"></span>
      <span id="reading-filter-badge" hidden></span>
      <button id="bookmark-current"></button><button id="bookmarks-toggle"></button>
      <aside id="nav-sidebar" hidden>
        <button data-sidebar-tab="thumbnails" aria-selected="true"></button>
        <button data-sidebar-tab="outline" aria-selected="false"></button>
        <button data-sidebar-tab="bookmarks" aria-selected="false"></button>
        <button id="sidebar-close"></button>
        <div id="thumbnails-pane"><div id="thumbnail-list"></div></div>
        <div id="outline-pane" hidden><p id="outline-empty"></p><ul id="outline-list"></ul></div>
        <div id="bookmarks-panel" hidden><button id="bookmarks-panel-close"></button><p id="bookmarks-empty"></p><ul id="bookmark-list"></ul></div>
      </aside>
      <aside id="search-panel" hidden>
        <form id="search-form">
          <input id="search-input"/><span id="search-match-counter"></span>
          <button id="search-prev" type="button"></button><button id="search-next" type="button"></button>
          <button id="search-button" type="submit"></button>
          <button id="search-list-toggle" type="button"></button>
          <button id="search-panel-close" type="button"></button>
        </form>
        <input id="search-match-case" type="checkbox"/><input id="search-whole-word" type="checkbox"/>
        <p id="search-summary"></p><ol id="search-results" hidden></ol>
      </aside>
      <dialog id="print-dialog">
        <p id="print-document-summary"></p><p id="print-current-summary"></p>
        <p id="print-all-summary"></p><p id="print-range-summary"></p>
        <input id="print-all-pages" type="radio" name="print-scope" value="allPages" />
        <input id="print-range-start" type="number" /><input id="print-range-end" type="number" />
        <p id="print-error" hidden></p><button id="print-confirm" type="button"></button>
      </dialog>
      <dialog id="password-dialog">
        <p id="password-document-name"></p>
        <form id="password-form">
          <input id="pdf-password-input" type="password" />
          <button id="pdf-password-toggle" type="button">Show</button>
          <p id="pdf-password-error" hidden></p>
          <button id="password-cancel" type="button"></button>
          <button id="password-cancel-x" type="button"></button>
          <button id="password-submit" type="submit"></button>
        </form>
      </dialog>
      <dialog id="update-dialog">
        <h2 id="update-title"></h2>
        <div id="update-version-row" hidden>
          <span id="update-current-badge"></span><span id="update-latest-badge"></span><span id="update-arch-badge"></span>
        </div>
        <div id="update-notes-wrap" hidden><pre id="update-notes"></pre></div>
        <p id="update-status"></p>
        <button id="update-skip" type="button" hidden></button>
        <button id="update-open-release" type="button" hidden></button>
        <button id="update-install" type="button" hidden></button>
        <button id="update-close-btn" type="button"></button>
      </dialog>
      <small id="settings-update-status"></small>
      <div id="page-context-menu" hidden>
        <div class="page-ctx-submenu-wrap">
          <button id="page-ctx-save-trigger" type="button"></button>
          <div id="page-ctx-save-submenu" hidden>
            <button type="button" data-page-action="export-jpg">Export as JPG</button>
            <button type="button" data-page-action="export-png">Export as PNG</button>
            <button type="button" data-page-action="export-pdf">Export as PDF</button>
          </div>
        </div>
        <button id="page-ctx-copy-text" type="button" data-page-action="copy-text" hidden></button>
        <button id="page-ctx-bookmark" type="button" data-page-action="toggle-bookmark"></button>
      </div>
      <div class="export-menu-wrap">
        <button id="export-trigger" type="button" disabled></button>
        <div id="export-submenu" hidden>
          <button id="menu-export-jpg" type="button" disabled></button>
          <button id="menu-export-png" type="button" disabled></button>
          <button id="menu-export-pdf" type="button" disabled></button>
        </div>
      </div>
      <section id="viewer">
        <div id="loading-state" hidden></div>
        <div id="page-stack" hidden><img id="page-image" hidden></div>
        <div id="empty-state"></div>
        <div id="error-state" hidden></div>
      </section>
    </main>`;
    return storageValues;
  }

  it("parses binary search rects, outline items, and page links with bounds checks", () => {
    const rects = parseSearchRectsBuffer(encodeSearchRects([
      { matchIndex: 0, x: 10, y: 20, w: 40, h: 12 },
      { matchIndex: 1, x: 100, y: 50, w: 60, h: 14 },
    ]));
    expect(rects).toHaveLength(2);
    expect(rects[0]).toEqual({ matchIndex: 0, x: 10, y: 20, w: 40, h: 12 });
    expect(rects[1]?.matchIndex).toBe(1);
    expect(parseSearchRectsBuffer(new ArrayBuffer(2))).toEqual([]);

    const outline = parseOutlineBuffer(encodeOutline([
      { depth: 0, pageIndex: 0, title: "Chapter 1" },
      { depth: 1, pageIndex: -1, title: "Unlinked Section" },
      { depth: 1, pageIndex: 4, title: "Section 1.2" },
    ]));
    expect(outline).toEqual([
      { depth: 0, pageIndex: 0, title: "Chapter 1" },
      { depth: 1, pageIndex: null, title: "Unlinked Section" },
      { depth: 1, pageIndex: 4, title: "Section 1.2" },
    ]);

    const links = parsePageLinksBuffer(encodePageLinks([
      { kind: "page", x: 12, y: 34, w: 56, h: 14, targetPage: 3 },
      { kind: "uri", x: 80, y: 90, w: 120, h: 16, uri: "https://example.com" },
    ]));
    expect(links).toEqual([
      { kind: "page", x: 12, y: 34, w: 56, h: 14, targetPage: 3 },
      { kind: "uri", x: 80, y: 90, w: 120, h: 16, uri: "https://example.com" },
    ]);
  });

  it("prompts for a password on encrypted PDFs, retries on wrong password, and unlocks on correct password", async () => {
    mountFullPhase2Dom();
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") {
          const password = args?.password;
          if (password === undefined) throw new Error("PASSWORD_REQUIRED: PDF requires a password");
          if (password !== "secret123") throw new Error("PASSWORD_INCORRECT: Invalid password");
          return { document_id: String(args?.documentId ?? id), generation: 1, page_count: 2, page_width_points: 600, page_height_points: 800 } as never;
        }
        if (command === "render_page") {
          return pageFrame(Number(args?.pageIndex ?? 0), 1, undefined, String(args?.documentId ?? id)) as never;
        }
        return undefined as never;
      }),
      createObjectURL: () => "blob:encrypted-page",
      revokeObjectURL: vi.fn(),
    };

    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\Docs\\locked.pdf");

    const dialog = document.querySelector<HTMLDialogElement>("#password-dialog")!;
    const input = document.querySelector<HTMLInputElement>("#pdf-password-input")!;
    const err = document.querySelector<HTMLElement>("#pdf-password-error")!;
    const form = document.querySelector<HTMLFormElement>("#password-form")!;

    expect(dialog.hasAttribute("open") || dialog.open).toBe(true);
    expect(err.hidden).toBe(true);

    // Try wrong password
    input.value = "wrong";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(err.hidden).toBe(false));
    expect(err.textContent).toContain("Incorrect password");

    // Try right password
    input.value = "secret123";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(document.querySelectorAll(".page-slot")).toHaveLength(2));
    expect(bridge.invoke).toHaveBeenCalledWith("open_pdf", expect.objectContaining({ password: "secret123" }));
    await ui.close();
  });

  it("renders on-page search highlights and steps between matches", async () => {
    mountFullPhase2Dom();
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") {
          return { document_id: String(args?.documentId ?? id), generation: 7, page_count: 3, page_width_points: 600, page_height_points: 800 } as never;
        }
        if (command === "render_page") {
          return pageFrame(Number(args?.pageIndex ?? 0), 7, undefined, String(args?.documentId ?? id)) as never;
        }
        if (command === "search_text") {
          return {
            matches: [
              { page_index: 0, text: "alpha first" },
              { page_index: 0, text: "alpha second" },
              { page_index: 2, text: "alpha third" },
            ],
            truncated: false,
          } as never;
        }
        if (command === "get_search_rects") {
          if (args?.pageIndex === 0) {
            return encodeSearchRects([
              { matchIndex: 0, x: 60, y: 80, w: 60, h: 16 },
              { matchIndex: 1, x: 180, y: 240, w: 60, h: 16 },
            ]) as never;
          }
          if (args?.pageIndex === 2) {
            return encodeSearchRects([{ matchIndex: 0, x: 120, y: 160, w: 60, h: 16 }]) as never;
          }
        }
        return undefined as never;
      }),
      createObjectURL: () => "blob:search-hl",
      revokeObjectURL: vi.fn(),
    };

    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\Docs\\highlights.pdf");

    const input = document.querySelector<HTMLInputElement>("#search-input")!;
    input.value = "alpha";
    document.querySelector<HTMLFormElement>("#search-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      const boxes = document.querySelectorAll(".search-highlight-rect");
      expect(boxes).toHaveLength(2);
      expect(boxes[0]?.classList.contains("active")).toBe(true);
      expect(boxes[1]?.classList.contains("active")).toBe(false);
    });
    expect(document.querySelector("#search-match-counter")?.textContent).toBe("1 / 3");

    // Next match on same page
    document.querySelector<HTMLButtonElement>("#search-next")!.click();
    await vi.waitFor(() => {
      const boxes = document.querySelectorAll(".search-highlight-rect");
      expect(boxes[1]?.classList.contains("active")).toBe(true);
    });
    expect(document.querySelector("#search-match-counter")?.textContent).toBe("2 / 3");

    // Next match jumps to page 3
    document.querySelector<HTMLButtonElement>("#search-next")!.click();
    await vi.waitFor(() => {
      expect(document.querySelector<HTMLInputElement>("#page-number")?.value).toBe("3");
    });
    expect(document.querySelector("#search-match-counter")?.textContent).toBe("3 / 3");
    await ui.close();
  });

  it("renders clickable internal/external page links and outline items", async () => {
    mountFullPhase2Dom();
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") {
          return { document_id: String(args?.documentId ?? id), generation: 7, page_count: 5, page_width_points: 500, page_height_points: 1000 } as never;
        }
        if (command === "render_page") {
          return pageFrame(Number(args?.pageIndex ?? 0), 7, undefined, String(args?.documentId ?? id)) as never;
        }
        if (command === "get_page_links" && args?.pageIndex === 0) {
          return encodePageLinks([
            { kind: "page", x: 50, y: 100, w: 100, h: 20, targetPage: 3 },
            { kind: "uri", x: 50, y: 200, w: 150, h: 20, uri: "https://github.com/FahadiF/LitheXPDF" },
          ]) as never;
        }
        if (command === "get_outline") {
          return encodeOutline([
            { depth: 0, pageIndex: 4, title: "Appendix" },
          ]) as never;
        }
        return undefined as never;
      }),
      createObjectURL: () => "blob:links",
      revokeObjectURL: vi.fn(),
    };

    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\Docs\\links.pdf");

    await vi.waitFor(() => expect(document.querySelectorAll(".pdf-link-hotspot")).toHaveLength(2));
    const hotspots = [...document.querySelectorAll<HTMLButtonElement>(".pdf-link-hotspot")];
    // External link click calls open_external_url
    hotspots[1]!.click();
    expect(bridge.invoke).toHaveBeenCalledWith("open_external_url", { url: "https://github.com/FahadiF/LitheXPDF" });

    // Internal link click navigates to page 4 (index 3)
    hotspots[0]!.click();
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>("#page-number")?.value).toBe("4"));

    // Sidebar is open by default when a document opens
    const sidebar = document.querySelector<HTMLElement>("#nav-sidebar")!;
    expect(sidebar.hidden).toBe(false);

    // Switch to outline tab and jump via outline item
    document.querySelector<HTMLButtonElement>('[data-sidebar-tab="outline"]')!.click();
    await vi.waitFor(() => expect(document.querySelector(".outline-item-btn")?.textContent).toContain("Appendix"));
    document.querySelector<HTMLButtonElement>(".outline-item-btn")!.click();
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>("#page-number")?.value).toBe("5"));

    // Toggling sidebar button hides and re-shows it
    document.querySelector<HTMLButtonElement>("#sidebar-toggle")!.click();
    expect(sidebar.hidden).toBe(true);
    document.querySelector<HTMLButtonElement>("#sidebar-toggle")!.click();
    expect(sidebar.hidden).toBe(false);
    await ui.close();
  });

  it("starts reading page filter in normal mode by default and cycles manually", () => {
    const storage = mountFullPhase2Dom();
    storage.set("lithexpdf.readingFilter.v1", "sepia");
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async () => undefined as never),
    };
    new PdfReaderUi(document, bridge);
    const toggle = document.querySelector<HTMLButtonElement>("#reading-filter-toggle")!;
    const badge = document.querySelector<HTMLElement>("#reading-filter-badge")!;

    expect(document.documentElement.dataset.readingFilter).toBe("normal");
    expect(badge.hidden).toBe(true);
    expect(storage.get("lithexpdf.readingFilter.v1")).toBeUndefined();

    toggle.click();
    expect(document.documentElement.dataset.readingFilter).toBe("dark");
    expect(badge.hidden).toBe(false);

    toggle.click();
    expect(document.documentElement.dataset.readingFilter).toBe("sepia");
    expect(storage.get("lithexpdf.readingFilter.v1")).toBeUndefined();

    toggle.click();
    expect(document.documentElement.dataset.readingFilter).toBe("normal");
    expect(badge.hidden).toBe(true);
  });

  it("displays available GitHub updates and invokes download or skip cleanly", async () => {
    const storage = mountFullPhase2Dom();
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      invoke: vi.fn(async (command: string) => {
        if (command === "check_for_updates") {
          return {
            current_version: "0.2.1",
            latest_version: "0.3.0",
            update_available: true,
            release_url: "https://github.com/FahadiF/LitheXPDF/releases/tag/v0.3.0",
            release_notes: "- Sidebar thumbnails\n- Search highlights",
            asset_name: "LitheXPDF_0.3.0_x64_en-US.msi",
            asset_download_url: "https://github.com/FahadiF/LitheXPDF/releases/download/v0.3.0/LitheXPDF_0.3.0_x64_en-US.msi",
            arch: "x64",
          } as never;
        }
        if (command === "download_and_launch_update") return "C:\\Temp\\LitheXPDF_0.3.0_x64_en-US.msi" as never;
        return undefined as never;
      }),
    };

    const ui = new PdfReaderUi(document, bridge);
    await ui.checkForUpdates(true);

    expect(document.querySelector("#update-title")?.textContent).toContain("0.3.0");
    expect(document.querySelector("#update-notes")?.textContent).toContain("Sidebar thumbnails");
    const installBtn = document.querySelector<HTMLButtonElement>("#update-install")!;
    expect(installBtn.hidden).toBe(false);

    installBtn.click();
    await vi.waitFor(() => {
      expect(bridge.invoke).toHaveBeenCalledWith("download_and_launch_update", {
        downloadUrl: "https://github.com/FahadiF/LitheXPDF/releases/download/v0.3.0/LitheXPDF_0.3.0_x64_en-US.msi",
        fileName: "LitheXPDF_0.3.0_x64_en-US.msi",
      });
    });

    document.querySelector<HTMLButtonElement>("#update-skip")!.click();
    expect(storage.get("lithexpdf.skippedUpdateVersion.v1")).toBe("0.3.0");
  });

  it("exports single page as PDF from menu and replaces right-click context menu on pages and thumbnails", async () => {
    mountFullPhase2Dom();
    const savePageImage = vi.fn(async () => true);
    const pdfBytes = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF").buffer;
    const bridge: ReaderBridge = {
      pickPdf: async () => null,
      savePageImage,
      invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
        if (command === "open_pdf") {
          return { document_id: String(args?.documentId ?? id), generation: 7, page_count: 3, page_width_points: 600, page_height_points: 800 } as never;
        }
        if (command === "render_page") {
          return pageFrame(Number(args?.pageIndex ?? 0), 7, undefined, String(args?.documentId ?? id)) as never;
        }
        if (command === "export_page_pdf") {
          return pdfBytes as never;
        }
        return undefined as never;
      }),
      createObjectURL: () => "blob:ctx-export",
      revokeObjectURL: vi.fn(),
    };

    const ui = new PdfReaderUi(document, bridge);
    await ui.open("C:\\Docs\\manual.pdf");

    // Main menu "Save page as -> Export as PDF"
    const menuPdfBtn = document.querySelector<HTMLButtonElement>("#menu-export-pdf")!;
    expect(menuPdfBtn.disabled).toBe(false);
    menuPdfBtn.click();
    await vi.waitFor(() => expect(savePageImage).toHaveBeenCalledWith("pdf", 1, pdfBytes, "manual.pdf"));
    expect(bridge.invoke).toHaveBeenCalledWith("export_page_pdf", expect.objectContaining({ pageIndex: 0 }));

    // Right-click on thumbnail for page 2 opens custom page context menu and prevents default browser menu
    const thumb2 = document.querySelector<HTMLElement>('.thumbnail-card[data-thumb-page="1"]')!;
    const ctxEvent = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 160 });
    thumb2.dispatchEvent(ctxEvent);
    expect(ctxEvent.defaultPrevented).toBe(true);

    const ctxMenu = document.querySelector<HTMLElement>("#page-context-menu")!;
    expect(ctxMenu.hidden).toBe(false);
    expect(ctxMenu.dataset.pageIndex).toBe("1");

    // Clicking Export as PDF from right-click menu exports page 2 (index 1)
    ctxMenu.querySelector<HTMLButtonElement>('[data-page-action="export-pdf"]')!.click();
    await vi.waitFor(() => expect(savePageImage).toHaveBeenCalledWith("pdf", 2, pdfBytes, "manual.pdf"));
    expect(bridge.invoke).toHaveBeenCalledWith("export_page_pdf", expect.objectContaining({ pageIndex: 1 }));
    expect(ctxMenu.hidden).toBe(true);
    await ui.close();
  });
});
