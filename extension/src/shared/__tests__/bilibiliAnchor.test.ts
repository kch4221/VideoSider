import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createBoundedBilibiliAnchorWatcher,
  inspectBilibiliSidebarHydration,
  isBilibiliSidebarHydrated,
  isHostAlreadyAtAnchor,
  isHydratedThumbnailImage,
  normalizeDisplayMode,
  resolveBilibiliSidebarAnchor,
  resolveEffectiveDisplayMode,
  type AnchorDocumentLike,
  type AnchorElementLike,
  type AnchorNodeLike,
} from '../bilibiliAnchor';

class MockElement implements AnchorElementLike {
  readonly tagName: string;
  readonly id: string;
  readonly classes: Set<string>;
  readonly attrs: Record<string, string>;
  complete?: boolean;
  naturalWidth?: number;
  currentSrc?: string;
  src?: string;
  parentElement: MockElement | null = null;
  children: MockElement[] = [];

  constructor(
    opts: {
      tagName?: string;
      id?: string;
      classes?: string[];
      attrs?: Record<string, string>;
      complete?: boolean;
      naturalWidth?: number;
      currentSrc?: string;
      src?: string;
    } = {}
  ) {
    this.tagName = (opts.tagName ?? 'div').toLowerCase();
    this.id = opts.id ?? '';
    this.classes = new Set(opts.classes ?? []);
    this.attrs = opts.attrs ?? {};
    this.complete = opts.complete;
    this.naturalWidth = opts.naturalWidth;
    this.currentSrc = opts.currentSrc;
    this.src = opts.src ?? opts.attrs?.src;
  }

  get firstChild(): AnchorNodeLike | null {
    return this.children[0] ?? null;
  }

  get childElementCount(): number {
    return this.children.length;
  }

  getAttribute(name: string): string | null {
    if (name === 'src' && this.src !== undefined) return this.src;
    return this.attrs[name] ?? null;
  }

  get nextSibling(): AnchorNodeLike | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    if (idx < 0 || idx + 1 >= this.parentElement.children.length) return null;
    return this.parentElement.children[idx + 1];
  }

  appendChild(child: MockElement): MockElement {
    if (child.parentElement) {
      child.parentElement.removeChild(child);
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: MockElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
    }
  }

  insertBefore(newNode: AnchorNodeLike, referenceNode: AnchorNodeLike | null): AnchorNodeLike {
    const node = newNode as MockElement;
    if (node.parentElement) {
      node.parentElement.removeChild(node);
    }
    node.parentElement = this;
    if (!referenceNode) {
      this.children.push(node);
      return node;
    }
    const idx = this.children.indexOf(referenceNode as MockElement);
    if (idx >= 0) {
      this.children.splice(idx, 0, node);
    } else {
      this.children.push(node);
    }
    return node;
  }

  contains(other: AnchorNodeLike | null): boolean {
    if (!other) return false;
    let cursor: AnchorNodeLike | null = other;
    while (cursor) {
      if (cursor === this) return true;
      cursor = cursor.parentElement;
    }
    return false;
  }

  matchesSimple(part: string): boolean {
    if (part.startsWith('#')) return this.id === part.slice(1);
    if (part.startsWith('.')) return this.classes.has(part.slice(1));
    if (part.startsWith('[class*="') && part.endsWith('"]')) {
      const needle = part.slice(9, -2);
      return Array.from(this.classes).some((c) => c.includes(needle));
    }
    const attrContains = part.match(/^([a-z0-9_-]*)\[([a-z0-9_-]+)\*="([^"]+)"\]$/i);
    if (attrContains) {
      const [, tag, attr, needle] = attrContains;
      if (tag && this.tagName !== tag.toLowerCase()) return false;
      const val = this.attrs[attr] ?? '';
      return val.includes(needle);
    }
    return this.tagName === part.toLowerCase();
  }

  querySelectorAll(selector: string): AnchorElementLike[] {
    const parts = selector.trim().split(/\s+/);
    const results: MockElement[] = [];
    const seen = new Set<MockElement>();
    const search = (root: MockElement, idx: number): void => {
      for (const child of root.children) {
        if (child.matchesSimple(parts[idx])) {
          if (idx === parts.length - 1) {
            if (!seen.has(child)) {
              seen.add(child);
              results.push(child);
            }
          } else {
            search(child, idx + 1);
          }
        }
        search(child, idx);
      }
    };
    search(this, 0);
    return results;
  }

  querySelector(selector: string): AnchorElementLike | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function createMockDocument(
  root: MockElement,
  getReadyState: () => DocumentReadyState = () => 'complete'
): AnchorDocumentLike {
  return {
    get readyState() {
      return getReadyState();
    },
    querySelector: (selector) => root.querySelector(selector),
    querySelectorAll: (selector) => root.querySelectorAll(selector),
  };
}

