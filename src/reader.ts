import { LocalBookmarkStore, type Bookmark, type BookmarkStore } from "./bookmarks";
import {
  parseOutlineBuffer,
  parsePageLinksBuffer,
  parseRenderResponse,
  parseSearchRectsBuffer,
  parseTextLayerBuffer,
  targetDimensions,
  uuidBytes,
  validateTextSearchResponse,
} from "./protocol";
import {
  AUTO_UPDATE_CHECK_KEY,
  clampZoom,
  DEFAULT_PDF_FIRST_RUN_SEEN_KEY,
  DEFAULT_PDF_STARTUP_PROMPT_KEY,
  MAX_RECENT_FILES,
  MAX_TABS,
  normalizeLocalPath,
  normalizeRotation,
  readAutoUpdateEnabled,
  readHighQualityRendering,
  readRecentPaths,
  readRenderMode,
  readSavedSession,
  readSessionRestoreEnabled,
  readSkippedUpdateVersion,
  READING_FILTER_KEY,
  RECENT_STORAGE_KEY,
  RENDER_MODE_STORAGE_KEY,
  RENDER_QUALITY_STORAGE_KEY,
  SESSION_RESTORE_KEY,
  SESSION_TABS_KEY,
  SKIPPED_UPDATE_VERSION_KEY,
  type SavedSession,
} from "./storage";
import { coalesceTextSpans, mergeLineRects } from "./text-selection";
import type {
  LocalRect,
  OpenPdfResult,
  OutlineItem,
  PageImageFormat,
  PageLink,
  PageRotation,
  ParsedPage,
  PrintScope,
  ReaderBridge,
  ReaderTab,
  ReadingFilter,
  RenderIdentity,
  RenderMode,
  SearchRect,
  SidebarTab,
  TextSearchMatch,
  TextSearchResponse,
  TextSpan,
  UpdateCheckResult,
} from "./types";

export {
  coalesceTextSpans,
  mergeLineRects,
  parseOutlineBuffer,
  parsePageLinksBuffer,
  parseRenderResponse,
  parseSearchRectsBuffer,
  parseTextLayerBuffer,
};
export type {
  LocalRect,
  OpenPdfResult,
  OutlineItem,
  PageImageFormat,
  PageLink,
  ParsedPage,
  ReaderBridge,
  ReadingFilter,
  RenderIdentity,
  SearchRect,
  SidebarTab,
  TextSearchMatch,
  TextSearchResponse,
  UpdateCheckResult,
};

const APP_VERSION = "0.3.0";
const PREFETCH_INITIAL_DELAY_MS = 250;
const PREFETCH_CONTINUATION_DELAY_MS = 16;
const PREFETCH_NEARBY_PAGES = 3;
const PREFETCH_RECOMMENDED_PAGES = 12;
const PREFETCH_MAXIMUM_PAGES = 30;
const PREFETCH_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const DECODED_CACHE_BYTES_CURRENT = 64 * 1024 * 1024;
const DECODED_CACHE_BYTES_NEARBY = 128 * 1024 * 1024;
const DECODED_CACHE_BYTES_BALANCED = 256 * 1024 * 1024;
const DECODED_CACHE_BYTES_MAXIMUM = 512 * 1024 * 1024;
const PAGE_CACHE_BACKTRACK = 2;
const PAGE_CACHE_MAX_PAGES = 30;
const MAX_PRINT_JOB_PAGES = 10_000;
const THUMBNAIL_CACHE_MAX = 24;
const ZOOM_DEBOUNCE_MS = 120;

interface CachedPageImage {
  image: HTMLImageElement;
  objectUrl: string;
  encodedBytes: number;
  decodedBytes: number;
  loaded: boolean;
}

interface PrefetchTask {
  pageIndex: number;
  requestToken: string;
  generationToken: number;
  cancelled: boolean;
  promoted: boolean;
  promise: Promise<ArrayBuffer | undefined>;
}

export class PdfReaderUi {
  private image: HTMLImageElement;
  private readonly bootstrapImage: HTMLImageElement;
  private readonly pageStack: HTMLElement;
  private readonly viewer: HTMLElement;
  private readonly status: HTMLElement;
  private readonly loading: HTMLElement;
  private readonly error: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly pageNumber: HTMLInputElement;
  private readonly pageTotal: HTMLElement;
  private readonly name: HTMLElement;
  private readonly pageSize: HTMLElement;
  private readonly openButton: HTMLButtonElement;
  private readonly closeButton: HTMLButtonElement;
  private readonly previousButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly bookmarkButton: HTMLButtonElement;
  private readonly bookmarksToggle: HTMLButtonElement;
  private readonly bookmarksPanel: HTMLElement;
  private readonly bookmarksList: HTMLUListElement;
  private readonly bookmarksEmpty: HTMLElement;
  private readonly searchForm: HTMLFormElement;
  private readonly searchInput: HTMLInputElement;
  private readonly searchButton: HTMLButtonElement;
  private readonly searchPanel: HTMLElement;
  private readonly searchSummary: HTMLElement;
  private readonly searchResults: HTMLOListElement;
  private readonly searchMatchCase: HTMLInputElement;
  private readonly searchWholeWord: HTMLInputElement;
  private readonly searchMatchCounter: HTMLElement | null;
  private readonly searchPrevButton: HTMLButtonElement | null;
  private readonly searchNextButton: HTMLButtonElement | null;
  private readonly searchListToggle: HTMLButtonElement | null;
  private readonly findToggleButton: HTMLButtonElement | null;
  private readonly bookmarkStore: BookmarkStore;
  private readonly tabStrip: HTMLElement | null;
  private readonly tabsEmpty: HTMLElement | null;
  private readonly newTabButton: HTMLButtonElement | null;
  private readonly tabScrollLeft: HTMLButtonElement | null;
  private readonly tabScrollRight: HTMLButtonElement | null;
  private readonly tabSwitcherButton: HTMLButtonElement | null;
  private readonly tabCountBadge: HTMLElement | null;
  private readonly tabSwitcherMenu: HTMLElement | null;
  private readonly tabSwitcherFilter: HTMLInputElement | null;
  private readonly tabSwitcherList: HTMLElement | null;
  private readonly tabContextMenu: HTMLElement | null;
  private readonly pageContextMenu: HTMLElement | null;
  private readonly pageCtxSubmenuWrap: HTMLElement | null;
  private readonly pageCtxSaveTrigger: HTMLButtonElement | null;
  private readonly pageCtxSaveSubmenu: HTMLElement | null;
  private readonly menuButton: HTMLButtonElement | null;
  private readonly menuPanel: HTMLElement | null;
  private readonly recentMenuWrap: HTMLElement | null;
  private readonly recentTrigger: HTMLButtonElement | null;
  private readonly recentSubmenu: HTMLElement | null;
  private readonly recentList: HTMLElement | null;
  private readonly exportMenuWrap: HTMLElement | null;
  private readonly exportTrigger: HTMLButtonElement | null;
  private readonly exportSubmenu: HTMLElement | null;
  private readonly zoomInButton: HTMLButtonElement | null;
  private readonly zoomOutButton: HTMLButtonElement | null;
  private readonly rotateLeftButton: HTMLButtonElement | null;
  private readonly rotateRightButton: HTMLButtonElement | null;
  private readonly zoomLevel: HTMLElement | null;
  private readonly readingFilterToggle: HTMLButtonElement | null;
  private readonly readingFilterBadge: HTMLElement | null;
  private readonly sidebarToggle: HTMLButtonElement | null;
  private readonly navSidebar: HTMLElement | null;
  private readonly thumbnailList: HTMLElement | null;
  private readonly outlineList: HTMLUListElement | null;
  private readonly outlineEmpty: HTMLElement | null;
  private readonly printButton: HTMLButtonElement | null;
  private readonly printDialog: HTMLDialogElement;
  private readonly printDocumentSummary: HTMLElement;
  private readonly printCurrentSummary: HTMLElement;
  private readonly printAllSummary: HTMLElement;
  private readonly printRangeSummary: HTMLElement;
  private readonly printAllPages: HTMLInputElement;
  private readonly printRangeStart: HTMLInputElement;
  private readonly printRangeEnd: HTMLInputElement;
  private readonly printError: HTMLElement;

  private exportingPage = false;
  private tabs: ReaderTab[] = [];
  private activeTabId?: string;
  private closedTabPaths: string[] = [];
  private tabDragState?: { tabId: string; originIndex: number; startX: number; currentIndex: number };
  private sessionRestoreEnabled = readSessionRestoreEnabled();
  private autoUpdateEnabled = readAutoUpdateEnabled();
  private readingFilter: ReadingFilter = "normal";
  private sidebarPreferredOpen = true;
  private zoom = 1;
  private rotation: PageRotation = 0;
  private renderMode: RenderMode = readRenderMode();
  private highQualityRendering = readHighQualityRendering();
  private recentPaths = readRecentPaths();
  private pageSlots: HTMLElement[] = [];
  private current?: OpenPdfResult;
  private currentPath?: string;
  private bookmarks: Bookmark[] = [];
  private pageIndex = 0;
  private renderedPageIndex?: number;
  private generationToken = 0;
  private renderToken = 0;
  private activeRequestToken?: string;
  private scrollTimer?: ReturnType<typeof setTimeout>;
  private zoomRenderTimer?: ReturnType<typeof setTimeout>;
  private prefetchTimer?: ReturnType<typeof setTimeout>;
  private prefetchTask?: PrefetchTask;
  private readonly pageImages = new Map<number, CachedPageImage>();
  private cachedEncodedBytes = 0;
  private cachedDecodedBytes = 0;
  private prefetchCursor = 0;
  private prefetchCapacityBlocked = false;

  // Search state & on-page highlights
  private searchTimer?: ReturnType<typeof setTimeout>;
  private searchSequence = 0;
  private searchRunning = false;
  private queuedSearch?: { sequence: number; documentId: string; generation: number; query: string; matchCase: boolean; wholeWord: boolean; jumpToFirst: boolean };
  private activeSearchQuery = "";
  private activeSearchMatchCase = false;
  private activeSearchWholeWord = false;
  private searchMatches: TextSearchMatch[] = [];
  private activeSearchMatchIndex = -1;
  private activeSearchMatchFocused = false;
  private readonly searchRectsCache = new Map<string, SearchRect[]>();

  // Text selection, links, outline & thumbnails
  private readonly textLayerCache = new Map<number, TextSpan[]>();
  private readonly textLayerPending = new Set<string>();
  private readonly pageLinksCache = new Map<number, PageLink[]>();
  private readonly pageLinksPending = new Set<string>();
  private outlineLoaded = false;
  private outlineItems: OutlineItem[] = [];
  private activeSidebarTab: SidebarTab = "thumbnails";
  private readonly thumbnailUrls = new Map<number, string>();
  private readonly thumbnailQueue: number[] = [];
  private thumbnailRendering = false;
  private thumbnailObserver?: IntersectionObserver;
  private selectionOverlayRafId: number | null = null;

  // Password prompt & updater state
  private pendingPasswordTabId?: string;
  private latestUpdateInfo?: UpdateCheckResult;
  private checkingUpdates = false;

  constructor(private readonly root: ParentNode, private readonly bridge: ReaderBridge) {
    this.bootstrapImage = this.required("#page-image");
    this.image = this.bootstrapImage;
    this.pageStack = this.required("#page-stack");
    this.viewer = this.required("#viewer");
    this.status = this.required("#status-text");
    this.loading = this.required("#loading-state");
    this.error = this.required("#error-state");
    this.empty = this.required("#empty-state");
    this.pageNumber = this.required("#page-number");
    this.pageTotal = this.required("#page-total");
    this.name = this.required("#document-name");
    this.pageSize = this.required("#page-size");
    this.openButton = this.required("#open-button");
    this.closeButton = this.required("#close-button");
    this.previousButton = this.required("#previous-button");
    this.nextButton = this.required("#next-button");
    this.bookmarkButton = this.required("#bookmark-current");
    this.bookmarksToggle = this.required("#bookmarks-toggle");
    this.bookmarksPanel = this.required("#bookmarks-panel");
    this.bookmarksList = this.required("#bookmark-list");
    this.bookmarksEmpty = this.required("#bookmarks-empty");
    this.searchForm = this.required("#search-form");
    this.searchInput = this.required("#search-input");
    this.searchButton = this.required("#search-button");
    this.searchPanel = this.required("#search-panel");
    this.searchSummary = this.required("#search-summary");
    this.searchResults = this.required("#search-results");
    this.searchMatchCase = this.required("#search-match-case");
    this.searchWholeWord = this.required("#search-whole-word");
    this.searchMatchCounter = this.optional("#search-match-counter");
    this.searchPrevButton = this.optional<HTMLButtonElement>("#search-prev");
    this.searchNextButton = this.optional<HTMLButtonElement>("#search-next");
    this.searchListToggle = this.optional<HTMLButtonElement>("#search-list-toggle");
    this.findToggleButton = this.optional<HTMLButtonElement>("#find-toggle");
    this.bookmarkStore = bridge.bookmarks ?? new LocalBookmarkStore();
    this.tabStrip = this.optional("#tab-strip");
    this.tabsEmpty = this.optional("#tabs-empty");
    this.newTabButton = this.optional<HTMLButtonElement>("#new-tab-button");
    this.tabScrollLeft = this.optional<HTMLButtonElement>("#tab-scroll-left");
    this.tabScrollRight = this.optional<HTMLButtonElement>("#tab-scroll-right");
    this.tabSwitcherButton = this.optional<HTMLButtonElement>("#tab-switcher-button");
    this.tabCountBadge = this.optional("#tab-count-badge");
    this.tabSwitcherMenu = this.optional("#tab-switcher-menu");
    this.tabSwitcherFilter = this.optional<HTMLInputElement>("#tab-switcher-filter");
    this.tabSwitcherList = this.optional("#tab-switcher-list");
    this.tabContextMenu = this.optional("#tab-context-menu");
    this.pageContextMenu = this.optional("#page-context-menu");
    this.pageCtxSubmenuWrap = this.optional(".page-ctx-submenu-wrap");
    this.pageCtxSaveTrigger = this.optional<HTMLButtonElement>("#page-ctx-save-trigger");
    this.pageCtxSaveSubmenu = this.optional("#page-ctx-save-submenu");
    this.menuButton = this.optional<HTMLButtonElement>("#menu-button");
    this.menuPanel = this.optional("#menu-panel");
    this.recentMenuWrap = this.optional(".recent-menu-wrap");
    this.recentTrigger = this.optional<HTMLButtonElement>("#recent-trigger");
    this.recentSubmenu = this.optional("#recent-submenu");
    this.recentList = this.optional("#recent-list");
    this.exportMenuWrap = this.optional(".export-menu-wrap");
    this.exportTrigger = this.optional<HTMLButtonElement>("#export-trigger");
    this.exportSubmenu = this.optional("#export-submenu");
    this.zoomInButton = this.optional<HTMLButtonElement>("#zoom-in-button");
    this.zoomOutButton = this.optional<HTMLButtonElement>("#zoom-out-button");
    this.rotateLeftButton = this.optional<HTMLButtonElement>("#rotate-left-button");
    this.rotateRightButton = this.optional<HTMLButtonElement>("#rotate-right-button");
    this.zoomLevel = this.optional("#zoom-level");
    this.readingFilterToggle = this.optional<HTMLButtonElement>("#reading-filter-toggle");
    this.readingFilterBadge = this.optional("#reading-filter-badge");
    this.sidebarToggle = this.optional<HTMLButtonElement>("#sidebar-toggle");
    this.navSidebar = this.optional("#nav-sidebar");
    this.thumbnailList = this.optional("#thumbnail-list");
    this.outlineList = this.optional<HTMLUListElement>("#outline-list");
    this.outlineEmpty = this.optional("#outline-empty");
    this.printButton = this.optional<HTMLButtonElement>("#print-button");
    this.printDialog = this.required<HTMLDialogElement>("#print-dialog");
    this.printDocumentSummary = this.required("#print-document-summary");
    this.printCurrentSummary = this.required("#print-current-summary");
    this.printAllSummary = this.required("#print-all-summary");
    this.printRangeSummary = this.required("#print-range-summary");
    this.printAllPages = this.required<HTMLInputElement>("#print-all-pages");
    this.printRangeStart = this.required<HTMLInputElement>("#print-range-start");
    this.printRangeEnd = this.required<HTMLInputElement>("#print-range-end");
    this.printError = this.required("#print-error");

    const versionElement = this.optional("#app-version");
    if (versionElement) {
      versionElement.textContent = APP_VERSION;
      void this.bridge.invoke<string>("get_app_version")
        .then((ver: string) => {
          if (versionElement && ver) versionElement.textContent = ver;
        })
        .catch(() => {});
    }

    this.wireCoreEvents();
    this.wireSidebarEvents();
    this.wireTabBarEvents();
    this.wireSettingsEvents();
    this.wirePasswordEvents();
    this.wireUpdaterEvents();
    this.renderTabs();
    this.renderRecentMenu();
    try { this.safeStorage()?.removeItem(READING_FILTER_KEY); } catch { /* ignore */ }
    this.applyReadingFilter("normal", false);
    this.syncRenderModeSettings();
    this.setupDefaultPdfAssociation();
    this.setupSessionRestoreSettings();
    this.updateControls();
  }

