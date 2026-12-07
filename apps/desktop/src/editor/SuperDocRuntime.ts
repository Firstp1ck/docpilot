import type { SuperDoc, defineSuperDocExtension as DefineSuperDocExtensionFn } from "superdoc";
import type {
  SuperDocContentErrorEvent,
  SuperDocEditorCreateEvent,
  SuperDocEditorUpdateEvent,
  SuperDocExceptionEvent,
  SuperDocReadyEvent,
} from "@superdoc/react";

type SuperDocCtor = typeof SuperDoc;
export type DefineSuperDocExtension = typeof DefineSuperDocExtensionFn;
type SuperDocConfig = ConstructorParameters<SuperDocCtor>[0];
export type SuperDocMountConfig = Omit<
  SuperDocConfig,
  | "selector"
  | "toolbar"
  | "document"
  | "onReady"
  | "onEditorCreate"
  | "onEditorDestroy"
  | "onEditorUpdate"
  | "onContentError"
  | "onException"
>;

export interface SuperDocCallbacks {
  onReady?: (event: SuperDocReadyEvent) => void;
  onEditorCreate?: (event: SuperDocEditorCreateEvent) => void;
  onEditorDestroy?: () => void;
  onEditorUpdate?: (event: SuperDocEditorUpdateEvent) => void;
  onContentError?: (event: SuperDocContentErrorEvent) => void;
  onException?: (event: SuperDocExceptionEvent) => void;
}

export interface AdoptedSuperDoc {
  instance: SuperDoc;
  ready: boolean;
  readyPromise: Promise<SuperDoc>;
  destroy: () => void;
}

let cachedCtor: SuperDocCtor | null = null;
let cachedDefineExtension: DefineSuperDocExtension | null = null;
let modulePromise: Promise<SuperDocCtor> | null = null;
let engineWarmed = false;
let warmupPromise: Promise<void> | null = null;
let warmupScheduled = false;
let activeRealMounts = 0;
let abortActiveWarmup: (() => void) | null = null;

interface StagedEntry {
  key: string;
  stageHost: HTMLDivElement;
  wrapper: HTMLDivElement;
  instance: SuperDoc | null;
  ready: boolean;
  failed: boolean;
  adopted: boolean;
  destroyed: boolean;
  callbacks: SuperDocCallbacks;
  readyPromise: Promise<SuperDoc>;
  destroy: () => void;
}

let staged: StagedEntry | null = null;

/** Load and cache the SuperDoc constructor, extension helper and stylesheet once. */
export function loadSuperDocModule(): Promise<SuperDocCtor> {
  if (cachedCtor) return Promise.resolve(cachedCtor);
  if (!modulePromise) {
    modulePromise = Promise.all([
      import("superdoc"),
      import("superdoc/style.css"),
    ]).then(([mod]) => {
      cachedCtor = mod.SuperDoc;
      cachedDefineExtension = mod.defineSuperDocExtension;
      return cachedCtor;
    });
  }
  return modulePromise;
}

export function getSuperDocSync(): SuperDocCtor | null {
  return cachedCtor;
}

export function getDefineSuperDocExtensionSync(): DefineSuperDocExtension | null {
  return cachedDefineExtension;
}

export function isSuperDocWarmed(): boolean {
  return engineWarmed;
}

export function noteRealMountStarted() {
  activeRealMounts++;
  abortSuperDocWarmup();
}

export function noteRealMountFinished() {
  activeRealMounts = Math.max(0, activeRealMounts - 1);
  engineWarmed = true;
}

export function abortSuperDocWarmup() {
  const abort = abortActiveWarmup;
  abortActiveWarmup = null;
  if (abort) abort();
}

function createOffscreenStageHost(): HTMLDivElement {
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.setAttribute("data-docpilot-stage", "true");
  host.inert = true;
  // Match live viewport width without expanding scroll bounds; use opacity:0 instead of
  // visibility:hidden so SuperDoc's layout and a11y mirror populate before adoption.
  host.style.cssText =
    "position:fixed;inset:0;opacity:0;pointer-events:none;z-index:-1;overflow:hidden;display:flex;flex-direction:column;";
  document.body.appendChild(host);
  return host;
}