describe('Bilibili Inline Anchor Resolution (Above Danmaku List & Fallbacks)', () => {
  it('places host immediately before #danmukuBox inside .right-container-inner', () => {
    const body = new MockElement();
    const sidebar = body.appendChild(new MockElement({ classes: ['right-container-inner'] }));
    const upCard = sidebar.appendChild(new MockElement({ classes: ['up-panel-container'] }));
    const danmakuBox = sidebar.appendChild(
      new MockElement({ id: 'danmukuBox', classes: ['danmaku-box'] })
    );
    const recList = sidebar.appendChild(new MockElement({ classes: ['recommend-list-v1'] }));

    const doc = createMockDocument(body);
    const anchor = resolveBilibiliSidebarAnchor(doc);

    expect(anchor).not.toBeNull();
    expect(anchor!.kind).toBe('danmaku');
    expect(anchor!.parent).toBe(sidebar);
    expect(anchor!.referenceNode).toBe(danmakuBox);

    // Inserting host at anchor puts it between UP card and #danmukuBox
    const host = new MockElement({ id: 'videosider-overlay-host' });
    sidebar.insertBefore(host, anchor!.referenceNode);
    expect(sidebar.children).toEqual([upCard, host, danmakuBox, recList]);
    expect(isHostAlreadyAtAnchor(host, anchor!)).toBe(true);
  });

  it('resolves .danmaku-box or .bui-collapse-wrap when #danmukuBox ID is absent', () => {
    const body = new MockElement();
    const sidebar = body.appendChild(new MockElement({ classes: ['right-container'] }));
    const dmClassOnly = sidebar.appendChild(new MockElement({ classes: ['danmaku-box'] }));

    const anchor1 = resolveBilibiliSidebarAnchor(createMockDocument(body));
    expect(anchor1?.kind).toBe('danmaku');
    expect(anchor1?.referenceNode).toBe(dmClassOnly);

    sidebar.removeChild(dmClassOnly);
    const collapseWrap = sidebar.appendChild(new MockElement({ classes: ['bui-collapse-wrap'] }));
    const anchor2 = resolveBilibiliSidebarAnchor(createMockDocument(body));
    expect(anchor2?.kind).toBe('danmaku');
    expect(anchor2?.referenceNode).toBe(collapseWrap);
  });

  it('falls back to right below UP card inside .right-container-inner when Danmaku box is absent', () => {
    const body = new MockElement();
    const sidebar = body.appendChild(new MockElement({ classes: ['right-container-inner'] }));
    const upCard = sidebar.appendChild(new MockElement({ classes: ['up-panel-container'] }));
    const recList = sidebar.appendChild(new MockElement({ classes: ['recommend-list-v1'] }));

    const host = new MockElement({ id: 'videosider-overlay-host' });
    const doc = createMockDocument(body);
    const anchor = resolveBilibiliSidebarAnchor(doc, host);

    expect(anchor).not.toBeNull();
    expect(anchor!.kind).toBe('sidebar-after-up');
    expect(anchor!.parent).toBe(sidebar);
    expect(anchor!.referenceNode).toBe(recList);

    sidebar.insertBefore(host, anchor!.referenceNode);
    expect(sidebar.children).toEqual([upCard, host, recList]);
    // Re-resolving with excludeNode=host stays idempotent
    const anchorAgain = resolveBilibiliSidebarAnchor(doc, host);
    expect(anchorAgain?.referenceNode).toBe(recList);
    expect(isHostAlreadyAtAnchor(host, anchorAgain!)).toBe(true);
  });

  it('falls back to top of Bangumi .plp-r panel when no UP card or Danmaku box exists', () => {
    const body = new MockElement();
    const bangumiRight = body.appendChild(new MockElement({ classes: ['plp-r'] }));
    const epList = bangumiRight.appendChild(new MockElement({ classes: ['ep-list-wrapper'] }));

    const anchor = resolveBilibiliSidebarAnchor(createMockDocument(body));
    expect(anchor).not.toBeNull();
    expect(anchor!.kind).toBe('sidebar-top');
    expect(anchor!.parent).toBe(bangumiRight);
    expect(anchor!.referenceNode).toBe(epList);
  });

  it('returns null when no right-sidebar container exists (triggering graceful floating fallback)', () => {
    const body = new MockElement();
    body.appendChild(new MockElement({ id: 'bilibili-player' }));

    expect(resolveBilibiliSidebarAnchor(createMockDocument(body))).toBeNull();
  });
});