  private wireCoreEvents(): void {
    this.openButton.addEventListener("click", () => void this.openPicker());
    this.optional<HTMLButtonElement>("#empty-open-button")?.addEventListener("click", () => void this.openPicker());
    this.closeButton.addEventListener("click", () => void this.close());
    this.newTabButton?.addEventListener("click", () => void this.openPicker());
    this.zoomInButton?.addEventListener("click", () => this.changeZoom(0.1));
    this.zoomOutButton?.addEventListener("click", () => this.changeZoom(-0.1));
    this.zoomLevel?.addEventListener("click", () => this.resetZoom());
    this.rotateLeftButton?.addEventListener("click", () => this.rotateCurrentView(-90));
    this.rotateRightButton?.addEventListener("click", () => this.rotateCurrentView(90));
    this.printButton?.addEventListener("click", () => this.openPrintDialog());
    this.readingFilterToggle?.addEventListener("click", () => this.cycleReadingFilter());
    this.findToggleButton?.addEventListener("click", () => this.toggleFindBar());

    this.menuButton?.addEventListener("click", () => this.setMenuOpen(this.menuPanel?.hidden ?? true));
    this.recentMenuWrap?.addEventListener("pointerenter", () => {
      this.setExportMenuOpen(false);
      this.setRecentMenuOpen(true);
    });
    this.recentMenuWrap?.addEventListener("pointerleave", () => this.setRecentMenuOpen(false));
    this.recentMenuWrap?.addEventListener("focusin", () => {
      this.setExportMenuOpen(false);
      this.setRecentMenuOpen(true);
    });
    this.recentMenuWrap?.addEventListener("focusout", (event) => {
      const nextTarget = (event as FocusEvent).relatedTarget;
      if (!(nextTarget instanceof Node) || !this.recentMenuWrap?.contains(nextTarget)) this.setRecentMenuOpen(false);
    });
    this.recentTrigger?.addEventListener("click", () => {
      this.setExportMenuOpen(false);
      this.setRecentMenuOpen(true);
    });
    this.recentMenuWrap?.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).key === "Escape") {
        event.preventDefault();
        this.setRecentMenuOpen(false);
        this.recentTrigger?.focus();
      }
    });
    this.exportMenuWrap?.addEventListener("pointerenter", () => {
      if (this.exportTrigger?.disabled) return;
      this.setRecentMenuOpen(false);
      this.setExportMenuOpen(true);
    });
    this.exportMenuWrap?.addEventListener("pointerleave", () => this.setExportMenuOpen(false));
    this.exportMenuWrap?.addEventListener("focusin", () => {
      if (this.exportTrigger?.disabled) return;
      this.setRecentMenuOpen(false);
      this.setExportMenuOpen(true);
    });
    this.exportMenuWrap?.addEventListener("focusout", (event) => {
      const nextTarget = (event as FocusEvent).relatedTarget;
      if (!(nextTarget instanceof Node) || !this.exportMenuWrap?.contains(nextTarget)) this.setExportMenuOpen(false);
    });
    this.exportTrigger?.addEventListener("click", () => {
      if (this.exportTrigger?.disabled) return;
      this.setRecentMenuOpen(false);
      this.setExportMenuOpen(this.exportSubmenu?.hidden ?? true);
    });
    this.exportMenuWrap?.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).key === "Escape") {
        event.preventDefault();
        this.setExportMenuOpen(false);
        this.exportTrigger?.focus();
      }
    });
    this.optional<HTMLButtonElement>("#clear-recent")?.addEventListener("click", () => this.clearRecentPaths());
    this.optional<HTMLButtonElement>("#menu-open")?.addEventListener("click", () => { this.setMenuOpen(false); void this.openPicker(); });
    this.optional<HTMLButtonElement>("#menu-new")?.addEventListener("click", () => { this.setMenuOpen(false); void this.openPicker(); });
    this.optional<HTMLButtonElement>("#menu-toggle-sidebar")?.addEventListener("click", () => { this.setMenuOpen(false); this.toggleSidebar(); });
    this.optional<HTMLButtonElement>("#menu-zoom-in")?.addEventListener("click", () => { this.setMenuOpen(false); this.changeZoom(0.1); });
    this.optional<HTMLButtonElement>("#menu-zoom-out")?.addEventListener("click", () => { this.setMenuOpen(false); this.changeZoom(-0.1); });
    this.optional<HTMLButtonElement>("#menu-rotate-left")?.addEventListener("click", () => { this.setMenuOpen(false); this.rotateCurrentView(-90); });
    this.optional<HTMLButtonElement>("#menu-rotate-right")?.addEventListener("click", () => { this.setMenuOpen(false); this.rotateCurrentView(90); });
    for (const format of ["png", "jpg", "pdf"] as const) {
      this.optional<HTMLButtonElement>(`#menu-export-${format}`)?.addEventListener("click", () => {
        this.setMenuOpen(false);
        void this.exportCurrentPage(format);
      });
    }
    this.optional<HTMLButtonElement>("#menu-print")?.addEventListener("click", () => { this.setMenuOpen(false); this.openPrintDialog(); });
    this.optional<HTMLButtonElement>("#menu-settings")?.addEventListener("click", () => { this.setMenuOpen(false); this.showDialog("#settings-dialog"); });
    this.optional<HTMLButtonElement>("#menu-about")?.addEventListener("click", () => { this.setMenuOpen(false); this.showDialog("#about-dialog"); });
    this.optional<HTMLButtonElement>("#menu-help")?.addEventListener("click", () => { this.setMenuOpen(false); this.showDialog("#help-dialog"); });

    this.appDocument().querySelectorAll<HTMLInputElement>('input[name="print-scope"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        this.updatePrintScopeControls();
        this.updatePrintRangeSummary();
      });
    });
    this.printRangeStart.addEventListener("input", () => this.updatePrintRangeSummary());
    this.printRangeEnd.addEventListener("input", () => this.updatePrintRangeSummary());
    this.required<HTMLButtonElement>("#print-confirm").addEventListener("click", () => void this.submitPrintDocument());
    this.appDocument().querySelectorAll<HTMLElement>("[data-dialog-close]").forEach((button) => {
      button.addEventListener("click", () => this.closeDialog(button.closest("dialog")));
    });
    this.appDocument().querySelectorAll<HTMLButtonElement>("[data-option-info]").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        const descriptionId = button.getAttribute("aria-controls");
        if (!descriptionId) return;
        const description = this.optional<HTMLElement>(`#${descriptionId}`);
        if (!description) return;
        const cardWrap = button.closest<HTMLElement>(".radio-card-wrap");
        if (cardWrap) {
          const nextOpen = !cardWrap.classList.contains("info-open");
          cardWrap.classList.toggle("info-open", nextOpen);
          button.setAttribute("aria-expanded", String(nextOpen));
        } else {
          description.hidden = !description.hidden;
          button.setAttribute("aria-expanded", String(!description.hidden));
        }
      });
    });
    this.appDocument().querySelectorAll<HTMLDialogElement>(".app-dialog").forEach((dialog) => {
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog && dialog.id !== "password-dialog") this.closeDialog(dialog);
      });
    });
    if (this.bridge.isDesktop) {
      this.appDocument().querySelectorAll<HTMLAnchorElement>(".about-link, .license-link").forEach((anchor) => {
        anchor.addEventListener("click", (event) => {
          const href = anchor.getAttribute("href");
          if (!href) return;
          event.preventDefault();
          void this.bridge.invoke("open_external_url", { url: href }).catch(() => undefined);
        });
      });
    }
    this.appDocument().addEventListener("pointerdown", (event) => {
      const target = event.target;
      if (this.menuPanel && this.menuButton && target instanceof Node
        && !this.menuPanel.contains(target) && !this.menuButton.contains(target)) {
        this.setMenuOpen(false);
      }
      if (this.tabSwitcherMenu && this.tabSwitcherButton && target instanceof Node
        && !this.tabSwitcherMenu.contains(target) && !this.tabSwitcherButton.contains(target)) {
        this.setTabSwitcherOpen(false);
      }
    });
    this.appDocument().addEventListener("keydown", (event) => this.handleKeyboardShortcuts(event as KeyboardEvent));
    this.previousButton.addEventListener("click", () => this.navigateToPage(this.pageIndex - 1));
    this.nextButton.addEventListener("click", () => this.navigateToPage(this.pageIndex + 1));
    this.viewer.addEventListener("scroll", () => this.scheduleViewportPageRender());
    this.viewer.addEventListener("wheel", (event) => {
      const we = event as WheelEvent;
      if (we.ctrlKey && this.current) {
        we.preventDefault();
        this.changeZoom(we.deltaY < 0 ? 0.1 : -0.1);
      }
    }, { passive: false });
    this.pageNumber.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); this.jumpToEnteredPage(); }
    });
    this.pageNumber.addEventListener("change", () => this.jumpToEnteredPage());
    this.pageNumber.addEventListener("blur", () => this.resetPageInput());
    this.bookmarkButton.addEventListener("click", () => void this.toggleBookmark());
    this.bookmarksToggle.addEventListener("click", () => this.toggleBookmarksPanel());
    this.required<HTMLButtonElement>("#bookmarks-panel-close").addEventListener("click", () => this.setBookmarksPanel(false));

    // Floating Find Bar
    this.required<HTMLButtonElement>("#search-panel-close").addEventListener("click", () => this.closeFindBar());
    this.searchForm.addEventListener("submit", (event) => {
      event.preventDefault();
      if (this.searchInput.value.trim() === this.activeSearchQuery && this.searchMatches.length > 0) {
        if (!this.activeSearchMatchFocused && this.activeSearchMatchIndex >= 0) {
          this.focusSearchMatch(this.activeSearchMatchIndex);
        } else {
          this.stepSearchMatch(1);
        }
      } else {
        this.startSearch(true);
      }
    });
    this.searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.closeFindBar();
      } else if (event.key === "Enter" && event.shiftKey && this.searchMatches.length > 0) {
        event.preventDefault();
        this.stepSearchMatch(-1);
      }
    });
    this.searchInput.addEventListener("input", () => this.startSearch(false));
    this.searchMatchCase.addEventListener("change", () => this.startSearch(true));
    this.searchWholeWord.addEventListener("change", () => this.startSearch(true));
    this.searchPrevButton?.addEventListener("click", () => this.stepSearchMatch(-1));
    this.searchNextButton?.addEventListener("click", () => this.stepSearchMatch(1));
    this.searchListToggle?.addEventListener("click", () => {
      const show = this.searchResults.hidden;
      this.searchResults.hidden = !show;
      this.searchListToggle?.setAttribute("aria-expanded", String(show));
    });

    // Context menus & text selection
    this.appDocument().addEventListener("pointerdown", () => {
      this.hideTabContextMenu();
      this.hidePageContextMenu();
    });
    this.appDocument().addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key === "Escape") {
        this.hideTabContextMenu();
        this.hidePageContextMenu();
        this.setTabSwitcherOpen(false);
      }
    }, true);
    this.tabContextMenu?.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-action]");
      if (!btn || !this.tabContextMenu?.dataset.tabId) return;
      this.handleTabContextAction(btn.dataset.action!, this.tabContextMenu.dataset.tabId);
    });
    this.tabContextMenu?.addEventListener("pointerdown", (e) => e.stopPropagation());

    this.pageContextMenu?.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.pageCtxSubmenuWrap?.addEventListener("pointerenter", () => this.setPageCtxSubmenuOpen(true));
    this.pageCtxSubmenuWrap?.addEventListener("pointerleave", () => this.setPageCtxSubmenuOpen(false));
    this.pageCtxSaveTrigger?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setPageCtxSubmenuOpen(this.pageCtxSaveSubmenu?.hidden ?? true);
    });
    this.pageContextMenu?.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-page-action]");
      if (!btn || !this.pageContextMenu?.dataset.pageIndex) return;
      const targetPage = Number(this.pageContextMenu.dataset.pageIndex);
      this.handlePageContextAction(btn.dataset.pageAction!, targetPage);
    });
    this.viewer.addEventListener("contextmenu", (e) => {
      if (!this.current || !this.pageContextMenu) return;
      const me = e as MouseEvent;
      const target = me.target instanceof Element ? me.target : null;
      const slot = target?.closest<HTMLElement>(".page-slot");
      if (!slot) return;
      me.preventDefault();
      const idx = Number(slot.dataset.pageIndex ?? this.pageIndex);
      if (Number.isInteger(idx) && idx >= 0 && idx < this.current.page_count) {
        this.showPageContextMenu(idx, me.clientX, me.clientY);
      }
    });
    this.thumbnailList?.addEventListener("contextmenu", (e) => {
      if (!this.current || !this.pageContextMenu) return;
      const me = e as MouseEvent;
      const target = me.target instanceof Element ? me.target : null;
      const card = target?.closest<HTMLElement>(".thumbnail-card");
      if (!card) return;
      me.preventDefault();
      const idx = Number(card.dataset.thumbPage ?? this.pageIndex);
      if (Number.isInteger(idx) && idx >= 0 && idx < this.current.page_count) {
        this.showPageContextMenu(idx, me.clientX, me.clientY);
      }
    });
    this.appDocument().addEventListener("selectionchange", () => this.scheduleSelectionOverlayUpdate());
    this.viewer.addEventListener("pointermove", (e) => {
      if ((e as PointerEvent).buttons === 1) this.scheduleSelectionOverlayUpdate();
    });
    this.appDocument().addEventListener("pointerup", () => this.updateSelectionOverlay());
    this.viewer.addEventListener("scroll", () => {
      this.hidePageContextMenu();
      this.scheduleSelectionOverlayUpdate();
    }, { passive: true });
    this.appDocument().defaultView?.addEventListener("resize", () => {
      this.syncOverlayLayerLayouts();
      this.scheduleSelectionOverlayUpdate();
      this.updateTabOverflowButtons();
    });
  }

  private wireSidebarEvents(): void {
    this.sidebarToggle?.addEventListener("click", () => this.toggleSidebar());
    this.optional<HTMLButtonElement>("#sidebar-close")?.addEventListener("click", () => this.setSidebarOpen(false, true));
    this.appDocument().querySelectorAll<HTMLButtonElement>("[data-sidebar-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.sidebarTab as SidebarTab | undefined;
        if (tab) this.selectSidebarTab(tab);
      });
    });
  }

  private wireTabBarEvents(): void {
    this.tabScrollLeft?.addEventListener("click", () => {
      this.tabStrip?.scrollBy({ left: -240, behavior: "smooth" });
    });
    this.tabScrollRight?.addEventListener("click", () => {
      this.tabStrip?.scrollBy({ left: 240, behavior: "smooth" });
    });
    this.tabStrip?.addEventListener("scroll", () => this.updateTabOverflowButtons(), { passive: true });
    this.tabStrip?.addEventListener("wheel", (e) => {
      const we = e as WheelEvent;
      if (Math.abs(we.deltaY) > Math.abs(we.deltaX) && this.tabStrip) {
        this.tabStrip.scrollLeft += we.deltaY;
      }
    }, { passive: true });
    this.tabSwitcherButton?.addEventListener("click", () => {
      this.setTabSwitcherOpen(this.tabSwitcherMenu?.hidden ?? true);
    });
    this.tabSwitcherFilter?.addEventListener("input", () => this.renderTabSwitcherList());
  }

  private wireSettingsEvents(): void {
    const qualityToggle = this.optional<HTMLInputElement>("#high-quality-rendering");
    if (qualityToggle) {
      qualityToggle.checked = this.highQualityRendering;
      qualityToggle.addEventListener("change", () => this.setHighQualityRendering(qualityToggle.checked));
    }
    this.appDocument().querySelectorAll<HTMLInputElement>('input[name="render-mode"]').forEach((radio) => {
      radio.checked = radio.value === this.renderMode;
      radio.addEventListener("change", () => {
        if (radio.checked) this.setRenderMode(radio.value);
      });
    });
    this.appDocument().querySelectorAll<HTMLInputElement>('input[name="reading-filter"]').forEach((radio) => {
      radio.checked = radio.value === this.readingFilter;
      radio.addEventListener("change", () => {
        if (radio.checked) this.applyReadingFilter(radio.value as ReadingFilter, true);
      });
    });
    this.appDocument().querySelectorAll<HTMLButtonElement>("[data-settings-pane]").forEach((navBtn) => {
      navBtn.addEventListener("click", () => {
        const target = navBtn.dataset.settingsPane;
        if (!target) return;
        this.appDocument().querySelectorAll<HTMLButtonElement>("[data-settings-pane]").forEach((b) => {
          b.setAttribute("aria-selected", String(b === navBtn));
        });
        this.appDocument().querySelectorAll<HTMLElement>(".settings-pane").forEach((pane) => {
          pane.hidden = pane.id !== `settings-pane-${target}`;
        });
      });
    });
    if (!this.bridge.isDesktop) {
      const winNav = this.optional<HTMLElement>("#settings-nav-windows");
      if (winNav) winNav.hidden = true;
    }
  }

  private wirePasswordEvents(): void {
    const dialog = this.optional<HTMLDialogElement>("#password-dialog");
    const form = this.optional<HTMLFormElement>("#password-form");
    const input = this.optional<HTMLInputElement>("#pdf-password-input");
    const toggle = this.optional<HTMLButtonElement>("#pdf-password-toggle");
    const cancel = () => this.cancelPasswordPrompt();

    dialog?.addEventListener("cancel", (event) => {
      event.preventDefault();
      cancel();
    });
    this.optional<HTMLButtonElement>("#password-cancel")?.addEventListener("click", cancel);
    this.optional<HTMLButtonElement>("#password-cancel-x")?.addEventListener("click", cancel);
    toggle?.addEventListener("click", () => {
      if (!input) return;
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      toggle.textContent = showing ? "Show" : "Hide";
      toggle.setAttribute("aria-pressed", String(!showing));
    });
    form?.addEventListener("submit", (event) => {
      event.preventDefault();
      const tabId = this.pendingPasswordTabId;
      const password = input?.value ?? "";
      if (!tabId || !password) return;
      const tab = this.tabs.find((t) => t.id === tabId);
      if (!tab) {
        this.closeDialog(this.optional<HTMLDialogElement>("#password-dialog"));
        return;
      }
      tab.password = password;
      this.closeDialog(this.optional<HTMLDialogElement>("#password-dialog"));
      void this.activateTab(tab.id, true);
    });
  }

  private wireUpdaterEvents(): void {
    const autoToggle = this.optional<HTMLInputElement>("#auto-update-toggle");
    if (autoToggle) {
      autoToggle.checked = this.autoUpdateEnabled;
      autoToggle.addEventListener("change", () => {
        this.autoUpdateEnabled = autoToggle.checked;
        try { this.safeStorage()?.setItem(AUTO_UPDATE_CHECK_KEY, String(autoToggle.checked)); } catch { /* ignore */ }
      });
    }
    this.optional<HTMLButtonElement>("#menu-check-updates")?.addEventListener("click", () => {
      this.setMenuOpen(false);
      void this.checkForUpdates(true);
    });
    this.optional<HTMLButtonElement>("#about-check-updates")?.addEventListener("click", () => {
      this.closeDialog(this.optional<HTMLDialogElement>("#about-dialog"));
      void this.checkForUpdates(true);
    });
    this.optional<HTMLButtonElement>("#settings-check-updates")?.addEventListener("click", () => {
      void this.checkForUpdates(true);
    });
    this.optional<HTMLButtonElement>("#update-skip")?.addEventListener("click", () => {
      if (this.latestUpdateInfo?.latest_version) {
        try { this.safeStorage()?.setItem(SKIPPED_UPDATE_VERSION_KEY, this.latestUpdateInfo.latest_version); } catch { /* ignore */ }
      }
      this.closeDialog(this.optional<HTMLDialogElement>("#update-dialog"));
    });
    this.optional<HTMLButtonElement>("#update-open-release")?.addEventListener("click", () => {
      const url = this.latestUpdateInfo?.release_url;
      if (url) void this.bridge.invoke("open_external_url", { url }).catch(() => undefined);
    });
    this.optional<HTMLButtonElement>("#update-install")?.addEventListener("click", () => {
      void this.downloadAndInstallUpdate();
    });

    if (this.bridge.isDesktop && this.autoUpdateEnabled) {
      this.appDocument().defaultView?.setTimeout(() => {
        void this.checkForUpdates(false);
      }, 3_000);
    }
  }

  private optional<T extends HTMLElement = HTMLElement>(selector: string): T | null {
    return this.root.querySelector<T>(selector);
  }

  private required<T extends HTMLElement>(selector: string): T {
    const element = this.root.querySelector<T>(selector);
    if (!element) throw new Error(`Missing UI element ${selector}`);
    return element;
  }

  private appDocument(): Document {
    return this.bootstrapImage.ownerDocument;
  }

  private safeStorage(): Storage | undefined {
    try { return this.appDocument().defaultView?.localStorage; } catch { return undefined; }
  }

  // ---------------------------------------------------------------------------
  // Reading Page Filter (Normal / Dark / Sepia)
  // ---------------------------------------------------------------------------
  private cycleReadingFilter(): void {
    const order: ReadingFilter[] = ["normal", "dark", "sepia"];
    const next = order[(order.indexOf(this.readingFilter) + 1) % order.length] ?? "normal";
    this.applyReadingFilter(next, false);
  }

  private applyReadingFilter(filter: ReadingFilter, _persist: boolean): void {
    this.readingFilter = filter;
    this.appDocument().documentElement.dataset.readingFilter = filter;
    const labels: Record<ReadingFilter, string> = {
      normal: "Normal",
      dark: "Dark page",
      sepia: "Warm sepia",
    };
    if (this.readingFilterToggle) {
      this.readingFilterToggle.dataset.filter = filter;
      this.readingFilterToggle.setAttribute("aria-label", `Reading page filter: ${labels[filter]}`);
      this.readingFilterToggle.title = `Page filter: ${labels[filter]} (click to cycle)`;
    }
    if (this.readingFilterBadge) {
      this.readingFilterBadge.hidden = filter === "normal";
      this.readingFilterBadge.textContent = filter === "dark" ? "Night page" : filter === "sepia" ? "Warm sepia" : "";
    }
    this.appDocument().querySelectorAll<HTMLInputElement>('input[name="reading-filter"]').forEach((radio) => {
      radio.checked = radio.value === filter;
    });
  }

  // ---------------------------------------------------------------------------
  // Sidebar (Thumbnails, Outline / TOC, Bookmarks)
  // ---------------------------------------------------------------------------
  private toggleSidebar(): void {
    if (!this.navSidebar || !this.current) return;
    this.setSidebarOpen(this.navSidebar.hidden, true);
  }

  private setSidebarOpen(open: boolean, rememberPreference = false): void {
    if (!this.navSidebar) return;
    if (rememberPreference) this.sidebarPreferredOpen = open;
    const shouldOpen = open && Boolean(this.current);
    this.navSidebar.hidden = !shouldOpen;
    this.sidebarToggle?.setAttribute("aria-expanded", String(shouldOpen));
    if (shouldOpen) {
      this.selectSidebarTab(this.activeSidebarTab);
    } else {
      this.bookmarksToggle.setAttribute("aria-expanded", "false");
    }
  }

  private selectSidebarTab(tab: SidebarTab): void {
    this.activeSidebarTab = tab;
    this.appDocument().querySelectorAll<HTMLButtonElement>("[data-sidebar-tab]").forEach((btn) => {
      btn.setAttribute("aria-selected", String(btn.dataset.sidebarTab === tab));
    });
    const thumbPane = this.optional("#thumbnails-pane");
    const outlinePane = this.optional("#outline-pane");
    if (thumbPane) thumbPane.hidden = tab !== "thumbnails";
    if (outlinePane) outlinePane.hidden = tab !== "outline";
    this.bookmarksPanel.hidden = tab !== "bookmarks";
    this.bookmarksToggle.setAttribute("aria-expanded", String(!this.navSidebar?.hidden && tab === "bookmarks"));

    if (tab === "thumbnails" && this.current) {
      this.populateThumbnails(this.current);
    } else if (tab === "outline" && this.current) {
      void this.loadOutline(this.current);
    } else if (tab === "bookmarks") {
      this.renderBookmarks();
    }
  }

  private clearThumbnails(): void {
    this.thumbnailObserver?.disconnect();
    this.thumbnailObserver = undefined;
    this.thumbnailQueue.length = 0;
    this.thumbnailRendering = false;
    const revoke = this.bridge.revokeObjectURL ?? URL.revokeObjectURL.bind(URL);
    for (const url of this.thumbnailUrls.values()) revoke(url);
    this.thumbnailUrls.clear();
    this.thumbnailList?.replaceChildren();
  }

  private populateThumbnails(doc: OpenPdfResult): void {
    if (!this.thumbnailList) return;
    if (this.thumbnailList.children.length === doc.page_count) {
      this.highlightActiveThumbnail();
      return;
    }
    this.clearThumbnails();
    const documentObj = this.appDocument();
    const ratio = `${doc.page_width_points} / ${doc.page_height_points}`;
    for (let i = 0; i < doc.page_count; i++) {
      const card = documentObj.createElement("button");
      card.type = "button";
      card.className = "thumbnail-card";
      card.dataset.thumbPage = String(i);
      const frame = documentObj.createElement("div");
      frame.className = "thumbnail-frame";
      frame.style.aspectRatio = ratio;
      const placeholder = documentObj.createElement("div");
      placeholder.className = "thumbnail-placeholder";
      frame.append(placeholder);
      const label = documentObj.createElement("span");
      label.className = "thumbnail-label";
      label.textContent = String(i + 1);
      card.append(frame, label);
      card.addEventListener("click", () => this.navigateToPage(i));
      this.thumbnailList.append(card);
    }
    this.highlightActiveThumbnail();

    if (typeof IntersectionObserver !== "undefined") {
      this.thumbnailObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const idx = Number((entry.target as HTMLElement).dataset.thumbPage);
            if (Number.isInteger(idx)) this.enqueueThumbnail(idx);
          }
        },
        { root: this.thumbnailList.parentElement, rootMargin: "240px 0px" },
      );
      this.thumbnailList.querySelectorAll<HTMLElement>(".thumbnail-card").forEach((el) => {
        this.thumbnailObserver?.observe(el);
      });
    } else {
      for (let i = 0; i < Math.min(doc.page_count, 8); i++) this.enqueueThumbnail(i);
    }
  }

  private highlightActiveThumbnail(): void {
    if (!this.thumbnailList) return;
    this.thumbnailList.querySelectorAll<HTMLElement>(".thumbnail-card").forEach((card) => {
      const isCurrent = Number(card.dataset.thumbPage) === this.pageIndex;
      if (isCurrent) card.setAttribute("aria-current", "page");
      else card.removeAttribute("aria-current");
    });
  }

  private enqueueThumbnail(pageIndex: number): void {
    if (this.thumbnailUrls.has(pageIndex) || this.thumbnailQueue.includes(pageIndex)) return;
    this.thumbnailQueue.push(pageIndex);
    if (!this.thumbnailRendering) void this.drainThumbnailQueue();
  }

  private async drainThumbnailQueue(): Promise<void> {
    if (this.thumbnailRendering) return;
    this.thumbnailRendering = true;
    try {
      while (this.thumbnailQueue.length > 0) {
        const doc = this.current;
        if (!doc || this.navSidebar?.hidden || this.activeSidebarTab !== "thumbnails") break;
        if (this.activeRequestToken !== undefined || this.prefetchTask !== undefined) {
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
          continue;
        }
        const pageIndex = this.thumbnailQueue.shift()!;
        if (this.thumbnailUrls.has(pageIndex)) continue;
        const generationToken = this.generationToken;
        try {
          const [width, height] = targetDimensions(170, doc.page_width_points, doc.page_height_points);
          const buffer = await this.bridge.invoke<ArrayBuffer>("render_page", {
            requestToken: crypto.randomUUID(),
            documentId: doc.document_id,
            generation: doc.generation,
            pageIndex,
            width,
            height,
            zoom: 1,
          });
          if (generationToken !== this.generationToken || this.current?.document_id !== doc.document_id) break;
          const parsed = parseRenderResponse(buffer, {
            documentId: doc.document_id,
            generation: doc.generation,
            pageIndex,
            tabId: uuidBytes(doc.document_id),
          });
          const blob = new Blob([parsed.png.slice().buffer as ArrayBuffer], { type: "image/png" });
          const url = (this.bridge.createObjectURL ?? URL.createObjectURL.bind(URL))(blob);
          this.evictOldestThumbnails();
          this.thumbnailUrls.set(pageIndex, url);
          const card = this.thumbnailList?.querySelector<HTMLElement>(`[data-thumb-page="${pageIndex}"]`);
          const frame = card?.querySelector<HTMLElement>(".thumbnail-frame");
          if (frame) {
            const img = this.appDocument().createElement("img");
            img.src = url;
            img.alt = `Thumbnail page ${pageIndex + 1}`;
            frame.replaceChildren(img);
          }
        } catch (error) {
          if (errorMessage(error).includes("Render queue is full")
            && generationToken === this.generationToken
            && this.current?.document_id === doc.document_id) {
            this.thumbnailQueue.unshift(pageIndex);
            await new Promise<void>((resolve) => setTimeout(resolve, 150));
          }
          // Other thumbnail failures are non-fatal.
        }
      }
    } finally {
      this.thumbnailRendering = false;
    }
  }

  private evictOldestThumbnails(): void {
    const revoke = this.bridge.revokeObjectURL ?? URL.revokeObjectURL.bind(URL);
    while (this.thumbnailUrls.size >= THUMBNAIL_CACHE_MAX) {
      const oldest = this.thumbnailUrls.keys().next().value;
      if (oldest === undefined) break;
      const url = this.thumbnailUrls.get(oldest)!;
      this.thumbnailUrls.delete(oldest);
      revoke(url);
      const frame = this.thumbnailList?.querySelector<HTMLElement>(`[data-thumb-page="${oldest}"] .thumbnail-frame`);
      if (frame) {
        const placeholder = this.appDocument().createElement("div");
        placeholder.className = "thumbnail-placeholder";
        frame.replaceChildren(placeholder);
      }
    }
  }

  private async loadOutline(doc: OpenPdfResult): Promise<void> {
    if (!this.outlineList || this.outlineLoaded) return;
    this.outlineLoaded = true;
    try {
      const buffer = await this.bridge.invoke<ArrayBuffer>("get_outline", {
        documentId: doc.document_id,
        generation: doc.generation,
      });
      if (this.current?.document_id !== doc.document_id || this.current.generation !== doc.generation) return;
      this.outlineItems = parseOutlineBuffer(buffer);
      this.renderOutline();
    } catch {
      this.outlineItems = [];
      this.renderOutline();
    }
  }

  private renderOutline(): void {
    if (!this.outlineList) return;
    this.outlineList.replaceChildren();
    if (this.outlineEmpty) this.outlineEmpty.hidden = this.outlineItems.length > 0;
    const documentObj = this.appDocument();
    for (const item of this.outlineItems) {
      const li = documentObj.createElement("li");
      const btn = documentObj.createElement("button");
      btn.type = "button";
      btn.className = "outline-item-btn";
      btn.style.paddingLeft = `${8 + Math.min(item.depth, 6) * 14}px`;
      btn.disabled = item.pageIndex === null;
      const title = documentObj.createElement("span");
      title.className = "outline-title";
      title.textContent = item.title;
      btn.append(title);
      if (item.pageIndex !== null) {
        const pg = documentObj.createElement("span");
        pg.className = "outline-page";
        pg.textContent = String(item.pageIndex + 1);
        btn.append(pg);
        const dest = item.pageIndex;
        btn.addEventListener("click", () => this.navigateToPage(dest));
      }
      li.append(btn);
      this.outlineList.append(li);
    }
  }

  // ---------------------------------------------------------------------------
  // Tabs, Overflow Scroll & All-Tabs Switcher
  // ---------------------------------------------------------------------------
  private renderTabs(): void {
    if (!this.tabStrip) return;
    this.tabStrip.querySelectorAll(".tab-item").forEach((item) => item.remove());
    if (this.tabsEmpty) this.tabsEmpty.hidden = this.tabs.length > 0;
    const doc = this.appDocument();
    for (let i = 0; i < this.tabs.length; i++) {
      const tab = this.tabs[i]!;
      const item = doc.createElement("div");
      item.className = "tab-item";
      item.dataset.tabId = tab.id;
      item.draggable = true;
      const active = tab.id === this.activeTabId;
      item.classList.toggle("active", active);

      const select = doc.createElement("button");
      select.type = "button";
      select.className = "document-tab";
      select.setAttribute("role", "tab");
      select.setAttribute("aria-selected", String(active));
      select.setAttribute("aria-controls", "viewer");
      select.title = tab.path;
      const title = doc.createElement("span");
      title.className = "document-tab-title";
      title.textContent = tab.name;
      select.append(title);
      select.addEventListener("click", () => void this.activateTab(tab.id));

      const close = doc.createElement("button");
      close.type = "button";
      close.className = "document-tab-close";
      close.textContent = "×";
      close.title = "Close " + tab.name;
      close.setAttribute("aria-label", "Close tab " + tab.name);
      close.addEventListener("click", (event) => {
        event.stopPropagation();
        void this.closeTabById(tab.id);
      });

      item.addEventListener("dragstart", (e) => {
        const de = e as DragEvent;
        this.tabDragState = { tabId: tab.id, originIndex: this.tabs.indexOf(tab), startX: de.clientX, currentIndex: this.tabs.indexOf(tab) };
        item.classList.add("dragging");
        de.dataTransfer?.setData("text/plain", tab.id);
      });
      item.addEventListener("dragend", () => { item.classList.remove("dragging"); this.tabDragState = undefined; });
      item.addEventListener("dragover", (e) => {
        e.preventDefault();
        const ds = this.tabDragState;
        if (!ds || ds.tabId === tab.id) return;
        const targetIndex = this.tabs.indexOf(tab);
        if (targetIndex < 0 || targetIndex === ds.currentIndex) return;
        const [moved] = this.tabs.splice(ds.currentIndex, 1);
        if (moved) { this.tabs.splice(targetIndex, 0, moved); ds.currentIndex = targetIndex; }
        this.renderTabs();
        this.persistSession();
      });
      item.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.showTabContextMenu(tab.id, (e as MouseEvent).clientX, (e as MouseEvent).clientY);
      });

      item.append(select, close);
      this.tabStrip.insertBefore(item, this.newTabButton);
      if (active && typeof item.scrollIntoView === "function") {
        item.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
      }
    }
    if (this.tabCountBadge) this.tabCountBadge.textContent = String(this.tabs.length);
    if (this.tabSwitcherButton) this.tabSwitcherButton.hidden = this.tabs.length <= 1;
    this.updateTabOverflowButtons();
    if (this.tabSwitcherMenu && !this.tabSwitcherMenu.hidden) this.renderTabSwitcherList();
  }

  private updateTabOverflowButtons(): void {
    if (!this.tabStrip || !this.tabScrollLeft || !this.tabScrollRight) return;
    const overflowing = this.tabStrip.scrollWidth > this.tabStrip.clientWidth + 4;
    this.tabScrollLeft.hidden = !overflowing;
    this.tabScrollRight.hidden = !overflowing;
    if (overflowing) {
      this.tabScrollLeft.disabled = this.tabStrip.scrollLeft <= 1;
      this.tabScrollRight.disabled = this.tabStrip.scrollLeft + this.tabStrip.clientWidth >= this.tabStrip.scrollWidth - 2;
    }
  }

  private setTabSwitcherOpen(open: boolean): void {
    if (!this.tabSwitcherMenu) return;
    this.tabSwitcherMenu.hidden = !open;
    this.tabSwitcherButton?.setAttribute("aria-expanded", String(open));
    if (open) {
      if (this.tabSwitcherFilter) this.tabSwitcherFilter.value = "";
      this.renderTabSwitcherList();
      this.tabSwitcherFilter?.focus();
    }
  }

  private renderTabSwitcherList(): void {
    if (!this.tabSwitcherList) return;
    const filter = (this.tabSwitcherFilter?.value ?? "").trim().toLowerCase();
    this.tabSwitcherList.replaceChildren();
    const doc = this.appDocument();
    const filtered = this.tabs.filter((t) =>
      !filter || t.name.toLowerCase().includes(filter) || t.path.toLowerCase().includes(filter),
    );
    if (filtered.length === 0) {
      const empty = doc.createElement("p");
      empty.className = "recent-empty";
      empty.textContent = "No matching tabs";
      this.tabSwitcherList.append(empty);
      return;
    }
    for (const tab of filtered) {
      const row = doc.createElement("div");
      row.className = "tab-switcher-row";
      if (tab.id === this.activeTabId) row.classList.add("active");
      const openBtn = doc.createElement("button");
      openBtn.type = "button";
      openBtn.className = "tab-switcher-open";
      openBtn.textContent = tab.name;
      openBtn.title = tab.path;
      openBtn.addEventListener("click", () => {
        this.setTabSwitcherOpen(false);
        void this.activateTab(tab.id);
      });
      const closeBtn = doc.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "document-tab-close";
      closeBtn.textContent = "×";
      closeBtn.setAttribute("aria-label", `Close ${tab.name}`);
      closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void this.closeTabById(tab.id);
      });
      row.append(openBtn, closeBtn);
      this.tabSwitcherList.append(row);
    }
  }

  private async closeTabById(tabId: string): Promise<void> {
    const index = this.tabs.findIndex((tab) => tab.id === tabId);
    if (index < 0) return;
    const closingPath = this.tabs[index]!.path;
    if (tabId === this.activeTabId) {
      await this.close();
    } else {
      this.tabs.splice(index, 1);
      this.renderTabs();
    }
    this.closedTabPaths = [closingPath, ...this.closedTabPaths.filter((p) => p !== closingPath)].slice(0, 10);
    this.persistSession();
  }

  private saveActiveTabState(): void {
    if (!this.activeTabId) return;
    const tab = this.tabs.find((item) => item.id === this.activeTabId);
    if (!tab) return;
    tab.pageIndex = this.pageIndex;
    tab.zoom = this.zoom;
    tab.rotation = this.rotation;
    tab.scrollTop = this.viewer.scrollTop;
    tab.scrollLeft = this.viewer.scrollLeft;
  }

  private persistSession(): void {
    if (!this.sessionRestoreEnabled) return;
    try {
      const storage = this.safeStorage();
      if (!storage) return;
      const session: SavedSession = {
        tabs: this.tabs.map((t) => ({ path: t.path, pageIndex: t.pageIndex, zoom: t.zoom, rotation: t.rotation })),
        activeTabPath: this.tabs.find((t) => t.id === this.activeTabId)?.path,
      };
      storage.setItem(SESSION_TABS_KEY, JSON.stringify(session));
    } catch { /* best-effort */ }
  }

  async restoreSession(): Promise<void> {
    if (!this.sessionRestoreEnabled) return;
    const { tabs, activeTabPath } = readSavedSession();
    if (tabs.length === 0) return;
    for (const saved of tabs) {
      if (this.tabs.some((t) => normalizeLocalPath(t.path) === normalizeLocalPath(saved.path))) continue;
      const tab: ReaderTab = {
        id: crypto.randomUUID().replaceAll("-", ""),
        path: saved.path,
        name: saved.path.split(/[/\\]/).at(-1) ?? saved.path,
        pageIndex: saved.pageIndex ?? 0,
        zoom: typeof saved.zoom === "number" ? saved.zoom : 1,
        rotation: normalizeRotation(saved.rotation ?? 0),
        scrollTop: 0,
        scrollLeft: 0,
      };
      this.tabs.push(tab);
    }
    this.renderTabs();
    const target = activeTabPath
      ? this.tabs.find((t) => normalizeLocalPath(t.path) === normalizeLocalPath(activeTabPath))
      : this.tabs[0];
    if (target) await this.activateTab(target.id);
  }

  private setupSessionRestoreSettings(): void {
    const toggle = this.optional<HTMLInputElement>("#session-restore-toggle");
    if (!toggle) return;
    toggle.checked = this.sessionRestoreEnabled;
    toggle.addEventListener("change", () => {
      this.sessionRestoreEnabled = toggle.checked;
      try {
        this.safeStorage()?.setItem(SESSION_RESTORE_KEY, String(toggle.checked));
        if (!toggle.checked) this.safeStorage()?.removeItem(SESSION_TABS_KEY);
      } catch { /* ignore */ }
      if (toggle.checked) this.persistSession();
    });
  }

  private recordRecentPath(path: string): void {
    this.recentPaths = [path, ...this.recentPaths.filter((item) => normalizeLocalPath(item) !== normalizeLocalPath(path))]
      .slice(0, MAX_RECENT_FILES);
    try { this.appDocument().defaultView?.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(this.recentPaths)); } catch { /* ignore */ }
    this.renderRecentMenu();
  }

  private clearRecentPaths(): void {
    this.recentPaths = [];
    try { this.appDocument().defaultView?.localStorage.removeItem(RECENT_STORAGE_KEY); } catch { /* ignore */ }
    this.renderRecentMenu();
    this.setRecentMenuOpen(true);
  }

  private renderRecentMenu(): void {
    if (this.recentList) {
      this.recentList.replaceChildren();
      if (this.recentPaths.length === 0) {
        const empty = this.appDocument().createElement("p");
        empty.className = "recent-empty";
        empty.textContent = "No recent PDFs";
        this.recentList.append(empty);
      } else {
        for (const path of this.recentPaths) {
          const button = this.appDocument().createElement("button");
          button.type = "button";
          button.className = "menu-item recent-item";
          button.setAttribute("role", "menuitem");
          button.title = path;
          button.textContent = path.split(/[\\/]/).at(-1) ?? path;
          button.addEventListener("click", () => {
            this.setMenuOpen(false);
            void this.open(path);
          });
          this.recentList.append(button);
        }
      }
    }

    const emptyWrap = this.optional("#empty-recent-wrap");
    const emptyList = this.optional("#empty-recent-list");
    if (emptyWrap && emptyList) {
      emptyList.replaceChildren();
      emptyWrap.hidden = this.recentPaths.length === 0;
      for (const path of this.recentPaths.slice(0, 5)) {
        const btn = this.appDocument().createElement("button");
        btn.type = "button";
        btn.className = "empty-recent-btn";
        btn.title = path;
        const label = this.appDocument().createElement("span");
        label.textContent = path.split(/[\\/]/).at(-1) ?? path;
        const arrow = this.appDocument().createElement("span");
        arrow.textContent = "→";
        arrow.setAttribute("aria-hidden", "true");
        btn.append(label, arrow);
        btn.addEventListener("click", () => void this.open(path));
        emptyList.append(btn);
      }
    }
  }

  private setMenuOpen(open: boolean): void {
    if (!this.menuPanel) return;
    this.menuPanel.hidden = !open;
    this.menuButton?.setAttribute("aria-expanded", String(open));
    if (!open) {
      this.setRecentMenuOpen(false);
      this.setExportMenuOpen(false);
    }
  }

  private setRecentMenuOpen(open: boolean): void {
    if (!this.recentSubmenu) return;
    this.recentSubmenu.hidden = !open;
    this.recentTrigger?.setAttribute("aria-expanded", String(open));
  }

  private setExportMenuOpen(open: boolean): void {
    if (!this.exportSubmenu) return;
    const shouldOpen = open && !(this.exportTrigger?.disabled ?? false);
    this.exportSubmenu.hidden = !shouldOpen;
    this.exportTrigger?.setAttribute("aria-expanded", String(shouldOpen));
  }

  private setPageCtxSubmenuOpen(open: boolean): void {
    if (!this.pageCtxSaveSubmenu) return;
    const shouldOpen = open && !(this.pageCtxSaveTrigger?.disabled ?? false);
    this.pageCtxSaveSubmenu.hidden = !shouldOpen;
    this.pageCtxSaveTrigger?.setAttribute("aria-expanded", String(shouldOpen));
  }

  private showPageContextMenu(pageIndex: number, x: number, y: number): void {
    const menu = this.pageContextMenu;
    if (!menu || !this.current) return;
    this.hideTabContextMenu();
    this.setMenuOpen(false);
    menu.dataset.pageIndex = String(pageIndex);

    const canExport = Boolean(this.current && this.bridge.savePageImage && !this.exportingPage);
    if (this.pageCtxSaveTrigger) this.pageCtxSaveTrigger.disabled = !canExport;
    menu.querySelectorAll<HTMLButtonElement>("[data-page-action^='export-']").forEach((btn) => {
      btn.disabled = !canExport;
    });
    this.setPageCtxSubmenuOpen(false);

    const copyBtn = this.optional<HTMLButtonElement>("#page-ctx-copy-text");
    if (copyBtn) {
      const selected = (this.appDocument().getSelection()?.toString() ?? "").trim();
      copyBtn.hidden = selected.length === 0;
    }

    const bookmarkBtn = this.optional<HTMLButtonElement>("#page-ctx-bookmark");
    if (bookmarkBtn) {
      const isBookmarked = this.bookmarks.some((b) => b.pageNumber === pageIndex + 1);
      bookmarkBtn.textContent = isBookmarked ? `Remove bookmark (page ${pageIndex + 1})` : `Bookmark page ${pageIndex + 1}`;
    }

    const vw = this.appDocument().documentElement.clientWidth || 1024;
    const vh = this.appDocument().documentElement.clientHeight || 768;
    menu.hidden = false;
    const mw = menu.offsetWidth || 200;
    const mh = menu.offsetHeight || 120;
    const left = Math.max(8, Math.min(x, vw - mw - 8));
    const top = Math.max(8, Math.min(y, vh - mh - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.classList.toggle("flip-submenu-left", left + mw + 195 > vw);
  }

  private hidePageContextMenu(): void {
    if (!this.pageContextMenu) return;
    this.pageContextMenu.hidden = true;
    this.setPageCtxSubmenuOpen(false);
  }

  private handlePageContextAction(action: string, targetPageIndex: number): void {
    this.hidePageContextMenu();
    switch (action) {
      case "export-jpg":
        void this.exportCurrentPage("jpg", targetPageIndex);
        break;
      case "export-png":
        void this.exportCurrentPage("png", targetPageIndex);
        break;
      case "export-pdf":
        void this.exportCurrentPage("pdf", targetPageIndex);
        break;
      case "copy-text": {
        const text = this.appDocument().getSelection()?.toString() ?? "";
        if (text) void navigator.clipboard.writeText(text).catch(() => undefined);
        break;
      }
      case "toggle-bookmark":
        void this.toggleBookmark(targetPageIndex);
        break;
    }
  }

  private showTabContextMenu(tabId: string, x: number, y: number): void {
    const menu = this.tabContextMenu;
    if (!menu) return;
    const index = this.tabs.findIndex((t) => t.id === tabId);
    if (index < 0) return;
    menu.dataset.tabId = tabId;
    const closeLeft = menu.querySelector<HTMLButtonElement>("[data-action='close-left']");
    const closeRight = menu.querySelector<HTMLButtonElement>("[data-action='close-right']");
    const restoreTab = menu.querySelector<HTMLButtonElement>("[data-action='restore-tab']");
    if (closeLeft) closeLeft.disabled = index === 0;
    if (closeRight) closeRight.disabled = index === this.tabs.length - 1;
    if (restoreTab) restoreTab.disabled = this.closedTabPaths.length === 0;
    const vw = this.appDocument().documentElement.clientWidth;
    const vh = this.appDocument().documentElement.clientHeight;
    menu.hidden = false;
    const mw = menu.offsetWidth || 220;
    const mh = menu.offsetHeight || 200;
    menu.style.left = Math.min(x, vw - mw - 8) + "px";
    menu.style.top = Math.min(y, vh - mh - 8) + "px";
    menu.querySelector<HTMLElement>("[data-action]")?.focus();
  }

  private hideTabContextMenu(): void {
    if (this.tabContextMenu) this.tabContextMenu.hidden = true;
  }

  private handleTabContextAction(action: string, tabId: string): void {
    const index = this.tabs.findIndex((t) => t.id === tabId);
    this.hideTabContextMenu();
    switch (action) {
      case "close": void this.closeTabById(tabId); break;
      case "close-others":
        void (async () => {
          for (const tab of [...this.tabs]) {
            if (tab.id !== tabId) await this.closeTabById(tab.id);
          }
        })();
        break;
      case "close-left":
        void (async () => {
          for (const tab of this.tabs.slice(0, index)) await this.closeTabById(tab.id);
        })();
        break;
      case "close-right":
        void (async () => {
          for (const tab of this.tabs.slice(index + 1)) await this.closeTabById(tab.id);
        })();
        break;
      case "close-all":
        void (async () => { for (const tab of [...this.tabs]) await this.closeTabById(tab.id); })();
        break;
      case "restore-tab": {
        const path = this.closedTabPaths.shift();
        if (path) void this.open(path);
        break;
      }
      case "copy-path": {
        const tab = this.tabs[index];
        if (tab) void navigator.clipboard.writeText(tab.path).catch(() => undefined);
        break;
      }
      case "open-in-explorer": {
        const tab = this.tabs[index];
        if (tab) void this.bridge.invoke("show_in_explorer", { path: tab.path }).catch(() => undefined);
        break;
      }
    }
  }

  private showDialog(selector: string): void {
    const dialog = this.optional<HTMLDialogElement>(selector);
    if (!dialog) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  private closeDialog(dialog: HTMLDialogElement | null): void {
    if (!dialog) return;
    if (typeof dialog.close === "function" && dialog.open) dialog.close();
    else dialog.removeAttribute("open");
  }

  private setupDefaultPdfAssociation(): void {
    const options = this.optional<HTMLElement>("#windows-options");
    if (!this.bridge.isDesktop) {
      if (options) options.hidden = true;
      return;
    }
    const startupPrompt = this.optional<HTMLInputElement>("#default-pdf-prompt-toggle");
    const storage = this.safeStorage();
    if (startupPrompt) {
      try { startupPrompt.checked = storage?.getItem(DEFAULT_PDF_STARTUP_PROMPT_KEY) === "true"; } catch { startupPrompt.checked = false; }
      startupPrompt.addEventListener("change", () => {
        try { storage?.setItem(DEFAULT_PDF_STARTUP_PROMPT_KEY, String(startupPrompt.checked)); } catch { /* ignore */ }
      });
    }
    this.optional<HTMLButtonElement>("#open-default-app-settings")?.addEventListener("click", () => {
      void this.openDefaultPdfSettings("#default-app-error");
    });
    this.optional<HTMLButtonElement>("#default-pdf-open-settings")?.addEventListener("click", () => {
      void this.openDefaultPdfSettings("#default-pdf-error", "#default-pdf-dialog");
    });
    this.optional<HTMLButtonElement>("#default-pdf-later")?.addEventListener("click", () => {
      this.closeDialog(this.optional<HTMLDialogElement>("#default-pdf-dialog"));
    });
    this.optional<HTMLInputElement>("#default-pdf-dont-ask")?.addEventListener("change", (event) => {
      if (!(event.currentTarget as HTMLInputElement).checked) return;
      if (startupPrompt) startupPrompt.checked = false;
      try { storage?.setItem(DEFAULT_PDF_STARTUP_PROMPT_KEY, "false"); } catch { /* ignore */ }
    });
    let firstRun = true;
    try { firstRun = storage?.getItem(DEFAULT_PDF_FIRST_RUN_SEEN_KEY) !== "true"; } catch { /* ignore */ }
    try { if (firstRun) storage?.setItem(DEFAULT_PDF_FIRST_RUN_SEEN_KEY, "true"); } catch { /* ignore */ }
    if (firstRun || startupPrompt?.checked) {
      this.appDocument().defaultView?.setTimeout(() => this.showDialog("#default-pdf-dialog"), 500);
    }
  }

  private async openDefaultPdfSettings(errorSelector: string, dialogSelector?: string): Promise<void> {
    const errorElement = this.optional<HTMLElement>(errorSelector);
    if (errorElement) errorElement.hidden = true;
    try {
      await this.bridge.invoke("open_default_pdf_settings");
      if (dialogSelector) this.closeDialog(this.optional<HTMLDialogElement>(dialogSelector));
    } catch (error) {
      if (errorElement) {
        errorElement.textContent = `Could not open Windows Default apps settings: ${errorMessage(error)}`;
        errorElement.hidden = false;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Password Prompt (Encrypted PDFs)
  // ---------------------------------------------------------------------------
  private showPasswordPrompt(tab: ReaderTab, incorrect: boolean): void {
    this.pendingPasswordTabId = tab.id;
    const docName = this.optional("#password-document-name");
    const input = this.optional<HTMLInputElement>("#pdf-password-input");
    const err = this.optional("#pdf-password-error");
    if (docName) docName.textContent = tab.name;
    if (input) {
      input.value = "";
      input.type = "password";
    }
    const toggle = this.optional<HTMLButtonElement>("#pdf-password-toggle");
    if (toggle) {
      toggle.textContent = "Show";
      toggle.setAttribute("aria-pressed", "false");
    }
    if (err) {
      err.hidden = !incorrect;
      err.textContent = incorrect ? "Incorrect password. Please try again." : "";
    }
    this.showDialog("#password-dialog");
    input?.focus();
  }

  private cancelPasswordPrompt(): void {
    const tabId = this.pendingPasswordTabId;
    this.pendingPasswordTabId = undefined;
    this.closeDialog(this.optional<HTMLDialogElement>("#password-dialog"));
    if (tabId) void this.closeTabById(tabId);
  }

  // ---------------------------------------------------------------------------
  // GitHub Releases Updater
  // ---------------------------------------------------------------------------
  async checkForUpdates(manual: boolean): Promise<void> {
    if (this.checkingUpdates) return;
    this.checkingUpdates = true;
    const settingsStatus = this.optional("#settings-update-status");
    const title = this.optional("#update-title");
    const versionRow = this.optional("#update-version-row");
    const notesWrap = this.optional("#update-notes-wrap");
    const notes = this.optional("#update-notes");
    const statusEl = this.optional("#update-status");
    const skipBtn = this.optional<HTMLButtonElement>("#update-skip");
    const openBtn = this.optional<HTMLButtonElement>("#update-open-release");
    const installBtn = this.optional<HTMLButtonElement>("#update-install");
    const closeBtn = this.optional<HTMLButtonElement>("#update-close-btn");

    if (settingsStatus) settingsStatus.textContent = "Checking GitHub Releases…";
    if (manual) {
      if (title) title.textContent = "Checking for updates…";
      if (versionRow) versionRow.hidden = true;
      if (notesWrap) notesWrap.hidden = true;
      if (statusEl) statusEl.textContent = "Contacting GitHub Releases…";
      if (skipBtn) skipBtn.hidden = true;
      if (openBtn) openBtn.hidden = true;
      if (installBtn) installBtn.hidden = true;
      if (closeBtn) closeBtn.hidden = false;
      this.showDialog("#update-dialog");
    }

    try {
      const info = await this.bridge.invoke<UpdateCheckResult>("check_for_updates");
      this.latestUpdateInfo = info;
      if (!info.update_available) {
        const msg = `You're up to date (v${info.current_version}).`;
        if (settingsStatus) settingsStatus.textContent = msg;
        if (manual) {
          if (title) title.textContent = "LitheXPDF is up to date";
          if (statusEl) statusEl.textContent = msg;
          if (openBtn) openBtn.hidden = false;
        }
        return;
      }

      if (!manual && readSkippedUpdateVersion() === info.latest_version) {
        if (settingsStatus) settingsStatus.textContent = `v${info.latest_version} available (skipped).`;
        return;
      }

      if (settingsStatus) settingsStatus.textContent = `v${info.latest_version} is available.`;
      if (title) title.textContent = `LitheXPDF v${info.latest_version} is available`;
      const curBadge = this.optional("#update-current-badge");
      const latBadge = this.optional("#update-latest-badge");
      const archBadge = this.optional("#update-arch-badge");
      if (curBadge) curBadge.textContent = `Current v${info.current_version}`;
      if (latBadge) latBadge.textContent = `Latest v${info.latest_version}`;
      if (archBadge) archBadge.textContent = `Windows ${info.arch}`;
      if (versionRow) versionRow.hidden = false;
      if (notes && notesWrap) {
        notes.textContent = info.release_notes.trim() || "View full release notes on GitHub.";
        notesWrap.hidden = false;
      }
      if (statusEl) {
        statusEl.textContent = info.asset_download_url
          ? `Ready to download ${info.asset_name}.`
          : "No direct MSI found for this architecture. Open GitHub Releases to download manually.";
      }
      if (skipBtn) skipBtn.hidden = false;
      if (openBtn) openBtn.hidden = false;
      if (installBtn) {
        installBtn.hidden = !info.asset_download_url;
        installBtn.disabled = false;
        installBtn.textContent = "Download & Install";
      }
      if (closeBtn) closeBtn.hidden = Boolean(info.asset_download_url);
      if (!manual) this.showDialog("#update-dialog");
    } catch (error) {
      const msg = errorMessage(error);
      if (settingsStatus) settingsStatus.textContent = `Update check failed: ${msg}`;
      if (manual) {
        if (title) title.textContent = "Could not check for updates";
        if (statusEl) statusEl.textContent = msg;
      }
    } finally {
      this.checkingUpdates = false;
    }
  }

  private async downloadAndInstallUpdate(): Promise<void> {
    const info = this.latestUpdateInfo;
    if (!info?.asset_download_url || !info.asset_name) return;
    const installBtn = this.optional<HTMLButtonElement>("#update-install");
    const statusEl = this.optional("#update-status");
    if (installBtn) {
      installBtn.disabled = true;
      installBtn.textContent = "Downloading…";
    }
    if (statusEl) statusEl.textContent = `Downloading ${info.asset_name}…`;
    try {
      await this.bridge.invoke<string>("download_and_launch_update", {
        downloadUrl: info.asset_download_url,
        fileName: info.asset_name,
      });
      if (statusEl) statusEl.textContent = "Installer launched. Follow Windows Installer prompts to complete the update.";
      if (installBtn) installBtn.textContent = "Installer launched";
    } catch (error) {
      if (statusEl) statusEl.textContent = `Download failed: ${errorMessage(error)}`;
      if (installBtn) {
        installBtn.disabled = false;
        installBtn.textContent = "Retry download";
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Keyboard Shortcuts & Zoom / Rotation
  // ---------------------------------------------------------------------------
  private handleKeyboardShortcuts(event: KeyboardEvent): void {
    const target = event.target;
    const isEditing = target instanceof HTMLElement
      && (target.isContentEditable || target.matches("input, textarea, select"));

    if (event.key === "F1" || (event.key === "?" && !isEditing && !event.ctrlKey && !event.metaKey && !event.altKey)) {
      event.preventDefault();
      this.showDialog("#help-dialog");
      return;
    }
    if (event.key === "F3" && this.searchMatches.length > 0) {
      event.preventDefault();
      this.stepSearchMatch(event.shiftKey ? -1 : 1);
      return;
    }
    if (!(event.ctrlKey || event.metaKey) && !event.altKey && !isEditing) {
      if (event.key === "ArrowLeft" && this.current) {
        event.preventDefault();
        this.navigateToPage(this.pageIndex - 1);
      } else if (event.key === "ArrowRight" && this.current) {
        event.preventDefault();
        this.navigateToPage(this.pageIndex + 1);
      } else if (event.key === "Home" && this.current) {
        event.preventDefault();
        this.navigateToPage(0);
      } else if (event.key === "End" && this.current) {
        event.preventDefault();
        this.navigateToPage(this.current.page_count - 1);
      } else if (event.key === "Escape" && !this.searchPanel.hidden) {
        event.preventDefault();
        this.closeFindBar();
      }
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "o") { event.preventDefault(); void this.openPicker(); }
    else if (key === "t") { event.preventDefault(); void this.openPicker(); }
    else if (key === "w") { event.preventDefault(); void this.close(); }
    else if (key === "p") { event.preventDefault(); this.openPrintDialog(); }
    else if (key === "f" && this.current) { event.preventDefault(); this.openFindBar(); }
    else if (key === "b" && this.current) { event.preventDefault(); this.toggleSidebar(); }
    else if (key === ",") { event.preventDefault(); this.showDialog("#settings-dialog"); }
    else if (key === "/") { event.preventDefault(); this.showDialog("#help-dialog"); }
    else if (key === "+" || key === "=") { event.preventDefault(); this.changeZoom(0.1); }
    else if (key === "-") { event.preventDefault(); this.changeZoom(-0.1); }
    else if (key === "0") { event.preventDefault(); this.resetZoom(); }
    else if (key === "tab" && this.tabs.length > 1) {
      event.preventDefault();
      const index = this.tabs.findIndex((tab) => tab.id === this.activeTabId);
      const direction = event.shiftKey ? -1 : 1;
      const next = this.tabs[(index + direction + this.tabs.length) % this.tabs.length];
      if (next) void this.activateTab(next.id);
    }
  }

  private applyZoom(): void {
    this.pageStack.style.width = (this.zoom * 100) + "%";
    this.pageStack.style.maxWidth = Math.round(1200 * this.zoom) + "px";
    this.pageStack.dataset.zoom = String(this.zoom);
    if (this.zoomLevel) this.zoomLevel.textContent = Math.round(this.zoom * 100) + "%";
    this.syncOverlayLayerLayouts();
  }

  private resetZoom(): void {
    if (!this.current || this.zoom === 1) return;
    this.changeZoom(1 - this.zoom);
  }

  private changeZoom(delta: number): void {
    if (!this.current) return;
    const next = Math.max(0.25, Math.min(4, Math.round((this.zoom + delta) * 100) / 100));
    if (next === this.zoom) return;
    this.zoom = next;
    this.saveActiveTabState();
    this.clearSelectionOverlay();
    this.applyZoom();
    this.updateControls();

    if (this.zoomRenderTimer !== undefined) clearTimeout(this.zoomRenderTimer);
    this.zoomRenderTimer = setTimeout(() => {
      this.zoomRenderTimer = undefined;
      if (!this.current) return;
      this.clearRenderedTextLayers();
      this.clearPrefetchCache();
      this.prefetchCapacityBlocked = false;
      this.prefetchCursor = this.pageIndex + 1;
      const top = this.viewer.scrollTop;
      const left = this.viewer.scrollLeft;
      void this.showPage(this.pageIndex, false, true);
      this.appDocument().defaultView?.requestAnimationFrame(() => {
        this.viewer.scrollTop = top;
        this.viewer.scrollLeft = left;
      });
    }, ZOOM_DEBOUNCE_MS);
  }

  private rotateCurrentView(delta: -90 | 90): void {
    if (!this.current) return;
    const slot = this.pageSlots[this.pageIndex];
    const beforeTop = slot ? slot.getBoundingClientRect().top - this.viewer.getBoundingClientRect().top + this.viewer.scrollTop : 0;
    const beforeHeight = slot?.offsetHeight ?? 0;
    const pageScrollFraction = beforeHeight > 0
      ? Math.max(0, Math.min(1, (this.viewer.scrollTop - beforeTop) / beforeHeight))
      : 0;
    this.rotation = normalizeRotation(this.rotation + delta);
    this.saveActiveTabState();
    this.clearRenderedTextLayers();
    this.applyRotationToSlots();
    this.syncOverlayLayerLayouts();
    if (this.current) {
      void this.fetchAndRenderTextLayer(this.pageIndex, this.current);
      void this.fetchAndRenderPageLinks(this.pageIndex, this.current);
      void this.refreshPageSearchHighlights(this.pageIndex);
    }
    this.appDocument().defaultView?.requestAnimationFrame(() => {
      if (slot && this.pageSlots[this.pageIndex] === slot) {
        const top = slot.getBoundingClientRect().top - this.viewer.getBoundingClientRect().top + this.viewer.scrollTop;
        this.viewer.scrollTop = top + pageScrollFraction * slot.offsetHeight;
      }
      this.saveActiveTabState();
    });
  }

  private applyRotationToSlots(): void {
    for (const slot of this.pageSlots) {
      const width = Number(slot.dataset.pageWidth);
      const height = Number(slot.dataset.pageHeight);
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) continue;
      slot.style.aspectRatio = this.rotation % 180 === 0 ? `${width} / ${height}` : `${height} / ${width}`;
    }
    for (const [pageIndex, cached] of this.pageImages) this.applyImageRotation(cached.image, pageIndex);
  }

  private applyImageRotation(image: HTMLImageElement, pageIndex: number): void {
    const slot = this.pageSlots[pageIndex];
    if (!slot) return;
    const width = Number(slot.dataset.pageWidth);
    const height = Number(slot.dataset.pageHeight);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    if (this.rotation === 0) {
      image.style.position = "";
      image.style.left = "";
      image.style.top = "";
      image.style.width = "";
      image.style.height = "";
      image.style.maxWidth = "";
      image.style.maxHeight = "";
      image.style.transform = "";
      return;
    }
    image.style.position = "absolute";
    image.style.left = "50%";
    image.style.top = "50%";
    image.style.maxWidth = "none";
    image.style.maxHeight = "none";
    image.style.width = this.rotation % 180 === 0 ? "100%" : `${(100 * width) / height}%`;
    image.style.height = this.rotation % 180 === 0 ? "auto" : `${(100 * height) / width}%`;
    image.style.transform = `translate(-50%, -50%) rotate(${this.rotation}deg)`;
  }

  // ---------------------------------------------------------------------------
  // Printing & Exporting
  // ---------------------------------------------------------------------------
  private selectedPrintScope(): PrintScope {
    const selected = this.optional<HTMLInputElement>('input[name="print-scope"]:checked')?.value;
    return selected === "allPages" || selected === "range" ? selected : "currentPage";
  }

  private openPrintDialog(): void {
    const doc = this.current;
    if (!doc) return;
    const pageCount = doc.page_count;
    const currentPage = this.pageIndex + 1;
    const scope = this.optional<HTMLInputElement>('input[name="print-scope"][value="currentPage"]');
    if (!scope) return;
    scope.checked = true;
    this.printDocumentSummary.textContent = `${this.name.textContent || "PDF document"} · ${pageCount.toLocaleString()} ${pageCount === 1 ? "page" : "pages"}`;
    this.printCurrentSummary.textContent = `Page ${currentPage.toLocaleString()} of ${pageCount.toLocaleString()}`;
    this.printAllPages.disabled = pageCount > MAX_PRINT_JOB_PAGES;
    this.printAllSummary.textContent = pageCount > MAX_PRINT_JOB_PAGES
      ? `This worker limits one print job to ${MAX_PRINT_JOB_PAGES.toLocaleString()} pages. Choose a smaller range.`
      : `Pages 1–${pageCount.toLocaleString()} of ${pageCount.toLocaleString()}`;
    for (const input of [this.printRangeStart, this.printRangeEnd]) {
      input.min = "1";
      input.max = String(pageCount);
      input.value = String(currentPage);
    }
    this.printError.hidden = true;
    this.printError.textContent = "";
    this.updatePrintScopeControls();
    this.updatePrintRangeSummary();
    this.showDialog("#print-dialog");
  }

  private updatePrintScopeControls(): void {
    const isRange = this.selectedPrintScope() === "range";
    this.printRangeStart.disabled = !isRange;
    this.printRangeEnd.disabled = !isRange;
  }

  private updatePrintRangeSummary(): void {
    const start = Number(this.printRangeStart.value);
    const end = Number(this.printRangeEnd.value);
    const pageCount = this.current?.page_count ?? 0;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > pageCount) {
      this.printRangeSummary.textContent = `Enter a range from 1 to ${pageCount.toLocaleString()} pages`;
      return;
    }
    this.printRangeSummary.textContent = `Pages ${start.toLocaleString()}–${end.toLocaleString()} of ${pageCount.toLocaleString()} · ${end - start + 1} ${(end - start + 1) === 1 ? "page" : "pages"}`;
  }

  private async exportCurrentPage(format: PageImageFormat, targetPageIndex = this.pageIndex): Promise<void> {
    const doc = this.current;
    const save = this.bridge.savePageImage;
    if (!doc || !save || this.exportingPage) return;
    if (!Number.isInteger(targetPageIndex) || targetPageIndex < 0 || targetPageIndex >= doc.page_count) return;
    const index = targetPageIndex;
    const generationToken = this.generationToken;
    const isCurrent = () => generationToken === this.generationToken
      && this.current?.document_id === doc.document_id && this.current.generation === doc.generation;
    this.exportingPage = true;
    this.updateControls();
    this.clearError();
    this.status.textContent = "Exporting page…";
    try {
      let data: ArrayBuffer;
      if (format === "pdf") {
        data = await this.bridge.invoke<ArrayBuffer>("export_page_pdf", {
          documentId: doc.document_id,
          generation: doc.generation,
          pageIndex: index,
        });
        if (!isCurrent()) return;
      } else {
        const [width, height] = targetDimensions(doc.page_width_points * 2, doc.page_width_points, doc.page_height_points);
        const buffer = await this.bridge.invoke<ArrayBuffer>("render_page", {
          requestToken: crypto.randomUUID(), documentId: doc.document_id, generation: doc.generation,
          pageIndex: index, width, height, zoom: 1,
        });
        if (!isCurrent()) return;
        const parsed = parseRenderResponse(buffer, {
          documentId: doc.document_id, generation: doc.generation, pageIndex: index,
          tabId: uuidBytes(doc.document_id),
        });
        data = parsed.png.slice().buffer as ArrayBuffer;
        if (format === "jpg") data = await encodePageJpeg(data, this.appDocument());
        if (!isCurrent()) return;
      }
      const activeTab = this.tabs.find((tab) => tab.id === this.activeTabId);
      const documentName = activeTab?.name ?? this.currentPath?.split(/[\\/]/).at(-1);
      const saved = await save(format, index + 1, data, documentName);
      if (isCurrent()) this.status.textContent = saved ? `Page ${index + 1} exported` : "Ready";
    } catch (error) {
      if (isCurrent()) {
        this.showError(error);
        this.status.textContent = "Unable to export page";
      }
    } finally {
      this.exportingPage = false;
      this.updateControls();
    }
  }

  private async submitPrintDocument(): Promise<void> {
    const doc = this.current;
    if (!doc) return;
    const pageCount = doc.page_count;
    const pageIndex = this.pageIndex;
    const scope = this.selectedPrintScope();
    let rangeStart = 0;
    let rangeEnd = 0;
    if (scope === "allPages" && pageCount > MAX_PRINT_JOB_PAGES) {
      this.printError.textContent = `A print job can contain at most ${MAX_PRINT_JOB_PAGES.toLocaleString()} pages. Choose a page range instead.`;
      this.printError.hidden = false;
      return;
    }
    if (scope === "range") {
      rangeStart = Number(this.printRangeStart.value);
      rangeEnd = Number(this.printRangeEnd.value);
      if (!Number.isSafeInteger(rangeStart) || !Number.isSafeInteger(rangeEnd)
        || rangeStart < 1 || rangeEnd < rangeStart || rangeEnd > pageCount) {
        this.printError.textContent = `Enter a valid page range from 1 to ${pageCount.toLocaleString()}.`;
        this.printError.hidden = false;
        this.printRangeStart.focus();
        return;
      }
      if (rangeEnd - rangeStart + 1 > MAX_PRINT_JOB_PAGES) {
        this.printError.textContent = `A print job can contain at most ${MAX_PRINT_JOB_PAGES.toLocaleString()} pages. Choose a smaller range.`;
        this.printError.hidden = false;
        this.printRangeStart.focus();
        return;
      }
    }
    const generationToken = this.generationToken;
    this.closeDialog(this.printDialog);
    this.status.textContent = "Opening printer settings";
    try {
      const result = await this.bridge.invoke<{ cancelled: boolean; pages_printed: number }>("print_pdf", {
        documentId: doc.document_id,
        generation: doc.generation,
        currentPage: pageIndex,
        pageSelection: scope === "currentPage" ? 0 : scope === "allPages" ? 1 : 2,
        rangeStart,
        rangeEnd,
      });
      if (generationToken !== this.generationToken || this.current?.document_id !== doc.document_id
        || this.current.generation !== doc.generation) return;
      this.status.textContent = result.cancelled
        ? "Ready"
        : `Submitted ${result.pages_printed} ${result.pages_printed === 1 ? "page" : "pages"} to printer`;
    } catch (error) {
      if (generationToken === this.generationToken && this.current?.document_id === doc.document_id
        && this.current.generation === doc.generation) this.showError(error);
    }
  }

  private syncRenderModeSettings(): void {
    this.appDocument().querySelectorAll<HTMLInputElement>('input[name="render-mode"]').forEach((radio) => {
      radio.checked = radio.value === this.renderMode;
    });
  }

  private setRenderMode(value: string): void {
    if (value !== "current" && value !== "nearby" && value !== "balanced" && value !== "maximum") return;
    this.renderMode = value;
    this.prefetchCapacityBlocked = false;
    try { this.appDocument().defaultView?.localStorage.setItem(RENDER_MODE_STORAGE_KEY, value); } catch { /* ignore */ }
    this.syncRenderModeSettings();
    this.cancelPrefetch();
    if (value === "current") {
      this.clearPrefetchCache();
    } else {
      this.prefetchCursor = this.pageIndex + 1;
      this.trimPageImageCache(this.cachePageLimit());
      if (this.current) this.scheduleNextPagePrefetch(this.pageIndex, this.current, this.generationToken);
    }
  }

  private setHighQualityRendering(enabled: boolean): void {
    if (this.highQualityRendering === enabled) return;
    this.highQualityRendering = enabled;
    try { this.appDocument().defaultView?.localStorage.setItem(RENDER_QUALITY_STORAGE_KEY, String(enabled)); } catch { /* ignore */ }
    this.cancelPrefetch();
    this.prefetchCapacityBlocked = false;
    for (const pageIndex of this.pageImages.keys()) {
      if (pageIndex !== this.pageIndex) this.releasePageImage(pageIndex);
    }
    this.prefetchCursor = this.pageIndex + 1;
    if (this.current) void this.showPage(this.pageIndex, false, true);
  }

  // ---------------------------------------------------------------------------
  // Document Lifecycle: Open, Activate Tab, Close
  // ---------------------------------------------------------------------------
  async openPicker(): Promise<void> {
    try {
      const selected = await this.bridge.pickPdf();
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      for (const path of paths) {
        if (typeof path === "string" && path.length > 0) await this.open(path);
      }
    } catch (error) {
      this.showError(error);
    }
  }

  async open(path: string): Promise<void> {
    const existing = this.tabs.find((tab) => normalizeLocalPath(tab.path) === normalizeLocalPath(path));
    if (existing) {
      await this.activateTab(existing.id);
      return;
    }
    if (this.tabs.length >= MAX_TABS) {
      this.showError(`You can have at most ${MAX_TABS} open tabs. Close a tab before opening another PDF.`);
      return;
    }
    const tab: ReaderTab = {
      id: crypto.randomUUID().replaceAll("-", ""),
      path,
      name: path.split(/[\\/]/).at(-1) ?? path,
      pageIndex: 0,
      zoom: 1,
      rotation: 0,
      scrollTop: 0,
      scrollLeft: 0,
    };
    this.tabs.push(tab);
    this.renderTabs();
    await this.activateTab(tab.id);
    this.persistSession();
  }

  async close(): Promise<void> {
    const closingId = this.activeTabId;
    if (!closingId) {
      await this.closeCurrentDocument();
      return;
    }
    const closingPath = this.tabs.find((t) => t.id === closingId)?.path;
    if (closingPath) this.closedTabPaths = [closingPath, ...this.closedTabPaths.filter((p) => p !== closingPath)].slice(0, 10);
    this.saveActiveTabState();
    const closingIndex = this.tabs.findIndex((tab) => tab.id === closingId);
    const nextId = this.tabs[closingIndex + 1]?.id ?? this.tabs[closingIndex - 1]?.id;
    await this.closeCurrentDocument();
    const latestIndex = this.tabs.findIndex((tab) => tab.id === closingId);
    if (latestIndex >= 0) this.tabs.splice(latestIndex, 1);
    this.activeTabId = undefined;
    this.renderTabs();
    this.persistSession();
    if (nextId && this.tabs.some((tab) => tab.id === nextId)) await this.activateTab(nextId);
  }

  private async activateTab(tabId: string, forceRetry = false): Promise<void> {
    const tab = this.tabs.find((item) => item.id === tabId);
    if (!tab) return;
    if (!forceRetry && this.activeTabId === tabId && this.current) return;

    this.saveActiveTabState();
    const previousDocument = this.current;
    const token = ++this.generationToken;
    this.renderToken++;
    if (this.zoomRenderTimer !== undefined) {
      clearTimeout(this.zoomRenderTimer);
      this.zoomRenderTimer = undefined;
    }
    this.cancelCurrentRender();
    this.clearPrefetchState();
    this.clearImage();
    this.clearTextLayerState();
    this.clearPageLinksState();
    this.clearSelectionOverlay();
    this.hidePageContextMenu();
    this.clearThumbnails();
    this.outlineLoaded = false;
    this.outlineItems = [];
    this.renderOutline();
    this.current = undefined;
    this.currentPath = undefined;
    this.activeTabId = tabId;
    this.invalidateSearch();
    this.bookmarks = [];
    this.renderBookmarks();
    this.setBookmarksPanel(false);
    this.pageIndex = tab.pageIndex;
    this.zoom = clampZoom(tab.zoom);
    this.rotation = normalizeRotation(tab.rotation);
    this.prefetchCursor = this.pageIndex + 1;
    this.pageSlots = [];
    this.pageNumber.value = "";
    this.pageTotal.textContent = "/ —";
    this.pageSize.textContent = "";
    this.pageStack.replaceChildren();
    this.pageStack.hidden = true;
    this.empty.hidden = true;
    this.name.textContent = tab.name;
    this.status.textContent = "Opening PDF…";
    this.loading.hidden = false;
    this.clearError();
    this.applyZoom();
    this.updateControls();
    this.renderTabs();

    if (previousDocument) {
      try {
        await this.bridge.invoke("close_pdf", {
          documentId: previousDocument.document_id,
          generation: previousDocument.generation,
        });
      } catch (error) {
        if (token === this.generationToken) this.showError("Could not close the previous PDF: " + errorMessage(error));
      }
    }
    if (token !== this.generationToken) return;

    try {
      const openArgs: Record<string, unknown> = { documentId: tab.id, path: tab.path };
      if (tab.password !== undefined) openArgs.password = tab.password;
      const result = await this.bridge.invoke<OpenPdfResult>("open_pdf", openArgs);
      if (token !== this.generationToken) {
        await this.bridge.invoke("close_pdf", { documentId: result.document_id, generation: result.generation });
        return;
      }

      this.current = result;
      this.currentPath = tab.path;
      this.zoom = clampZoom(tab.zoom);
      this.pageIndex = Math.max(0, Math.min(tab.pageIndex, result.page_count - 1));
      tab.pageIndex = this.pageIndex;
      this.recordRecentPath(tab.path);
      try {
        this.bookmarks = (await this.bookmarkStore.load(tab.path))
          .filter((bookmark) => bookmark.pageNumber <= result.page_count);
      } catch (error) {
        this.bookmarks = [];
        this.showError("Could not load bookmarks: " + errorMessage(error));
      }
      if (token !== this.generationToken) {
        await this.bridge.invoke("close_pdf", { documentId: result.document_id, generation: result.generation });
        return;
      }

      this.renderBookmarks();
      this.name.textContent = tab.name;
      this.createPageSlots(result);
      this.applyRotationToSlots();
      this.applyZoom();
      this.viewer.scrollTop = tab.scrollTop;
      this.viewer.scrollLeft = tab.scrollLeft;
      this.pageNumber.value = String(this.pageIndex + 1);
      this.pageTotal.textContent = "/ " + result.page_count;
      this.pageSize.textContent = result.page_width_points.toFixed(0) + " × " + result.page_height_points.toFixed(0) + " pt";
      this.updateControls();
      this.renderTabs();
      await this.showPage(this.pageIndex, true);
      if (token === this.generationToken && this.current?.document_id === result.document_id
        && this.navSidebar && this.sidebarPreferredOpen) {
        this.setSidebarOpen(true, false);
      }
    } catch (error) {
      if (token === this.generationToken) {
        this.loading.hidden = true;
        this.pageStack.hidden = true;
        this.pageStack.replaceChildren();
        this.pageSlots = [];
        this.current = undefined;
        this.currentPath = undefined;
        this.renderTabs();
        this.name.textContent = tab.name;
        this.empty.hidden = false;
        this.updateControls();

        const msg = errorMessage(error);
        if (msg.includes("PASSWORD_REQUIRED") || msg.includes("PASSWORD_INCORRECT")) {
          this.status.textContent = "Password required";
          this.showPasswordPrompt(tab, msg.includes("PASSWORD_INCORRECT"));
        } else {
          this.showError(error);
        }
      }
    }
  }

  private createPageSlots(doc: OpenPdfResult): void {
    this.pageSlots = Array.from({ length: doc.page_count }, (_, index) => {
      const slot = this.appDocument().createElement("section");
      slot.className = "page-slot";
      slot.dataset.pageIndex = String(index);
      slot.setAttribute("aria-label", `Page ${index + 1}`);
      slot.dataset.pageWidth = String(doc.page_width_points);
      slot.dataset.pageHeight = String(doc.page_height_points);
      slot.style.aspectRatio = `${doc.page_width_points} / ${doc.page_height_points}`;
      return slot;
    });
    this.pageStack.replaceChildren(...this.pageSlots);
    this.pageStack.hidden = false;
  }

  private scheduleViewportPageRender(): void {
    if (!this.current) return;
    if (this.scrollTimer !== undefined) clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => {
      this.scrollTimer = undefined;
      const center = this.viewer.scrollTop + this.viewer.clientHeight / 2;
      let closest = this.pageIndex;
      let closestDistance = Number.POSITIVE_INFINITY;
      for (let index = 0; index < this.pageSlots.length; index++) {
        const slot = this.pageSlots[index]!;
        const top = slot.offsetTop;
        const bottom = top + slot.offsetHeight;
        const distance = center < top ? top - center : center > bottom ? center - bottom : 0;
        if (distance < closestDistance) {
          closest = index;
          closestDistance = distance;
        }
      }
      if (closest !== this.pageIndex) void this.showPage(closest);
    }, 100);
  }

  private navigateToPage(index: number): void {
    if (index < 0 || index >= this.pageSlots.length) return;
    const slot = this.pageSlots[index]!;
    if (typeof slot.scrollIntoView === "function") {
      slot.scrollIntoView({ behavior: "auto", block: "start" });
    } else {
      this.viewer.scrollTop = slot.offsetTop;
    }
    void this.showPage(index);
  }

  private jumpToEnteredPage(): void {
    if (!this.current) return;
    const pageNumber = Number(this.pageNumber.value);
    if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > this.current.page_count) {
      this.pageNumber.setAttribute("aria-invalid", "true");
      return;
    }
    this.pageNumber.setAttribute("aria-invalid", "false");
    if (pageNumber === this.pageIndex + 1) return;
    this.navigateToPage(pageNumber - 1);
  }

  private resetPageInput(): void {
    this.pageNumber.setAttribute("aria-invalid", "false");
    if (this.current) this.pageNumber.value = String(this.pageIndex + 1);
  }

  // ---------------------------------------------------------------------------
  // Bookmarks
  // ---------------------------------------------------------------------------
  private async toggleBookmark(targetPageIndex = this.pageIndex): Promise<void> {
    const doc = this.current;
    const path = this.currentPath;
    if (!doc || !path) return;
    const pageNumber = targetPageIndex + 1;
    if (pageNumber < 1 || pageNumber > doc.page_count) return;
    const existing = this.bookmarks.some((bookmark) => bookmark.pageNumber === pageNumber);
    const updated = existing
      ? this.bookmarks.filter((bookmark) => bookmark.pageNumber !== pageNumber)
      : [...this.bookmarks, { pageNumber, label: `Page ${pageNumber}` }]
        .sort((left, right) => left.pageNumber - right.pageNumber);
    try {
      await this.bookmarkStore.save(path, updated);
      if (this.current?.document_id !== doc.document_id || this.current.generation !== doc.generation) return;
      this.bookmarks = updated;
      this.renderBookmarks();
      this.updateControls();
    } catch (error) {
      this.showError(`Could not save bookmark: ${errorMessage(error)}`);
    }
  }

  private renderBookmarks(): void {
    this.bookmarksList.replaceChildren();
    this.bookmarksEmpty.hidden = this.bookmarks.length > 0;
    for (const bookmark of this.bookmarks) {
      const item = this.image.ownerDocument.createElement("li");
      item.className = "bookmark-row";
      const open = this.image.ownerDocument.createElement("button");
      open.type = "button";
      open.className = "bookmark-open";
      open.textContent = `${bookmark.label} · page ${bookmark.pageNumber}`;
      open.addEventListener("click", () => {
        this.navigateToPage(bookmark.pageNumber - 1);
        if (!this.navSidebar) this.setBookmarksPanel(false);
      });
      const remove = this.image.ownerDocument.createElement("button");
      remove.type = "button";
      remove.className = "bookmark-remove";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `Remove bookmark for page ${bookmark.pageNumber}`);
      remove.addEventListener("click", () => void this.removeBookmark(bookmark.pageNumber));
      item.append(open, remove);
      this.bookmarksList.append(item);
    }
    this.updateControls();
  }

  private async removeBookmark(pageNumber: number): Promise<void> {
    const doc = this.current;
    const path = this.currentPath;
    if (!doc || !path) return;
    const updated = this.bookmarks.filter((bookmark) => bookmark.pageNumber !== pageNumber);
    try {
      await this.bookmarkStore.save(path, updated);
      if (this.current?.document_id !== doc.document_id || this.current.generation !== doc.generation) return;
      this.bookmarks = updated;
      this.renderBookmarks();
    } catch (error) {
      this.showError(`Could not remove bookmark: ${errorMessage(error)}`);
    }
  }

  private toggleBookmarksPanel(): void {
    if (this.navSidebar) {
      const isShowingBookmarks = !this.navSidebar.hidden && this.activeSidebarTab === "bookmarks";
      if (isShowingBookmarks) {
        this.setSidebarOpen(false, true);
      } else {
        this.activeSidebarTab = "bookmarks";
        this.setSidebarOpen(true, true);
      }
      return;
    }
    this.setBookmarksPanel(this.bookmarksPanel.hidden);
  }

  private setBookmarksPanel(open: boolean): void {
    if (open && !this.current) return;
    if (this.navSidebar) {
      if (open) {
        this.activeSidebarTab = "bookmarks";
        this.setSidebarOpen(true, true);
      } else if (this.activeSidebarTab === "bookmarks") {
        this.setSidebarOpen(false, false);
      }
      return;
    }
    const restoreFocus = !open && this.bookmarksPanel.contains(this.appDocument().activeElement);
    this.bookmarksPanel.hidden = !open;
    this.bookmarksToggle.setAttribute("aria-expanded", String(open));
    if (open) {
      this.searchPanel.hidden = true;
      this.renderBookmarks();
      this.appDocument().defaultView?.requestAnimationFrame(() => {
        if (!this.bookmarksPanel.hidden) this.bookmarksPanel.focus();
      });
    } else if (restoreFocus && !this.bookmarksToggle.disabled) {
      this.bookmarksToggle.focus();
    }
  }

  // ---------------------------------------------------------------------------
  // Floating Find Bar & On-Page Search Highlighting
  // ---------------------------------------------------------------------------
  private openFindBar(): void {
    if (!this.current) return;
    this.searchPanel.hidden = false;
    this.findToggleButton?.setAttribute("aria-expanded", "true");
    this.searchInput.focus();
    this.searchInput.select();
  }

  private toggleFindBar(): void {
    if (this.searchPanel.hidden) this.openFindBar();
    else this.closeFindBar();
  }

  private closeFindBar(): void {
    this.searchPanel.hidden = true;
    this.findToggleButton?.setAttribute("aria-expanded", "false");
    this.activeSearchQuery = "";
    this.searchMatches = [];
    this.activeSearchMatchIndex = -1;
    this.searchRectsCache.clear();
    this.clearSearchHighlights();
  }

  private startSearch(immediate: boolean): void {
    const doc = this.current;
    const query = this.searchInput.value.trim();
    const sequence = ++this.searchSequence;
    if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
    this.searchTimer = undefined;
    this.searchRectsCache.clear();
    this.clearSearchHighlights();
    if (!doc || query.length === 0) {
      this.queuedSearch = undefined;
      this.activeSearchQuery = "";
      this.searchMatches = [];
      this.activeSearchMatchIndex = -1;
      this.searchPanel.hidden = !doc;
      this.searchResults.replaceChildren();
      this.searchSummary.textContent = doc ? "Enter text to search for." : "";
      this.updateSearchNavControls();
      return;
    }
    const request = {
      sequence,
      documentId: doc.document_id,
      generation: doc.generation,
      query,
      matchCase: this.searchMatchCase.checked,
      wholeWord: this.searchWholeWord.checked,
      jumpToFirst: immediate,
    };
    this.activeSearchQuery = query;
    this.activeSearchMatchCase = request.matchCase;
    this.activeSearchWholeWord = request.wholeWord;
    this.searchPanel.hidden = false;
    this.findToggleButton?.setAttribute("aria-expanded", "true");
    if (!this.navSidebar) {
      this.bookmarksPanel.hidden = true;
      this.bookmarksToggle.setAttribute("aria-expanded", "false");
    }
    this.searchSummary.textContent = "Searching…";
    this.searchResults.replaceChildren();
    if (immediate) this.queueSearch(request);
    else this.searchTimer = setTimeout(() => { this.searchTimer = undefined; this.queueSearch(request); }, 250);
  }

  private queueSearch(request: NonNullable<PdfReaderUi["queuedSearch"]>): void {
    if (this.searchRunning) {
      this.queuedSearch = request;
      return;
    }
    void this.executeSearch(request);
  }

  private async executeSearch(request: NonNullable<PdfReaderUi["queuedSearch"]>): Promise<void> {
    this.searchRunning = true;
    try {
      const response = await this.bridge.invoke<unknown>("search_text", {
        documentId: request.documentId,
        generation: request.generation,
        query: request.query,
        matchCase: request.matchCase,
        wholeWord: request.wholeWord,
      });
      const result = validateTextSearchResponse(response, this.current?.page_count ?? 0);
      if (request.sequence === this.searchSequence
        && this.current?.document_id === request.documentId
        && this.current.generation === request.generation) {
        this.renderSearchResults(result, request.jumpToFirst);
      }
    } catch (error) {
      if (request.sequence === this.searchSequence) {
        this.searchSummary.textContent = `Search failed: ${errorMessage(error)}`;
      }
    } finally {
      this.searchRunning = false;
      const queued = this.queuedSearch;
      this.queuedSearch = undefined;
      if (queued && queued.sequence === this.searchSequence) void this.executeSearch(queued);
    }
  }

  private renderSearchResults(result: TextSearchResponse, jumpToFirst = false): void {
    this.searchResults.replaceChildren();
    this.searchMatches = result.matches;
    const count = result.matches.length;
    const firstOnOrAfter = result.matches.findIndex((m) => m.page_index >= this.pageIndex);
    this.activeSearchMatchIndex = count > 0 ? (firstOnOrAfter >= 0 ? firstOnOrAfter : 0) : -1;
    this.activeSearchMatchFocused = false;
    this.searchSummary.textContent = count === 0
      ? "No matches found."
      : `${result.truncated ? `First ${count} matches · ` : ""}${count} match${count === 1 ? "" : "es"}`;

    for (let idx = 0; idx < result.matches.length; idx++) {
      const match = result.matches[idx]!;
      const item = this.image.ownerDocument.createElement("li");
      const button = this.image.ownerDocument.createElement("button");
      button.type = "button";
      button.dataset.matchIdx = String(idx);
      const page = this.image.ownerDocument.createElement("span");
      page.className = "result-page";
      page.textContent = `Page ${match.page_index + 1}`;
      const excerpt = this.image.ownerDocument.createElement("span");
      excerpt.className = "result-excerpt";
      excerpt.textContent = match.text;
      button.append(page, excerpt);
      button.addEventListener("click", () => {
        this.focusSearchMatch(idx);
      });
      item.append(button);
      this.searchResults.append(item);
    }
    this.updateSearchNavControls();
    if (count > 0 && this.activeSearchMatchIndex >= 0) {
      const targetMatch = this.searchMatches[this.activeSearchMatchIndex]!;
      if (targetMatch.page_index === this.pageIndex) {
        this.activeSearchMatchFocused = true;
        void this.refreshPageSearchHighlights(this.pageIndex, true);
      } else if (jumpToFirst && this.searchListToggle) {
        this.focusSearchMatch(this.activeSearchMatchIndex);
      }
    }
  }

  private updateSearchNavControls(): void {
    const count = this.searchMatches.length;
    if (this.searchMatchCounter) {
      this.searchMatchCounter.textContent = count > 0
        ? `${this.activeSearchMatchIndex + 1} / ${count}`
        : this.activeSearchQuery ? "0 / 0" : "";
    }
    if (this.searchPrevButton) this.searchPrevButton.disabled = count === 0;
    if (this.searchNextButton) this.searchNextButton.disabled = count === 0;
    this.searchResults.querySelectorAll<HTMLButtonElement>("button[data-match-idx]").forEach((btn) => {
      btn.setAttribute("aria-current", String(Number(btn.dataset.matchIdx) === this.activeSearchMatchIndex));
    });
  }

  private stepSearchMatch(delta: -1 | 1): void {
    const count = this.searchMatches.length;
    if (count === 0) return;
    if (!this.activeSearchMatchFocused && this.activeSearchMatchIndex >= 0 && delta === 1) {
      this.focusSearchMatch(this.activeSearchMatchIndex);
      return;
    }
    const next = (this.activeSearchMatchIndex + delta + count) % count;
    this.focusSearchMatch(next);
  }

  private focusSearchMatch(globalIndex: number): void {
    const match = this.searchMatches[globalIndex];
    if (!match) return;
    this.activeSearchMatchIndex = globalIndex;
    this.activeSearchMatchFocused = true;
    this.updateSearchNavControls();
    if (match.page_index !== this.pageIndex) {
      this.navigateToPage(match.page_index);
    } else {
      void this.refreshPageSearchHighlights(match.page_index, true);
    }
  }

  private clearSearchHighlights(): void {
    this.viewer.querySelectorAll(".search-highlight-layer").forEach((el) => el.remove());
  }

  private async refreshPageSearchHighlights(pageIndex: number, scrollToActive = false): Promise<void> {
    const doc = this.current;
    if (!doc || !this.activeSearchQuery) {
      this.clearSearchHighlights();
      return;
    }
    const cacheKey = `${doc.document_id}:${doc.generation}:${pageIndex}:${this.activeSearchQuery}:${this.activeSearchMatchCase}:${this.activeSearchWholeWord}`;
    let rects = this.searchRectsCache.get(cacheKey);
    if (!rects) {
      try {
        const buffer = await this.bridge.invoke<ArrayBuffer>("get_search_rects", {
          documentId: doc.document_id,
          generation: doc.generation,
          pageIndex,
          query: this.activeSearchQuery,
          matchCase: this.activeSearchMatchCase,
          wholeWord: this.activeSearchWholeWord,
        });
        if (this.current?.document_id !== doc.document_id || this.current.generation !== doc.generation) return;
        rects = parseSearchRectsBuffer(buffer);
        this.searchRectsCache.set(cacheKey, rects);
      } catch {
        return;
      }
    }
    const slot = this.pageSlots[pageIndex];
    if (!slot || !rects) return;
    slot.querySelectorAll(".search-highlight-layer").forEach((el) => el.remove());
    if (rects.length === 0) return;

    const pageW = doc.page_width_points;
    const pageH = doc.page_height_points;
    if (pageW <= 0 || pageH <= 0) return;

    // Determine which per-page match index corresponds to activeSearchMatchIndex
    let activeLocalIndex = -1;
    if (this.activeSearchMatchIndex >= 0 && this.searchMatches[this.activeSearchMatchIndex]?.page_index === pageIndex) {
      let local = 0;
      for (let i = 0; i < this.activeSearchMatchIndex; i++) {
        if (this.searchMatches[i]?.page_index === pageIndex) local++;
      }
      activeLocalIndex = local;
    }

    const layer = this.appDocument().createElement("div");
    layer.className = "search-highlight-layer";
    layer.setAttribute("aria-hidden", "true");
    layer.dataset.pageWidth = String(pageW);
    layer.dataset.pageHeight = String(pageH);
    this.applyOverlayLayerLayout(layer, slot, pageW, pageH, false);

    let firstActiveEl: HTMLElement | null = null;
    for (const r of rects) {
      const box = this.appDocument().createElement("div");
      box.className = "search-highlight-rect";
      if (r.matchIndex === activeLocalIndex) {
        box.classList.add("active");
        if (!firstActiveEl) firstActiveEl = box;
      }
      box.style.left = ((r.x / pageW) * 100).toFixed(4) + "%";
      box.style.top = ((r.y / pageH) * 100).toFixed(4) + "%";
      box.style.width = ((r.w / pageW) * 100).toFixed(4) + "%";
      box.style.height = ((r.h / pageH) * 100).toFixed(4) + "%";
      layer.append(box);
    }
    slot.append(layer);

    if (scrollToActive && firstActiveEl && typeof firstActiveEl.scrollIntoView === "function") {
      firstActiveEl.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
    }
  }

  private invalidateSearch(): void {
    this.searchSequence++;
    if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
    this.searchTimer = undefined;
    this.queuedSearch = undefined;
    this.activeSearchQuery = "";
    this.searchMatches = [];
    this.activeSearchMatchIndex = -1;
    this.searchRectsCache.clear();
    this.clearSearchHighlights();
    this.searchInput.value = "";
    this.searchSummary.textContent = "";
    this.searchResults.replaceChildren();
    this.searchResults.hidden = true;
    this.searchListToggle?.setAttribute("aria-expanded", "false");
    this.searchPanel.hidden = true;
    this.findToggleButton?.setAttribute("aria-expanded", "false");
    this.updateSearchNavControls();
  }

  // ---------------------------------------------------------------------------
  // Page Rendering & Bounded Prefetch
  // ---------------------------------------------------------------------------
  private renderPixelDimensions(doc: OpenPdfResult): [number, number] {
    const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
    const fallbackWidth = Math.max(240, (this.viewer.clientWidth > 200 ? this.viewer.clientWidth - 56 : 1000) * this.zoom);
    const cssWidth = Math.max(240, this.pageStack.clientWidth || fallbackWidth);
    const renderScale = this.highQualityRendering ? Math.min(2, Math.max(dpr, 1.5)) : 1;
    return targetDimensions(cssWidth * renderScale, doc.page_width_points, doc.page_height_points);
  }

  private decodedCacheLimitBytes(): number {
    if (this.renderMode === "current") return DECODED_CACHE_BYTES_CURRENT;
    if (this.renderMode === "nearby") return DECODED_CACHE_BYTES_NEARBY;
    if (this.renderMode === "balanced") return DECODED_CACHE_BYTES_BALANCED;
    return DECODED_CACHE_BYTES_MAXIMUM;
  }

  private async showPage(index: number, opening = false, forceRender = false): Promise<void> {
    const doc = this.current;
    if (!doc || index < 0 || index >= doc.page_count) return;
    if (this.pageIndex !== index) {
      this.prefetchCapacityBlocked = false;
      this.prefetchCursor = index + 1;
    }
    const generationToken = this.generationToken;
    const renderToken = ++this.renderToken;
    this.cancelCurrentRender();
    if (this.prefetchTimer !== undefined) clearTimeout(this.prefetchTimer);
    this.prefetchTimer = undefined;
    if (this.prefetchTask && this.prefetchTask.pageIndex !== index) this.cancelPrefetch();
    this.clearError();
    if (opening) {
      this.loading.hidden = false;
      this.status.textContent = "Preparing pages…";
    } else {
      this.loading.hidden = true;
    }
    this.pageIndex = index;
    this.highlightActiveThumbnail();
    this.prunePrefetchedPages(index);
    this.pageNumber.value = String(index + 1);
    this.pageNumber.setAttribute("aria-invalid", "false");
    this.pageTotal.textContent = "/ " + doc.page_count;
    this.updateControls();

    const isCurrentRequest = () => generationToken === this.generationToken
      && renderToken === this.renderToken
      && this.current?.document_id === doc.document_id
      && this.current.generation === doc.generation
      && this.pageIndex === index;

    try {
      let cached = forceRender ? undefined : this.pageImages.get(index);
      if (!cached) {
        let buffer: ArrayBuffer | undefined;
        const task = this.prefetchTask;
        if (task?.pageIndex === index && !task.cancelled) {
          task.promoted = true;
          buffer = await task.promise;
        } else {
          this.cancelPrefetch();
        }
        if (!isCurrentRequest()) return;
        if (!buffer) {
          const requestToken = crypto.randomUUID();
          this.activeRequestToken = requestToken;
          const [width, height] = this.renderPixelDimensions(doc);
          try {
            buffer = await this.bridge.invoke<ArrayBuffer>("render_page", {
              requestToken, documentId: doc.document_id, generation: doc.generation,
              pageIndex: index, width, height, zoom: 1,
            });
          } finally {
            if (this.activeRequestToken === requestToken) this.activeRequestToken = undefined;
          }
          if (!isCurrentRequest()) return;
        }
        if (!buffer) throw new Error("The requested page could not be rendered.");
        const parsed = parseRenderResponse(buffer, {
          documentId: doc.document_id, generation: doc.generation, pageIndex: index,
          tabId: uuidBytes(doc.document_id),
        });
        if (!isCurrentRequest()) return;
        this.prefetchCursor = Math.max(this.prefetchCursor, index + 1);
        cached = this.cachePageImage(index, parsed, generationToken);
      }
      if (!isCurrentRequest()) return;
      this.activatePageImage(index, cached);
      this.applyImageRotation(cached.image, index);
      void this.fetchAndRenderTextLayer(index, doc);
      void this.fetchAndRenderPageLinks(index, doc);
      if (this.activeSearchQuery) {
        void this.refreshPageSearchHighlights(index, true);
      }
      if (cached.loaded) {
        this.loading.hidden = true;
        this.status.textContent = "Ready";
        this.prunePrefetchedPages(index);
      }
      this.trimPageImageCache(this.cachePageLimit());
      this.scheduleNextPagePrefetch(index, doc, generationToken, !opening);
      this.updateControls();
    } catch (error) {
      if (generationToken === this.generationToken && renderToken === this.renderToken) {
        this.loading.hidden = true;
        this.showError(error);
      }
    }
  }

  private scheduleNextPagePrefetch(
    pageIndex: number,
    doc: OpenPdfResult,
    generationToken: number,
    continuation = false,
    delayOverrideMs?: number,
  ): void {
    this.cancelPrefetch();
    if (this.renderMode === "current" || this.prefetchCapacityBlocked) return;
    const lookAhead = this.lookAheadPageCount();
    const lastPage = Math.min(doc.page_count - 1, pageIndex + lookAhead);
    if (!continuation || this.prefetchCursor <= pageIndex || this.prefetchCursor > lastPage) {
      this.prefetchCursor = pageIndex + 1;
    }
    const targetPage = this.nextUncachedPrefetchPage(this.prefetchCursor, lastPage);
    if (targetPage < 0) return;
    const delayMs = delayOverrideMs ?? (continuation ? PREFETCH_CONTINUATION_DELAY_MS : PREFETCH_INITIAL_DELAY_MS);
    this.prefetchTimer = setTimeout(() => {
      this.prefetchTimer = undefined;
      if (generationToken !== this.generationToken || this.current?.document_id !== doc.document_id
        || this.current.generation !== doc.generation) return;
      const task: PrefetchTask = {
        pageIndex: targetPage, requestToken: crypto.randomUUID(), generationToken,
        cancelled: false, promoted: false, promise: Promise.resolve(undefined),
      };
      this.prefetchTask = task;
      task.promise = this.runPrefetch(task, doc);
    }, delayMs);
  }

  private lookAheadPageCount(): number {
    if (this.renderMode === "nearby") return PREFETCH_NEARBY_PAGES;
    if (this.renderMode === "maximum") return PREFETCH_MAXIMUM_PAGES;
    return PREFETCH_RECOMMENDED_PAGES;
  }

  private cachePageLimit(): number {
    if (this.renderMode === "current") return 1;
    return Math.min(PAGE_CACHE_MAX_PAGES, this.lookAheadPageCount() + PAGE_CACHE_BACKTRACK + 1);
  }

  private nextUncachedPrefetchPage(startPage: number, lastPage: number): number {
    let page = startPage;
    while (page <= lastPage && this.pageImages.has(page)) page++;
    this.prefetchCursor = page;
    return page <= lastPage ? page : -1;
  }

  private async runPrefetch(task: PrefetchTask, doc: OpenPdfResult): Promise<ArrayBuffer | undefined> {
    let retryDelayMs: number | undefined;
    try {
      const [width, height] = this.renderPixelDimensions(doc);
      const buffer = await this.bridge.invoke<ArrayBuffer>("render_page", {
        requestToken: task.requestToken, documentId: doc.document_id, generation: doc.generation,
        pageIndex: task.pageIndex, width, height, zoom: 1,
      });
      if (task.cancelled || task.generationToken !== this.generationToken
        || this.current?.document_id !== doc.document_id || this.current.generation !== doc.generation) return undefined;
      const parsed = parseRenderResponse(buffer, {
        documentId: doc.document_id, generation: doc.generation, pageIndex: task.pageIndex,
        tabId: uuidBytes(doc.document_id),
      });
      this.prefetchCursor = Math.max(this.prefetchCursor, task.pageIndex + 1);
      if (task.promoted) return buffer;
      this.cachePageImage(task.pageIndex, parsed, task.generationToken);
      if (!this.pageImages.has(task.pageIndex)) this.prefetchCapacityBlocked = true;
      return undefined;
    } catch (error) {
      if (!task.cancelled && errorMessage(error).includes("Render queue is full")) {
        retryDelayMs = 100;
      } else if (!task.cancelled) {
        this.prefetchCursor = Math.max(this.prefetchCursor, task.pageIndex + 1);
      }
      return undefined;
    } finally {
      if (this.prefetchTask === task) this.prefetchTask = undefined;
      if (!task.promoted && this.renderMode !== "current" && !this.prefetchCapacityBlocked && !task.cancelled
        && task.generationToken === this.generationToken
        && this.current?.document_id === doc.document_id
        && this.current.generation === doc.generation) {
        this.scheduleNextPagePrefetch(this.pageIndex, doc, task.generationToken, true, retryDelayMs);
      }
    }
  }

  private cachePageImage(pageIndex: number, parsed: ParsedPage, generationToken: number): CachedPageImage {
    this.releasePageImage(pageIndex);
    const slot = this.pageSlots[pageIndex];
    if (!slot) throw new Error("The page is no longer part of the active document.");

    const image = !this.bootstrapImage.isConnected && !this.bootstrapImage.hasAttribute("src")
      ? this.bootstrapImage
      : this.appDocument().createElement("img");
    image.className = "page-image";
    image.alt = `Page ${pageIndex + 1}`;
    image.dataset.pageIndex = String(pageIndex);
    image.hidden = false;

    slot.dataset.pageWidth = String(parsed.width);
    slot.dataset.pageHeight = String(parsed.height);
    slot.style.aspectRatio = this.rotation % 180 === 0
      ? `${parsed.width} / ${parsed.height}`
      : `${parsed.height} / ${parsed.width}`;

    const imageBuffer = parsed.png.slice().buffer as ArrayBuffer;
    const objectUrl = (this.bridge.createObjectURL ?? URL.createObjectURL.bind(URL))(
      new Blob([imageBuffer], { type: "image/png" }),
    );
    const entry: CachedPageImage = {
      image,
      objectUrl,
      encodedBytes: parsed.png.byteLength,
      decodedBytes: parsed.width * parsed.height * 4,
      loaded: false,
    };
    this.pageImages.set(pageIndex, entry);
    this.cachedEncodedBytes += entry.encodedBytes;
    this.cachedDecodedBytes += entry.decodedBytes;
    image.onload = () => {
      if (this.pageImages.get(pageIndex) !== entry) return;
      entry.loaded = true;
      this.applyImageRotation(image, pageIndex);
      if (generationToken === this.generationToken && this.renderedPageIndex === pageIndex
        && this.current && this.pageIndex === pageIndex) {
        this.loading.hidden = true;
        this.status.textContent = "Ready";
        this.prunePrefetchedPages(pageIndex);
        this.updateControls();
      }
    };
    image.onerror = () => {
      if (this.pageImages.get(pageIndex) !== entry) return;
      const wasActive = this.renderedPageIndex === pageIndex;
      this.releasePageImage(pageIndex);
      if (wasActive && generationToken === this.generationToken) {
        this.loading.hidden = true;
        this.showError("The rendered page could not be decoded by WebView2.");
      }
    };
    slot.append(image);
    this.applyImageRotation(image, pageIndex);
    image.src = objectUrl;
    this.trimPageImageCache(this.cachePageLimit());
    return entry;
  }

  private activatePageImage(pageIndex: number, entry: CachedPageImage): void {
    if (this.image !== entry.image) this.image.removeAttribute("id");
    this.image = entry.image;
    this.image.id = "page-image";
    this.image.hidden = false;
    this.renderedPageIndex = pageIndex;
  }

  private trimPageImageCache(maxPages: number): void {
    const decodedLimit = this.decodedCacheLimitBytes();
    while (this.pageImages.size > maxPages
      || this.cachedEncodedBytes > PREFETCH_CACHE_MAX_BYTES
      || this.cachedDecodedBytes > decodedLimit) {
      const candidates = [...this.pageImages.keys()].filter((page) =>
        page !== this.pageIndex && page !== this.renderedPageIndex);
      if (candidates.length === 0) break;
      const farthest = candidates.reduce((result, page) => {
        const distance = Math.abs(page - this.pageIndex);
        const farthestDistance = Math.abs(result - this.pageIndex);
        return distance > farthestDistance || (distance === farthestDistance && page > result) ? page : result;
      });
      this.releasePageImage(farthest);
    }
  }

  private prunePrefetchedPages(pageIndex: number): void {
    for (const cachedPage of this.pageImages.keys()) {
      if (cachedPage === this.renderedPageIndex || cachedPage >= pageIndex - PAGE_CACHE_BACKTRACK) continue;
      this.releasePageImage(cachedPage);
    }
    this.trimPageImageCache(this.cachePageLimit());
  }

  private clearPrefetchCache(): void {
    for (const cachedPage of this.pageImages.keys()) {
      if (cachedPage !== this.renderedPageIndex) this.releasePageImage(cachedPage);
    }
    this.trimPageImageCache(this.cachePageLimit());
  }

  private releasePageImage(pageIndex: number): void {
    const entry = this.pageImages.get(pageIndex);
    if (!entry) return;
    this.pageImages.delete(pageIndex);
    this.cachedEncodedBytes = Math.max(0, this.cachedEncodedBytes - entry.encodedBytes);
    this.cachedDecodedBytes = Math.max(0, this.cachedDecodedBytes - entry.decodedBytes);
    entry.image.onload = null;
    entry.image.onerror = null;
    entry.image.removeAttribute("src");
    entry.image.hidden = true;
    entry.image.style.position = "";
    entry.image.style.left = "";
    entry.image.style.top = "";
    entry.image.style.width = "";
    entry.image.style.height = "";
    entry.image.style.maxWidth = "";
    entry.image.style.maxHeight = "";
    entry.image.style.transform = "";
    entry.image.remove();
    (this.bridge.revokeObjectURL ?? URL.revokeObjectURL.bind(URL))(entry.objectUrl);
    if (this.image === entry.image) {
      this.image.removeAttribute("id");
      this.image = this.bootstrapImage;
      this.renderedPageIndex = undefined;
    }
  }

  private cancelPrefetch(): void {
    const task = this.prefetchTask;
    this.prefetchTask = undefined;
    if (this.prefetchTimer !== undefined) clearTimeout(this.prefetchTimer);
    this.prefetchTimer = undefined;
    if (!task) return;
    task.cancelled = true;
    void this.bridge.invoke("cancel_render", { requestToken: task.requestToken }).catch(() => undefined);
  }

  private clearPrefetchState(): void {
    this.cancelPrefetch();
    this.clearPrefetchCache();
    this.prefetchCursor = 0;
    this.prefetchCapacityBlocked = false;
  }

  private async closeCurrentDocument(): Promise<void> {
    const current = this.current;
    ++this.generationToken;
    ++this.renderToken;
    if (this.zoomRenderTimer !== undefined) {
      clearTimeout(this.zoomRenderTimer);
      this.zoomRenderTimer = undefined;
    }
    this.cancelCurrentRender();
    this.clearPrefetchState();
    this.clearTextLayerState();
    this.clearPageLinksState();
    this.clearSelectionOverlay();
    this.hidePageContextMenu();
    this.clearThumbnails();
    this.outlineLoaded = false;
    this.outlineItems = [];
    this.renderOutline();
    this.setSidebarOpen(false);
    this.current = undefined;
    this.currentPath = undefined;
    this.bookmarks = [];
    this.renderBookmarks();
    this.invalidateSearch();
    this.setBookmarksPanel(false);
    this.pageIndex = 0;
    if (this.scrollTimer !== undefined) clearTimeout(this.scrollTimer);
    this.scrollTimer = undefined;
    this.clearImage();
    this.loading.hidden = false;
    this.status.textContent = "Closing document…";
    this.updateControls();
    if (!current) { this.loading.hidden = true; this.empty.hidden = false; return; }
    try {
      await this.bridge.invoke("close_pdf", { documentId: current.document_id, generation: current.generation });
      this.status.textContent = "Ready";
    } catch (error) { this.showError(error); }
    finally {
      this.loading.hidden = true;
      this.pageStack.hidden = true;
      this.pageStack.replaceChildren();
      this.pageSlots = [];
      this.name.textContent = "No document open";
      this.empty.hidden = false;
      this.pageNumber.value = "";
      this.pageTotal.textContent = "/ —";
      this.pageSize.textContent = "";
    }
  }

  private clearImage(): void {
    for (const pageIndex of [...this.pageImages.keys()]) this.releasePageImage(pageIndex);
    this.cachedEncodedBytes = 0;
    this.cachedDecodedBytes = 0;
    this.renderedPageIndex = undefined;
    this.image = this.bootstrapImage;
    this.image.id = "page-image";
    this.image.onload = null;
    this.image.onerror = null;
    this.image.removeAttribute("src");
    this.image.hidden = true;
    this.image.dataset.pageIndex = "";
    this.image.style.position = "";
    this.image.style.left = "";
    this.image.style.top = "";
    this.image.style.width = "";
    this.image.style.height = "";
    this.image.style.maxWidth = "";
    this.image.style.maxHeight = "";
    this.image.style.transform = "";
  }

  private cancelCurrentRender(): void {
    const token = this.activeRequestToken;
    this.activeRequestToken = undefined;
    if (token) void this.bridge.invoke("cancel_render", { requestToken: token }).catch(() => undefined);
  }

  private clearError(): void { this.error.hidden = true; this.error.textContent = ""; }
  private showError(error: unknown): void {
    const message = errorMessage(error);
    this.status.textContent = "Unable to display PDF";
    this.error.textContent = message;
    this.error.hidden = false;
  }

  private updateControls(): void {
    const doc = this.current;
    this.closeButton.disabled = !doc;
    if (this.sidebarToggle) this.sidebarToggle.disabled = !doc;
    if (this.findToggleButton) this.findToggleButton.disabled = !doc;
    if (this.zoomInButton) this.zoomInButton.disabled = !doc || this.zoom >= 4;
    if (this.zoomOutButton) this.zoomOutButton.disabled = !doc || this.zoom <= 0.25;
    if (this.zoomLevel instanceof HTMLButtonElement) this.zoomLevel.disabled = !doc;
    if (this.rotateLeftButton) this.rotateLeftButton.disabled = !doc;
    if (this.rotateRightButton) this.rotateRightButton.disabled = !doc;
    const menuRotateLeft = this.optional<HTMLButtonElement>("#menu-rotate-left");
    const menuRotateRight = this.optional<HTMLButtonElement>("#menu-rotate-right");
    const menuPrint = this.optional<HTMLButtonElement>("#menu-print");
    if (menuRotateLeft) menuRotateLeft.disabled = !doc;
    if (menuRotateRight) menuRotateRight.disabled = !doc;
    if (menuPrint) menuPrint.disabled = !doc;
    if (this.printButton) this.printButton.disabled = !doc;
    const canExport = Boolean(doc && this.bridge.savePageImage && !this.exportingPage);
    if (this.exportTrigger) this.exportTrigger.disabled = !canExport;
    if (!canExport) this.setExportMenuOpen(false);
    for (const format of ["png", "jpg", "pdf"] as const) {
      const button = this.optional<HTMLButtonElement>(`#menu-export-${format}`);
      if (button) button.disabled = !canExport;
    }
    this.previousButton.disabled = !doc || this.pageIndex <= 0;
    this.nextButton.disabled = !doc || this.pageIndex >= doc.page_count - 1;
    this.pageNumber.disabled = !doc;
    this.pageNumber.max = doc ? String(doc.page_count) : "";
    if (doc) this.pageNumber.value = String(this.pageIndex + 1);
    this.pageTotal.textContent = doc ? `/ ${doc.page_count}` : "/ —";
    this.bookmarkButton.disabled = !doc;
    this.bookmarksToggle.disabled = !doc;
    this.searchInput.disabled = !doc;
    this.searchButton.disabled = !doc;
    this.searchMatchCase.disabled = !doc;
    this.searchWholeWord.disabled = !doc;
    const currentIsBookmarked = this.bookmarks.some((bookmark) => bookmark.pageNumber === this.pageIndex + 1);
    this.bookmarkButton.textContent = currentIsBookmarked ? "★" : "☆";
    this.bookmarkButton.dataset.bookmarked = String(currentIsBookmarked);
    this.bookmarkButton.setAttribute("aria-label", currentIsBookmarked ? "Remove bookmark from current page" : "Bookmark current page");
    this.bookmarkButton.title = currentIsBookmarked ? "Remove bookmark" : "Bookmark current page";
    this.openButton.disabled = false;
  }

  // ---------------------------------------------------------------------------
  // Text Layer, Hyperlinks & Selection Overlays
  // ---------------------------------------------------------------------------
  private clearTextLayerState(): void {
    this.textLayerCache.clear();
    this.textLayerPending.clear();
  }

  private clearPageLinksState(): void {
    this.pageLinksCache.clear();
    this.pageLinksPending.clear();
  }

  private clearRenderedTextLayers(): void {
    this.viewer.querySelectorAll(".text-layer, .link-layer").forEach((el) => el.remove());
    this.clearSelectionOverlay();
  }

  private applyOverlayLayerLayout(
    layer: HTMLElement,
    slot: HTMLElement,
    pageW: number,
    pageH: number,
    withFontScale: boolean,
  ): void {
    if (withFontScale) {
      const pageHRotated = this.rotation % 180 === 0 ? pageH : pageW;
      const slotH = slot.clientHeight;
      const scaleY = slotH > 0 && pageHRotated > 0 ? slotH / pageHRotated : 1;
      layer.style.fontSize = `${(100 * scaleY).toFixed(2)}px`;
    }
    if (this.rotation === 0) {
      layer.style.position = "";
      layer.style.inset = "";
      layer.style.left = "";
      layer.style.top = "";
      layer.style.width = "";
      layer.style.height = "";
      layer.style.transform = "";
      return;
    }
    if (this.rotation === 180) {
      layer.style.position = "absolute";
      layer.style.inset = "0";
      layer.style.left = "";
      layer.style.top = "";
      layer.style.width = "";
      layer.style.height = "";
      layer.style.transform = "rotate(180deg)";
      return;
    }
    layer.style.position = "absolute";
    layer.style.inset = "auto";
    layer.style.left = "50%";
    layer.style.top = "50%";
    layer.style.width = `${((100 * pageW) / pageH).toFixed(4)}%`;
    layer.style.height = `${((100 * pageH) / pageW).toFixed(4)}%`;
    layer.style.transform = `translate(-50%, -50%) rotate(${this.rotation}deg)`;
  }

  private syncOverlayLayerLayouts(): void {
    const doc = this.current;
    if (!doc) return;
    this.viewer.querySelectorAll<HTMLElement>(".text-layer, .link-layer, .search-highlight-layer").forEach((layer) => {
      const slot = layer.parentElement;
      if (!slot) return;
      const pageW = Number(layer.dataset.pageWidth) || doc.page_width_points;
      const pageH = Number(layer.dataset.pageHeight) || doc.page_height_points;
      if (pageW > 0 && pageH > 0) {
        this.applyOverlayLayerLayout(layer, slot, pageW, pageH, layer.classList.contains("text-layer"));
      }
    });
  }

  private async fetchAndRenderTextLayer(pageIndex: number, doc: OpenPdfResult): Promise<void> {
    if (this.current?.document_id !== doc.document_id || this.current.generation !== doc.generation) return;
    const pendingKey = `${doc.document_id}:${doc.generation}:${pageIndex}`;
    if (this.textLayerPending.has(pendingKey)) return;
    this.textLayerPending.add(pendingKey);
    try {
      let spans = this.textLayerCache.get(pageIndex);
      if (!spans) {
        try {
          const buffer = await this.bridge.invoke<ArrayBuffer>("get_text_layer", {
            documentId: doc.document_id,
            generation: doc.generation,
            pageIndex,
          });
          if (this.current?.document_id !== doc.document_id || this.current.generation !== doc.generation) return;
          const rawSpans = parseTextLayerBuffer(buffer);
          spans = coalesceTextSpans(rawSpans);
          this.textLayerCache.set(pageIndex, spans);
        } catch {
          return;
        }
      }
      if (!spans.length) return;
      if (this.current?.document_id !== doc.document_id || this.current.generation !== doc.generation) return;
      const slot = this.pageSlots[pageIndex];
      if (!slot) return;
      const pageW = doc.page_width_points;
      const pageH = doc.page_height_points;
      if (pageW <= 0 || pageH <= 0) return;
      slot.querySelectorAll(".text-layer").forEach((el) => el.remove());
      const layer = this.appDocument().createElement("div");
      layer.className = "text-layer";
      layer.setAttribute("aria-hidden", "true");
      layer.dataset.pageWidth = String(pageW);
      layer.dataset.pageHeight = String(pageH);
      this.applyOverlayLayerLayout(layer, slot, pageW, pageH, true);
      for (const span of spans) {
        const el = this.appDocument().createElement("span");
        el.textContent = span.t;
        el.style.left = ((span.x / pageW) * 100).toFixed(4) + "%";
        el.style.top = ((span.y / pageH) * 100).toFixed(4) + "%";
        el.style.width = ((span.w / pageW) * 100).toFixed(4) + "%";
        el.style.height = ((span.h / pageH) * 100).toFixed(4) + "%";
        el.style.fontSize = (span.h / 100).toFixed(4) + "em";
        layer.appendChild(el);
      }
      slot.appendChild(layer);

      if (!slot.querySelector(".selection-layer")) {
        const selLayer = this.appDocument().createElement("div");
        selLayer.className = "selection-layer";
        selLayer.setAttribute("aria-hidden", "true");
        slot.appendChild(selLayer);
      }
    } finally {
      this.textLayerPending.delete(pendingKey);
    }
  }

  private async fetchAndRenderPageLinks(pageIndex: number, doc: OpenPdfResult): Promise<void> {
    if (this.current?.document_id !== doc.document_id || this.current.generation !== doc.generation) return;
    const pendingKey = `${doc.document_id}:${doc.generation}:${pageIndex}`;
    if (this.pageLinksPending.has(pendingKey)) return;
    this.pageLinksPending.add(pendingKey);
    try {
      let links = this.pageLinksCache.get(pageIndex);
      if (!links) {
        try {
          const buffer = await this.bridge.invoke<ArrayBuffer>("get_page_links", {
            documentId: doc.document_id,
            generation: doc.generation,
            pageIndex,
          });
          if (this.current?.document_id !== doc.document_id || this.current.generation !== doc.generation) return;
          links = parsePageLinksBuffer(buffer);
          this.pageLinksCache.set(pageIndex, links);
        } catch {
          return;
        }
      }
      if (!links.length) return;
      if (this.current?.document_id !== doc.document_id || this.current.generation !== doc.generation) return;
      const slot = this.pageSlots[pageIndex];
      if (!slot) return;
      const pageW = doc.page_width_points;
      const pageH = doc.page_height_points;
      if (pageW <= 0 || pageH <= 0) return;

      slot.querySelectorAll(".link-layer").forEach((el) => el.remove());
      const layer = this.appDocument().createElement("div");
      layer.className = "link-layer";
      layer.dataset.pageWidth = String(pageW);
      layer.dataset.pageHeight = String(pageH);
      this.applyOverlayLayerLayout(layer, slot, pageW, pageH, false);

      for (const link of links) {
        const hotspot = this.appDocument().createElement("button");
        hotspot.type = "button";
        hotspot.className = "pdf-link-hotspot";
        hotspot.style.left = ((link.x / pageW) * 100).toFixed(4) + "%";
        hotspot.style.top = ((link.y / pageH) * 100).toFixed(4) + "%";
        hotspot.style.width = ((link.w / pageW) * 100).toFixed(4) + "%";
        hotspot.style.height = ((link.h / pageH) * 100).toFixed(4) + "%";
        if (link.kind === "page" && typeof link.targetPage === "number") {
          const dest = link.targetPage;
          hotspot.title = `Go to page ${dest + 1}`;
          hotspot.setAttribute("aria-label", `Go to page ${dest + 1}`);
          hotspot.addEventListener("click", () => this.navigateToPage(dest));
        } else if (link.kind === "uri" && link.uri) {
          const url = link.uri;
          hotspot.title = url;
          hotspot.setAttribute("aria-label", `Open external link ${url}`);
          hotspot.addEventListener("click", () => {
            void this.bridge.invoke("open_external_url", { url }).catch((err) => this.showError(err));
          });
        }
        layer.append(hotspot);
      }
      slot.append(layer);
    } finally {
      this.pageLinksPending.delete(pendingKey);
    }
  }

  private clearSelectionOverlay(): void {
    if (this.selectionOverlayRafId !== null) {
      cancelAnimationFrame(this.selectionOverlayRafId);
      this.selectionOverlayRafId = null;
    }
    this.viewer.querySelectorAll(".selection-layer").forEach((layer) => layer.replaceChildren());
  }

  private scheduleSelectionOverlayUpdate(): void {
    if (this.selectionOverlayRafId !== null) return;
    this.selectionOverlayRafId = requestAnimationFrame(() => {
      this.selectionOverlayRafId = null;
      this.updateSelectionOverlay();
    });
  }

  private updateSelectionOverlay(): void {
    const doc = this.appDocument();
    const selection = doc.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      this.clearSelectionOverlay();
      return;
    }
    const range = selection.getRangeAt(0);
    const startNode = range.startContainer;
    const endNode = range.endContainer;
    const startSlot = (startNode instanceof Element ? startNode : startNode.parentElement)?.closest<HTMLElement>(".page-slot");
    const endSlot = (endNode instanceof Element ? endNode : endNode.parentElement)?.closest<HTMLElement>(".page-slot");
    if (!startSlot && !endSlot) {
      this.clearSelectionOverlay();
      return;
    }
    const clientRects = range.getClientRects();
    if (!clientRects || clientRects.length === 0) {
      this.clearSelectionOverlay();
      return;
    }

    this.viewer.querySelectorAll(".selection-layer").forEach((layer) => layer.replaceChildren());
    for (let i = 0; i < this.pageSlots.length; i++) {
      const slot = this.pageSlots[i];
      if (!slot) continue;
      const slotRect = slot.getBoundingClientRect();
      if (slotRect.width <= 0 || slotRect.height <= 0) continue;

      const slotRects: DOMRect[] = [];
      for (let r = 0; r < clientRects.length; r++) {
        const cr = clientRects[r]!;
        if (cr.width <= 0 || cr.height <= 0) continue;
        if (
          cr.bottom > slotRect.top + 0.5
          && cr.top < slotRect.bottom - 0.5
          && cr.right > slotRect.left + 0.5
          && cr.left < slotRect.right - 0.5
        ) {
          slotRects.push(cr);
        }
      }
      if (slotRects.length === 0) continue;

      const merged = mergeLineRects(slotRects, slotRect);
      if (merged.length === 0) continue;

      let layer = slot.querySelector<HTMLElement>(".selection-layer");
      if (!layer) {
        layer = doc.createElement("div");
        layer.className = "selection-layer";
        layer.setAttribute("aria-hidden", "true");
        slot.appendChild(layer);
      }
      for (const m of merged) {
        const div = doc.createElement("div");
        div.className = "selection-rect";
        div.style.left = m.x.toFixed(2) + "px";
        div.style.top = m.y.toFixed(2) + "px";
        div.style.width = m.w.toFixed(2) + "px";
        div.style.height = m.h.toFixed(2) + "px";
        layer.appendChild(div);
      }
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function encodePageJpeg(png: ArrayBuffer, document: Document): Promise<ArrayBuffer> {
  const bitmap = await createImageBitmap(new Blob([png], { type: "image/png" }));
  const canvas = document.createElement("canvas");
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("JPEG encoding is unavailable.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => {
        if (!result || result.type !== "image/jpeg") reject(new Error("JPEG encoding failed."));
        else resolve(result);
      }, "image/jpeg", 0.92);
    });
    return await blob.arrayBuffer();
  } finally {
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}