function createEditorWrapper(hideToolbar: boolean): {
  wrapper: HTMLDivElement;
  toolbar: HTMLDivElement | null;
  editor: HTMLDivElement;
} {
  const wrapper = document.createElement("div");
  wrapper.className = "superdoc-wrapper";
  let toolbar: HTMLDivElement | null = null;
  if (!hideToolbar) {
    toolbar = document.createElement("div");
    toolbar.className = "superdoc-toolbar-container";
    wrapper.appendChild(toolbar);
  }
  const editor = document.createElement("div");
  editor.className = "superdoc-editor-container";
  wrapper.appendChild(editor);
  return { wrapper, toolbar, editor };
}

/**
 * Warm the SuperDoc runtime (19 MB docx-engine chunk, Vue/Pinia/Toolbar, ZIP worker and V8 JIT)
 * inside a hidden offscreen host, then tear the blank instance down immediately.
 * Cooperatively aborts if a real document starts mounting while warmup is in flight.
 */
export function warmSuperDocEngine(): Promise<void> {
  if (typeof document === "undefined" || engineWarmed) {
    return Promise.resolve();
  }
  if (warmupPromise) return warmupPromise;
  warmupPromise = (async () => {
    try {
      const SuperDocCtor = await loadSuperDocModule();
      if (engineWarmed || activeRealMounts > 0) return;

      const stageHost = createOffscreenStageHost();
      const { wrapper, toolbar, editor } = createEditorWrapper(false);
      stageHost.appendChild(wrapper);

      let instance: SuperDoc | null = null;
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        if (abortActiveWarmup === abort) abortActiveWarmup = null;
        try {
          instance?.destroy();
        } catch {
          // Ignore teardown errors on an aborted warmup instance.
        }
        instance = null;
        stageHost.remove();
      };

      let resolveDone!: () => void;
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      const finishDeferred = () => {
        // Defer destroy until SuperDoc finishes post-onReady synchronous setup (e.g. font relay).
        window.setTimeout(() => {
          cleanup();
          resolveDone();
        }, 0);
      };
      const abort = () => {
        cleanup();
        resolveDone();
      };
      abortActiveWarmup = abort;

      instance = new SuperDocCtor({
        selector: editor,
        ...(toolbar ? { toolbar } : {}),
        documentMode: "editing",
        user: { name: "DocPilot Warmup", email: "warmup@example.invalid" },
        ui: {
          toolbar: {
            responsiveTo: "container",
            overflow: "menu",
            excludeItems: ["ai"],
          },
          comments: { layout: "auto", responsive: { breakpoint: 1200 } },
        },
        zoom: {
          mode: "fit-width",
          fitWidth: { min: 40, max: 100, padding: 24 },
        },
        onReady: () => {
          if (!cleaned) {
            engineWarmed = true;
            finishDeferred();
          }
        },
        onException: () => {
          if (!cleaned) {
            finishDeferred();
          }
        },
      });

      await done;
    } catch {
      // Warmup is strictly best-effort; real mounts handle and report their own errors.
    } finally {
      warmupPromise = null;
    }
  })();
  return warmupPromise;
}

/** Schedule engine warmup after the initial UI has painted and stayed idle briefly. */
export function scheduleSuperDocWarmup() {
  if (typeof window === "undefined" || engineWarmed || warmupScheduled) return;
  warmupScheduled = true;
  const run = () => {
    if (activeRealMounts > 0 || engineWarmed) return;
    // Load the SuperDoc JS + CSS chunks first; only create an offscreen warmup instance
    // if the user is still idle on the landing screen without opening a real document.
    void loadSuperDocModule().then(() => {
      if (activeRealMounts > 0 || engineWarmed) return;
      window.setTimeout(() => {
        if (activeRealMounts > 0 || engineWarmed) return;
        if (typeof window.requestIdleCallback === "function") {
          window.requestIdleCallback(() => {
            if (activeRealMounts === 0 && !engineWarmed) void warmSuperDocEngine();
          }, { timeout: 600 });
        } else {
          void warmSuperDocEngine();
        }
      }, 250);
    });
  };
  // Keep cold-start paint and immediate document opens completely free of warmup contention.
  window.setTimeout(() => {
    if (activeRealMounts > 0 || engineWarmed) return;
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(run, { timeout: 400 });
    } else {
      run();
    }
  }, 400);
}