describe('Display Mode Defaults & Mode Switching Resolution', () => {
  it('defaults to inline on Bilibili video pages when anchor is available and floating on YouTube', () => {
    expect(
      resolveEffectiveDisplayMode({
        platform: 'bilibili',
        savedPreference: null,
        hasInlineAnchor: true,
      })
    ).toBe('inline');

    expect(
      resolveEffectiveDisplayMode({
        platform: 'youtube',
        savedPreference: null,
        hasInlineAnchor: true,
      })
    ).toBe('floating');

    expect(
      resolveEffectiveDisplayMode({
        platform: 'youtube',
        savedPreference: 'inline',
        hasInlineAnchor: true,
      })
    ).toBe('floating');
  });

  it('gracefully falls back to floating on Bilibili if no sidebar anchor exists', () => {
    expect(
      resolveEffectiveDisplayMode({
        platform: 'bilibili',
        savedPreference: null,
        hasInlineAnchor: false,
      })
    ).toBe('floating');

    expect(
      resolveEffectiveDisplayMode({
        platform: 'bilibili',
        savedPreference: 'inline',
        hasInlineAnchor: false,
      })
    ).toBe('floating');
  });

  it('respects explicit inline <-> floating user toggle on Bilibili', () => {
    expect(
      resolveEffectiveDisplayMode({
        platform: 'bilibili',
        savedPreference: 'floating',
        hasInlineAnchor: true,
      })
    ).toBe('floating');

    expect(
      resolveEffectiveDisplayMode({
        platform: 'bilibili',
        savedPreference: 'inline',
        hasInlineAnchor: true,
      })
    ).toBe('inline');

    expect(normalizeDisplayMode('inline')).toBe('inline');
    expect(normalizeDisplayMode('floating')).toBe('floating');
    expect(normalizeDisplayMode('unknown')).toBeNull();
  });
});

