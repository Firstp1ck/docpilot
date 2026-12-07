import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import type { SuperDoc } from "superdoc";
import type {
  SuperDocContentErrorEvent,
  SuperDocEditorCreateEvent,
  SuperDocEditorUpdateEvent,
  SuperDocExceptionEvent,
  SuperDocReadyEvent,
  SuperDocRef,
} from "@superdoc/react";
import {
  claimStagedDocument,
  discardStagedDocument,
  mountSuperDocDirect,
  type DefineSuperDocExtension,
  type SuperDocCallbacks,
  type SuperDocMountConfig,
} from "./SuperDocRuntime";

export interface FastSuperDocEditorProps extends SuperDocMountConfig {
  document: File;
  /** Optional cache key (`sessionId:checkpointHash`) enabling instant adoption of a pre-rendered draft. */
  stageKey?: string;
  createExtensions?: (
    defineExtension: DefineSuperDocExtension,
  ) => SuperDocMountConfig["extensions"];
  hideToolbar?: boolean;
  onReady?: (event: SuperDocReadyEvent) => void;
  onEditorCreate?: (event: SuperDocEditorCreateEvent) => void;
  onEditorDestroy?: () => void;
  onEditorUpdate?: (event: SuperDocEditorUpdateEvent) => void;
  onContentError?: (event: SuperDocContentErrorEvent) => void;
  onException?: (event: SuperDocExceptionEvent) => void;
}

export const FastSuperDocEditor = forwardRef<
  SuperDocRef,
  FastSuperDocEditorProps
>(function FastSuperDocEditor(
  {
    document: file,
    stageKey,
    createExtensions,
    hideToolbar = false,
    onReady,
    onEditorCreate,
    onEditorDestroy,
    onEditorUpdate,
    onContentError,
    onException,
    ...config
  },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<SuperDoc | null>(null);
  const readyRef = useRef(false);
  const modeRef = useRef(config.documentMode);
  const pendingModeRef = useRef<SuperDocMountConfig["documentMode"]>(undefined);
  const getInstanceRef = useRef<() => SuperDoc | null>(() => instanceRef.current);
  const callbacksRef = useRef<SuperDocCallbacks>({
    onReady,
    onEditorCreate,
    onEditorDestroy,
    onEditorUpdate,
    onContentError,
    onException,
  });
  callbacksRef.current = {
    onReady,
    onEditorCreate,
    onEditorDestroy,
    onEditorUpdate,
    onContentError,
    onException,
  };

  useImperativeHandle(
    ref,
    () => ({
      getInstance: () => instanceRef.current ?? getInstanceRef.current(),
    }),
    [],
  );

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let active = true;
    readyRef.current = false;
    pendingModeRef.current = undefined;
    modeRef.current = config.documentMode;

    const applyPendingMode = (instance: SuperDoc) => {
      if (pendingModeRef.current && pendingModeRef.current !== config.documentMode) {
        instance.setDocumentMode(pendingModeRef.current);
      }
      pendingModeRef.current = undefined;
    };

    const delegate: SuperDocCallbacks = {
      onReady: (event) => {
        if (!active) return;
        instanceRef.current = event.superdoc;
        readyRef.current = true;
        applyPendingMode(event.superdoc);
        callbacksRef.current.onReady?.(event);
      },
      onEditorCreate: (event) => {
        if (active) callbacksRef.current.onEditorCreate?.(event);
      },
      onEditorDestroy: () => {
        if (active) callbacksRef.current.onEditorDestroy?.();
      },
      onEditorUpdate: (event) => {
        if (active) callbacksRef.current.onEditorUpdate?.(event);
      },
      onContentError: (event) => {
        if (active) callbacksRef.current.onContentError?.(event);
      },
      onException: (event) => {
        if (active) callbacksRef.current.onException?.(event);
      },
    };

    if (stageKey) {
      const adopted = claimStagedDocument(stageKey, host, delegate);
      if (adopted) {
        instanceRef.current = adopted.instance;
        getInstanceRef.current = () => adopted.instance;
        if (adopted.ready) {
          readyRef.current = true;
          applyPendingMode(adopted.instance);
          callbacksRef.current.onReady?.({
            superdoc: adopted.instance,
          } as SuperDocReadyEvent);
        }
        return () => {
          active = false;
          readyRef.current = false;
          instanceRef.current = null;
          getInstanceRef.current = () => null;
          adopted.destroy();
        };
      }
      // Different document opened: discard any unused staged draft so memory stays bounded.
      discardStagedDocument();
    }

    const mounted = mountSuperDocDirect({
      targetContainer: host,
      file,
      config,
      createExtensions,
      hideToolbar,
      callbacks: delegate,
    });
    instanceRef.current = mounted.getInstance();
    getInstanceRef.current = mounted.getInstance;

    return () => {
      active = false;
      readyRef.current = false;
      instanceRef.current = null;
      getInstanceRef.current = () => null;
      mounted.destroy();
    };
    // Mount lifecycle tracks the document file identity; callbacks stay live via callbacksRef.
  }, [file]);

  useEffect(() => {
    if (modeRef.current === config.documentMode) return;
    modeRef.current = config.documentMode;
    if (!config.documentMode) return;
    if (readyRef.current && instanceRef.current) {
      instanceRef.current.setDocumentMode(config.documentMode);
    } else {
      pendingModeRef.current = config.documentMode;
    }
  }, [config.documentMode]);

  return <div ref={hostRef} className="superdoc-host" />;
});