/** Destroy and discard any offscreen pre-rendered document (optionally only if matching `key`). */
export function discardStagedDocument(key?: string) {
  if (!staged) return;
  if (key !== undefined && staged.key !== key) return;
  const current = staged;
  staged = null;
  current.destroy();
}

export function hasStagedDocument(key: string): boolean {
  return staged !== null && staged.key === key && !staged.failed && !staged.destroyed;
}

/**
 * Speculatively pre-render a single DOCX document offscreen so opening or resuming it
 * can adopt the live DOM container and SuperDoc instance in a single animation frame.
 */
export function stageDocument(options: {
  key: string;
  file: File;
  config: SuperDocMountConfig;
  createExtensions?: (
    isAdopted: () => boolean,
    defineExtension: DefineSuperDocExtension,
  ) => SuperDocMountConfig["extensions"];
  hideToolbar?: boolean;
}) {
  if (typeof document === "undefined") return;
  if (staged && staged.key === options.key && !staged.failed && !staged.destroyed) {
    return;
  }
  discardStagedDocument();
  abortSuperDocWarmup();

  const stageHost = createOffscreenStageHost();
  const { wrapper, toolbar, editor } = createEditorWrapper(Boolean(options.hideToolbar));
  stageHost.appendChild(wrapper);

  let resolveReady!: (instance: SuperDoc) => void;
  let rejectReady!: (error: unknown) => void;
  const readyPromise = new Promise<SuperDoc>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // Prevent unhandled rejection if a staged document fails before being claimed.
  readyPromise.catch(() => {});

  const entry: StagedEntry = {
    key: options.key,
    stageHost,
    wrapper,
    instance: null,
    ready: false,
    failed: false,
    adopted: false,
    destroyed: false,
    callbacks: {},
    readyPromise,
    destroy: () => {
      if (entry.destroyed) return;
      entry.destroyed = true;
      try {
        entry.instance?.destroy();
      } catch {
        // Ignore teardown failures on discarded staged instances.
      }
      entry.instance = null;
      entry.wrapper.remove();
      entry.stageHost.remove();
    },
  };
  staged = entry;

  const start = (SuperDocCtor: SuperDocCtor) => {
    if (entry.destroyed) return;
    try {
      const extensions =
        options.createExtensions && cachedDefineExtension
          ? options.createExtensions(
              () => entry.adopted && !entry.destroyed,
              cachedDefineExtension,
            )
          : options.config.extensions;
      entry.instance = new SuperDocCtor({
        ...options.config,
        ...(extensions ? { extensions } : {}),
        selector: editor,
        ...(toolbar ? { toolbar } : {}),
        document: options.file,
        onReady: (event) => {
          if (entry.destroyed) return;
          engineWarmed = true;
          entry.ready = true;
          resolveReady(event.superdoc);
          if (entry.adopted) {
            if (toolbar) toolbar.style.display = "";
            entry.callbacks.onReady?.(event);
          }
        },
        onEditorCreate: (event) => {
          if (!entry.destroyed && entry.adopted) {
            entry.callbacks.onEditorCreate?.(event);
          }
        },
        onEditorDestroy: () => {
          if (!entry.destroyed && entry.adopted) {
            entry.callbacks.onEditorDestroy?.();
          }
        },
        onEditorUpdate: (event) => {
          if (!entry.destroyed && entry.adopted) {
            entry.callbacks.onEditorUpdate?.(event);
          }
        },
        onContentError: (event) => {
          if (entry.destroyed) return;
          entry.failed = true;
          rejectReady(event.error);
          if (entry.adopted) {
            entry.callbacks.onContentError?.(event);
          } else if (staged === entry) {
            window.setTimeout(() => discardStagedDocument(entry.key), 0);
          }
        },
        onException: (event) => {
          if (entry.destroyed) return;
          entry.failed = true;
          rejectReady(event);
          if (entry.adopted) {
            entry.callbacks.onException?.(event);
          } else if (staged === entry) {
            window.setTimeout(() => discardStagedDocument(entry.key), 0);
          }
        },
      });
    } catch (error) {
      entry.failed = true;
      rejectReady(error);
      if (entry.adopted) {
        entry.callbacks.onException?.({ error } as SuperDocExceptionEvent);
      } else if (staged === entry) {
        discardStagedDocument(entry.key);
      }
    }
  };

  const syncCtor = getSuperDocSync();
  if (syncCtor) {
    start(syncCtor);
  } else {
    void loadSuperDocModule().then(start, (error) => {
      entry.failed = true;
      rejectReady(error);
      if (staged === entry) discardStagedDocument(entry.key);
    });
  }
}