describe('Bounded Bilibili Anchor Watcher & Vue 3 Hydration Safety Guard', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('isHydratedThumbnailImage strictly rejects SSR placeholders/unloaded images and accepts real decoded remote thumbnails', () => {
    expect(isHydratedThumbnailImage(null)).toBe(false);
    expect(isHydratedThumbnailImage(new MockElement({ tagName: 'img', src: '' }))).toBe(false);
    expect(
      isHydratedThumbnailImage(
        new MockElement({
          tagName: 'img',
          src: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
          complete: true,
          naturalWidth: 1,
        })
      )
    ).toBe(false);
    expect(
      isHydratedThumbnailImage(
        new MockElement({
          tagName: 'img',
          src: 'https://i0.hdslb.com/bfs/archive/thumb.jpg',
          complete: false,
          naturalWidth: 0,
        })
      )
    ).toBe(false);
    expect(
      isHydratedThumbnailImage(
        new MockElement({
          tagName: 'img',
          src: 'https://i0.hdslb.com/bfs/archive/tiny-icon.png',
          complete: true,
          naturalWidth: 16,
        })
      )
    ).toBe(false);
    expect(
      isHydratedThumbnailImage(
        new MockElement({
          tagName: 'img',
          src: '//i0.hdslb.com/bfs/archive/real-cover.jpg',
          complete: true,
          naturalWidth: 320,
        })
      )
    ).toBe(true);
  });

  it('REGRESSION: NEVER fooled by Bilibili raw SSR HTML (#danmukuBox + recommendation <a> links while thumbnails are grey & #commentapp is empty)', () => {
    vi.useFakeTimers();

    // Build an exact replica of Bilibili's raw SSR HTML BEFORE Vue 3 hydrates:
    // - document.readyState is ALREADY 'complete'
    // - #danmukuBox + .bui-collapse-header ALREADY exist in SSR HTML
    // - .video-page-card-small + a[href*="/video/"] (titles, UP names, view counts) ALREADY exist in SSR HTML
    // - .pic-box img is an empty/unloaded grey placeholder (no src or naturalWidth=0)
    // - #commentapp is completely empty (<bili-comments> NOT mounted yet!)
    // - Even if #bilibili-player <video> boots independently, Vue sidebar has NOT hydrated yet!
    const body = new MockElement();
    const player = body.appendChild(new MockElement({ id: 'bilibili-player' }));
    const commentApp = body.appendChild(new MockElement({ id: 'commentapp' }));
    const rightContainer = body.appendChild(new MockElement({ classes: ['right-container'] }));
    const sidebar = rightContainer.appendChild(
      new MockElement({ classes: ['right-container-inner'] })
    );
    sidebar.appendChild(new MockElement({ classes: ['up-panel-container'] }));
    const danmakuBox = sidebar.appendChild(
      new MockElement({ id: 'danmukuBox', classes: ['danmaku-box'] })
    );
    danmakuBox.appendChild(new MockElement({ classes: ['bui-collapse-header'] }));
    const recList = sidebar.appendChild(
      new MockElement({ id: 'reco_list', classes: ['recommend-list-v1'] })
    );
    const recCard = recList.appendChild(new MockElement({ classes: ['video-page-card-small'] }));
    recCard.appendChild(
      new MockElement({ tagName: 'a', attrs: { href: '/video/BV1SSRLinkOnly' } })
    );
    const picBox = recCard.appendChild(new MockElement({ classes: ['pic-box'] }));
    const greyPlaceholderImg = picBox.appendChild(
      new MockElement({ tagName: 'img', src: '', complete: false, naturalWidth: 0 })
    );

    const doc = createMockDocument(body, () => 'complete');

    // Step 1: Raw SSR HTML MUST report hydrated=false despite #danmukuBox and a[href*="/video/"]!
    const ssrStatus = inspectBilibiliSidebarHydration(doc);
    expect(ssrStatus.hasHydratedDanmaku).toBe(true);
    expect(ssrStatus.hasRecommendationCards).toBe(true);
    expect(ssrStatus.hasHydratedThumbnails).toBe(false);
    expect(ssrStatus.hasHydratedComments).toBe(false);
    expect(ssrStatus.hydrated).toBe(false);

    // Step 2: Even if <video> player boots early, SSR grey thumbnails + empty #commentapp STILL report hydrated=false!
    player.appendChild(new MockElement({ tagName: 'video' }));
    expect(inspectBilibiliSidebarHydration(doc).hydrated).toBe(false);

    const received: Array<string | null> = [];
    const watcher = createBoundedBilibiliAnchorWatcher({
      doc,
      timeoutMs: 9000,
      retryDelaysMs: [200, 600, 1200, 2400, 4000, 6000],
      settleDelayMs: 300,
      fallbackHydrationWaitMs: 1500,
      onAnchor: (a) => received.push(a?.kind ?? 'none'),
    });

    // Step 3: Even well past fallbackHydrationWaitMs (1500ms -> 3500ms), watcher MUST NOT inject
    // into Vue's unhydrated SSR sidebar!
    vi.advanceTimersByTime(3500);
    expect(received).toEqual([]);
    expect(watcher.isActive()).toBe(true);

    // Step 4: Vue 3 finishes hydrating: b-img lazy loader loads real thumbnail & <bili-comments> mounts!
    greyPlaceholderImg.src = 'https://i0.hdslb.com/bfs/archive/hydrated-thumb.jpg';
    greyPlaceholderImg.complete = true;
    greyPlaceholderImg.naturalWidth = 320;
    commentApp.appendChild(new MockElement({ tagName: 'bili-comments' }));

    const hydratedStatus = inspectBilibiliSidebarHydration(doc);
    expect(hydratedStatus.hasHydratedThumbnails).toBe(true);
    expect(hydratedStatus.hasHydratedComments).toBe(true);
    expect(hydratedStatus.hydrated).toBe(true);

    // Next retry (at t=4000ms) + settleDelayMs (300ms) -> cleanly emits danmaku and stops!
    vi.advanceTimersByTime(1000);
    expect(received).toEqual(['danmaku']);
    expect(watcher.isActive()).toBe(false);
  });

  it('stays safely in floating mode (emits null) if SSR recommendation thumbnails NEVER hydrate before timeoutMs', () => {
    vi.useFakeTimers();

    const body = new MockElement();
    const sidebar = body.appendChild(new MockElement({ classes: ['right-container-inner'] }));
    sidebar.appendChild(new MockElement({ id: 'danmukuBox', classes: ['danmaku-box'] }));
    const recCard = sidebar.appendChild(new MockElement({ classes: ['video-page-card-small'] }));
    recCard.appendChild(
      new MockElement({ tagName: 'a', attrs: { href: '/video/BV1StuckSSR' } })
    );
    const picBox = recCard.appendChild(new MockElement({ classes: ['pic-box'] }));
    picBox.appendChild(
      new MockElement({ tagName: 'img', src: '', complete: false, naturalWidth: 0 })
    );

    const received: Array<string | null> = [];
    const settled: boolean[] = [];
    const watcher = createBoundedBilibiliAnchorWatcher({
      doc: createMockDocument(body, () => 'complete'),
      timeoutMs: 4000,
      retryDelaysMs: [300, 900, 2000],
      fallbackHydrationWaitMs: 1000,
      onAnchor: (a) => received.push(a?.kind ?? 'none'),
      onSettled: (found) => settled.push(found),
    });

    vi.advanceTimersByTime(4200);
    // Must NEVER force-inject into unhydrated SSR sidebar; falls back safely to floating ('none')
    expect(received).toEqual(['none']);
    expect(settled).toEqual([false]);
    expect(watcher.isActive()).toBe(false);
  });

  it('respects MAIN-world Vue hydration probe: blocks while false, unlocks once true (even if thumbnails are ad-blocked)', async () => {
    vi.useFakeTimers();

    const body = new MockElement();
    const player = body.appendChild(new MockElement({ id: 'bilibili-player' }));
    player.appendChild(new MockElement({ tagName: 'video' }));
    const sidebar = body.appendChild(new MockElement({ classes: ['right-container-inner'] }));
    sidebar.appendChild(new MockElement({ id: 'danmukuBox', classes: ['danmaku-box'] }));
    const recCard = sidebar.appendChild(new MockElement({ classes: ['video-page-card-small'] }));
    recCard.appendChild(new MockElement({ tagName: 'a', attrs: { href: '/video/BV1Probe' } }));
    const picBox = recCard.appendChild(new MockElement({ classes: ['pic-box'] }));
    // Even if an image appeared early OR was blocked by an adblocker:
    picBox.appendChild(
      new MockElement({ tagName: 'img', src: '', complete: false, naturalWidth: 0 })
    );

    let vueReady = false;
    const probeVueHydration = vi.fn(async () => vueReady);
    const received: Array<string | null> = [];

    const watcher = createBoundedBilibiliAnchorWatcher({
      doc: createMockDocument(body, () => 'complete'),
      timeoutMs: 8000,
      retryDelaysMs: [300, 900, 1800],
      settleDelayMs: 250,
      fallbackHydrationWaitMs: 1000,
      probeVueHydration,
      onAnchor: (a) => received.push(a?.kind ?? 'none'),
    });

    // Probe returns false -> strictly blocked even past fallbackHydrationWaitMs!
    await vi.advanceTimersByTimeAsync(1400);
    expect(probeVueHydration).toHaveBeenCalled();
    expect(received).toEqual([]);

    // Vue 3 finishes hydrating (#app.__vue_app__ + _vnode + sidebar _vei) -> unlocks cleanly!
    vueReady = true;
    await vi.advanceTimersByTimeAsync(800);
    expect(received).toEqual(['danmaku']);
    expect(watcher.isActive()).toBe(false);
  });

  it('enforces SPA navigation minWaitMs before re-inserting into `.right-container-inner`', () => {
    vi.useFakeTimers();

    const body = new MockElement();
    const player = body.appendChild(new MockElement({ id: 'bilibili-player' }));
    player.appendChild(new MockElement({ tagName: 'video' }));
    const commentApp = body.appendChild(new MockElement({ id: 'commentapp' }));
    commentApp.appendChild(new MockElement({ tagName: 'bili-comments' }));
    const sidebar = body.appendChild(new MockElement({ classes: ['right-container-inner'] }));
    sidebar.appendChild(new MockElement({ id: 'danmukuBox', classes: ['danmaku-box'] }));

    const received: Array<string | null> = [];
    const watcher = createBoundedBilibiliAnchorWatcher({
      doc: createMockDocument(body, () => 'complete'),
      timeoutMs: 6000,
      settleDelayMs: 200,
      minWaitMs: 650,
      onAnchor: (a) => received.push(a?.kind ?? 'none'),
    });

    // Even though previous route's CSR DOM is still visible, must wait past minWaitMs (650ms) + settleDelayMs (200ms)
    vi.advanceTimersByTime(600);
    expect(received).toEqual([]);

    vi.advanceTimersByTime(350);
    expect(received).toEqual(['danmaku']);
    expect(watcher.isActive()).toBe(false);
  });

  it('NEVER injects while document.readyState is interactive or right-sidebar skeletons are still hydrating', () => {
    vi.useFakeTimers();

    let readyState: DocumentReadyState = 'interactive';
    const body = new MockElement();
    const rightContainer = body.appendChild(new MockElement({ classes: ['right-container'] }));
    const sidebar = rightContainer.appendChild(
      new MockElement({ classes: ['right-container-inner'] })
    );
    const danmakuBox = sidebar.appendChild(new MockElement({ id: 'danmukuBox' }));
    const skeleton = sidebar.appendChild(new MockElement({ classes: ['bili-video-card__skeleton'] }));

    const loadListeners: Array<() => void> = [];
    const loadTarget = {
      addEventListener: (_event: string, fn: EventListenerOrEventListenerObject) => {
        if (typeof fn === 'function') loadListeners.push(() => fn(new Event('load')));
      },
      removeEventListener: vi.fn(),
    } as unknown as Pick<Window, 'addEventListener' | 'removeEventListener'>;

    const received: Array<string | null> = [];
    const watcher = createBoundedBilibiliAnchorWatcher({
      doc: createMockDocument(body, () => readyState),
      timeoutMs: 8000,
      settleDelayMs: 300,
      fallbackHydrationWaitMs: 1500,
      onAnchor: (a) => received.push(a?.kind ?? 'none'),
      loadEventTarget: loadTarget,
    });

    // Even though #danmukuBox exists in SSR HTML, readyState is 'interactive' -> ZERO injection!
    expect(received).toEqual([]);
    expect(isBilibiliSidebarHydrated(createMockDocument(body, () => readyState))).toBe(false);

    vi.advanceTimersByTime(1000);
    expect(received).toEqual([]);

    // Page finishes load, but grey skeletons are STILL showing without decoded recommendation thumbnails
    readyState = 'complete';
    loadListeners.forEach((fn) => fn());
    vi.advanceTimersByTime(2000);
    expect(received).toEqual([]);

    // Vue finishes hydrating: removes skeleton, mounts danmaku controls + decoded recommendation thumbnail!
    sidebar.removeChild(skeleton);
    danmakuBox.appendChild(new MockElement({ classes: ['bui-collapse-header'] }));
    const recCard = sidebar.appendChild(new MockElement({ classes: ['video-page-card-small'] }));
    recCard.appendChild(
      new MockElement({ tagName: 'a', attrs: { href: '/video/BV1Hydrated123' } })
    );
    const picBox = recCard.appendChild(new MockElement({ classes: ['pic-box'] }));
    picBox.appendChild(
      new MockElement({
        tagName: 'img',
        src: 'https://i0.hdslb.com/bfs/archive/hydrated.jpg',
        complete: true,
        naturalWidth: 320,
      })
    );

    const status = inspectBilibiliSidebarHydration(createMockDocument(body, () => readyState));
    expect(status.hydrated).toBe(true);
    expect(status.hasHydratedThumbnails).toBe(true);

    // Advance past retry + settleDelayMs -> cleanly emits anchor and disconnects!
    vi.advanceTimersByTime(2200);
    expect(received).toEqual(['danmaku']);
    expect(watcher.isActive()).toBe(false);
  });

  it('disconnects immediately without spawning any observer when CSR-hydrated #danmukuBox already exists and settleDelayMs is 0', () => {
    const body = new MockElement();
    const player = body.appendChild(new MockElement({ id: 'bilibili-player' }));
    player.appendChild(new MockElement({ tagName: 'video' }));
    const sidebar = body.appendChild(new MockElement({ classes: ['right-container-inner'] }));
    const dm = sidebar.appendChild(new MockElement({ id: 'danmukuBox' }));
    dm.appendChild(new MockElement({ classes: ['bui-collapse-header'] }));

    let observerCreated = 0;
    class TrackingObserver {
      constructor(_cb: MutationCallback) {
        observerCreated += 1;
      }
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }

    const received: string[] = [];
    const watcher = createBoundedBilibiliAnchorWatcher({
      doc: createMockDocument(body),
      settleDelayMs: 0,
      onAnchor: (a) => received.push(a?.kind ?? 'none'),
      MutationObserverCtor: TrackingObserver as unknown as typeof MutationObserver,
    });

    expect(received).toEqual(['danmaku']);
    expect(observerCreated).toBe(0);
    expect(watcher.isActive()).toBe(false);
  });

  it('watches ONLY sidebar direct children (subtree: false) and disconnects once #danmukuBox hydrates & settles', () => {
    vi.useFakeTimers();

    const body = new MockElement();
    const player = body.appendChild(new MockElement({ id: 'bilibili-player' }));
    player.appendChild(new MockElement({ tagName: 'video' }));
    const sidebar = body.appendChild(new MockElement({ classes: ['right-container-inner'] }));
    sidebar.appendChild(new MockElement({ classes: ['up-panel-container'] }));

    const observedCalls: Array<{ target: unknown; opts: MutationObserverInit }> = [];
    let disconnectCount = 0;
    let triggerMutation: (() => void) | null = null;

    class MockMutationObserver {
      private cb: MutationCallback;
      constructor(cb: MutationCallback) {
        this.cb = cb;
      }
      observe(target: Node, opts: MutationObserverInit) {
        observedCalls.push({ target, opts });
        triggerMutation = () => this.cb([], this as unknown as MutationObserver);
      }
      disconnect() {
        disconnectCount += 1;
      }
      takeRecords() {
        return [];
      }
    }

    const received: string[] = [];
    const watcher = createBoundedBilibiliAnchorWatcher({
      doc: createMockDocument(body),
      timeoutMs: 5000,
      settleDelayMs: 250,
      fallbackHydrationWaitMs: 1800,
      onAnchor: (a) => received.push(a?.kind ?? 'none'),
      MutationObserverCtor: MockMutationObserver as unknown as typeof MutationObserver,
    });

    // Waits passively before injecting while sidebar is not yet hydrated
    expect(received).toEqual([]);
    expect(watcher.isActive()).toBe(true);
    expect(observedCalls).toHaveLength(1);
    expect(observedCalls[0].target).toBe(sidebar);
    expect(observedCalls[0].opts).toEqual({ childList: true, subtree: false });

    // Vue hydrates #danmukuBox with real controls into sidebar -> settles then emits & disconnects!
    const dm = sidebar.appendChild(new MockElement({ id: 'danmukuBox' }));
    dm.appendChild(new MockElement({ classes: ['bui-collapse-header'] }));
    triggerMutation!();

    // Still waiting for brief settleDelayMs (250ms)
    expect(received).toEqual([]);
    vi.advanceTimersByTime(300);

    expect(received).toEqual(['danmaku']);
    expect(disconnectCount).toBe(1);
    expect(watcher.isActive()).toBe(false);
  });

  it('uses safe post-load fallback on Bangumi (.plp-r) without recommendations and auto-disconnects at timeoutMs', () => {
    vi.useFakeTimers();

    const body = new MockElement();
    body.appendChild(new MockElement({ classes: ['plp-r'] }));

    const received: string[] = [];
    const settledCalls: boolean[] = [];
    const watcher = createBoundedBilibiliAnchorWatcher({
      doc: createMockDocument(body),
      timeoutMs: 2500,
      retryDelaysMs: [200, 600, 1500],
      fallbackHydrationWaitMs: 1200,
      onAnchor: (a) => received.push(a?.kind ?? 'none'),
      onSettled: (found) => settledCalls.push(found),
    });

    // Does not inject immediately at t=0
    expect(received).toEqual([]);
    expect(watcher.isActive()).toBe(true);

    // After safe post-load fallbackHydrationWaitMs (1200ms), mounts cleanly onto .plp-r
    vi.advanceTimersByTime(1300);
    expect(received).toEqual(['sidebar-top']);

    vi.advanceTimersByTime(1300);
    expect(watcher.isActive()).toBe(false);
    expect(settledCalls).toEqual([true]);
  });
});
