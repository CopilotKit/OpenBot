import { Toast as ToastPrimitive } from "@base-ui/react/toast";
import { useMutation } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";
import {
  Toast,
  ToastAction,
  ToastClose,
  ToastContent,
  ToastPortal,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from "@/components/ui/toast";
import { setChannelArchivedMutationOptions } from "@/lib/channels/mutations";
import { keyOf } from "@/lib/hotkeys/hotkeys";
import { queryClient } from "@/query-client";
import { useShell } from "../shell-state";
import { ListIcon } from "./icons";

/**
 * THE LIST'S UNDO: "Subthread archived · Undo". One at a time, the newest replacing the last. It
 * stays 6.5 seconds, not counting while the pointer is on it or focus is in it, and the 6.5 seconds
 * start over when they leave. Cmd/Ctrl+Z takes the newest offer. A screen reader hears the change
 * and that Undo is there, once (the toast's own region is quiet, so it isn't said twice).
 */

export const UNDO_MS = 6500;

export type Offer = (text: string, undo: () => void) => void;

/** Whether a key press is typing into something, which keeps its own Undo. */
function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest("input, textarea, select, [contenteditable]") !== null)
  );
}

/**
 * `container` keeps the toast inside a dialog the list is drawn in (a phone's full-screen panel):
 * outside it, the dialog would leave the toast unreachable.
 */
export function useUndoToast(container?: RefObject<HTMLElement | null>): {
  offer: Offer;
  toaster: ReactNode;
} {
  const shell = useShell();
  const manager = useMemo(() => ToastPrimitive.createToastManager(), []);
  const current = useRef<{ id: string; undo: () => void } | null>(null);
  const timer = useRef(0);

  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    if (current.current) manager.close(current.current.id);
    current.current = null;
  }, [manager]);

  const countdown = useCallback(
    (toast?: HTMLElement | null) => {
      window.clearTimeout(timer.current);
      if (toast?.matches(":hover, :focus-within")) return;
      timer.current = window.setTimeout(close, UNDO_MS);
    },
    [close],
  );

  const take = useCallback(() => {
    const offer = current.current;
    close();
    offer?.undo();
  }, [close]);

  const offer = useCallback<Offer>(
    (text, undo) => {
      close();
      const id = manager.add({ title: text, timeout: 0 });
      current.current = { id, undo };
      shell.announce(`${text}. Undo available.`);
      countdown();
    },
    [close, countdown, manager, shell],
  );

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        !current.current ||
        keyOf(event) !== "z" ||
        !(event.metaKey || event.ctrlKey) ||
        event.shiftKey ||
        event.altKey ||
        typing(event.target)
      )
        return;
      event.preventDefault();
      take();
    };
    window.addEventListener("keydown", keydown);
    return () => {
      window.removeEventListener("keydown", keydown);
      window.clearTimeout(timer.current);
    };
  }, [take]);

  const toaster = (
    <ToastProvider toastManager={manager}>
      <ToastPortal container={container}>
        <ToastViewport
          aria-label="Undo recent changes"
          aria-live="off"
          className="undo-viewport"
        >
          <UndoList
            countdown={countdown}
            dismiss={close}
            pause={() => window.clearTimeout(timer.current)}
            take={take}
          />
        </ToastViewport>
      </ToastPortal>
    </ToastProvider>
  );
  return { offer, toaster };
}

/**
 * ONE UNDO FOR THE WHOLE FRAME: the list and the conversation's own menus offer theirs through the
 * same toast, so archiving from a subthread's options and from its row read the same, and a newer
 * offer replaces an older one wherever each was made (prototype `#chatUndo`, one element).
 */
const UndoContext = createContext<Offer | null>(null);

export function UndoProvider({ children }: { children: ReactNode }) {
  const { offer, toaster } = useUndoToast();
  return (
    <UndoContext.Provider value={offer}>
      {children}
      {toaster}
    </UndoContext.Provider>
  );
}

/** The frame's one Undo, or null outside the new design's frame. */
export function useSharedUndo(): Offer | null {
  return useContext(UndoContext);
}

/** What archiving needs to know of a subthread: which one, and its name for a screen reader. */
export type Archivable = { id: string; title: string };

/**
 * Archive or unarchive a subthread, with "Subthread archived · Undo" when `offered`. Undo puts it
 * back only while it is still what this change set, and a refusal is said where every refusal is.
 * The one path both the list's rows and a subthread's own options take.
 */
export function useArchive({
  offer,
  announce,
  failed,
}: {
  offer: Offer;
  announce: (message: string) => void;
  failed: (error: Error) => void;
}) {
  const setArchived = useMutation(
    setChannelArchivedMutationOptions(queryClient),
  );
  // What Undo puts back, only while it is still what the change set.
  const archivedNow = useRef(new Map<string, boolean>());
  const archive = (
    target: Archivable,
    archived: boolean,
    offered: boolean,
  ): void => {
    archivedNow.current.set(target.id, archived);
    setArchived.mutate(
      { channelId: target.id, archived },
      {
        onError: (error) => {
          archivedNow.current.set(target.id, !archived);
          failed(error);
        },
      },
    );
    if (offered)
      offer(archived ? "Subthread archived" : "Subthread unarchived", () => {
        if (archivedNow.current.get(target.id) === archived)
          archive(target, !archived, false);
      });
    else announce(`${target.title}${archived ? " archived." : " unarchived."}`);
  };
  return archive;
}

function UndoList({
  countdown,
  pause,
  take,
  dismiss,
}: {
  countdown: (toast: HTMLElement | null) => void;
  pause: () => void;
  take: () => void;
  dismiss: () => void;
}) {
  const { toasts } = ToastPrimitive.useToastManager();
  return toasts.map((item) => (
    <Toast
      className="undo-toast"
      key={item.id}
      onBlur={(event) => {
        const toast = event.currentTarget;
        requestAnimationFrame(() => countdown(toast));
      }}
      onFocus={pause}
      onPointerEnter={pause}
      onPointerLeave={(event) => {
        const toast = event.currentTarget;
        requestAnimationFrame(() => countdown(toast));
      }}
      toast={item}
    >
      <ToastContent className="undo-content">
        <ToastTitle className="undo-text" />
        <ToastAction
          className="undo-action"
          onClick={take}
          render={<button type="button" />}
        >
          Undo
        </ToastAction>
        <ToastClose
          aria-label="Dismiss message"
          className="undo-close"
          onClick={dismiss}
          render={<button type="button" />}
        >
          <ListIcon.close aria-hidden="true" />
        </ToastClose>
      </ToastContent>
    </Toast>
  ));
}