/**
 * Claim a matching pre-rendered document, reparenting its live DOM wrapper directly into
 * `targetContainer` without tearing down or re-parsing the DOCX.
 */
export function claimStagedDocument(
  key: string,
  targetContainer: HTMLElement,
  callbacks: SuperDocCallbacks,
): AdoptedSuperDoc | null {
  if (!staged || staged.key !== key || staged.failed || staged.destroyed) {
    return null;
  }
  const instance = staged.instance;
  if (!instance) return null;
  const entry = staged;
  staged = null;
  entry.adopted = true;
  entry.callbacks = callbacks;
  entry.wrapper.style.visibility = "";
  targetContainer.replaceChildren(entry.wrapper);
  entry.stageHost.remove();
  return {
    instance,
    ready: entry.ready,
    readyPromise: entry.readyPromise,
    destroy: entry.destroy,
  };
}

/** Mount a fresh SuperDoc instance directly using the cached constructor without React wrapper overhead. */
export function mountSuperDocDirect(options: {
  targetContainer: HTMLElement;
  file: File;
  config: SuperDocMountConfig;
  createExtensions?: (
    defineExtension: DefineSuperDocExtension,
  ) => SuperDocMountConfig["extensions"];
  hideToolbar?: boolean;
  callbacks: SuperDocCallbacks;
}): {
  getInstance: () => SuperDoc | null;
  destroy: () => void;
} {
  noteRealMountStarted();
  const { wrapper, toolbar, editor } = createEditorWrapper(Boolean(options.hideToolbar));
  if (toolbar) toolbar.style.display = "none";
  options.targetContainer.replaceChildren(wrapper);

  let instance: SuperDoc | null = null;
  let destroyed = false;

  const start = (SuperDocCtor: SuperDocCtor) => {
    if (destroyed) return;
    try {
      const extensions =
        options.createExtensions && cachedDefineExtension
          ? options.createExtensions(cachedDefineExtension)
          : options.config.extensions;
      instance = new SuperDocCtor({
        ...options.config,
        ...(extensions ? { extensions } : {}),
        selector: editor,
        ...(toolbar ? { toolbar } : {}),
        document: options.file,
        onReady: (event) => {
          if (destroyed) return;
          noteRealMountFinished();
          if (toolbar) toolbar.style.display = "";
          options.callbacks.onReady?.(event);
        },
        onEditorCreate: (event) => {
          if (!destroyed) options.callbacks.onEditorCreate?.(event);
        },
        onEditorDestroy: () => {
          if (!destroyed) options.callbacks.onEditorDestroy?.();
        },
        onEditorUpdate: (event) => {
          if (!destroyed) options.callbacks.onEditorUpdate?.(event);
        },
        onContentError: (event) => {
          if (destroyed) return;
          noteRealMountFinished();
          options.callbacks.onContentError?.(event);
        },
        onException: (event) => {
          if (destroyed) return;
          noteRealMountFinished();
          options.callbacks.onException?.(event);
        },
      });
    } catch (error) {
      if (!destroyed) {
        noteRealMountFinished();
        options.callbacks.onException?.({ error } as SuperDocExceptionEvent);
      }
    }
  };

  const syncCtor = getSuperDocSync();
  if (syncCtor) {
    start(syncCtor);
  } else {
    void loadSuperDocModule().then(start, (error) => {
      if (!destroyed) {
        noteRealMountFinished();
        options.callbacks.onException?.({ error } as SuperDocExceptionEvent);
      }
    });
  }

  return {
    getInstance: () => instance,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      noteRealMountFinished();
      try {
        instance?.destroy();
      } catch {
        // Ignore teardown failures when unmounting mid-initialization.
      }
      instance = null;
      wrapper.remove();
    },
  };
}
