import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { IconKeyboard } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { readControl } from "@/lib/computers/control";
import {
  connectScreen,
  FRAME_PREFIX,
  FRAME_RECEIVED,
  type ScreenSocket,
} from "@/lib/computers/screen-connection";
import { askAgainWhileNotNow } from "@/lib/failure-wait";
import { keyOf, pressedKey } from "@/lib/hotkeys/hotkeys";
import { apiSocketPath, socketUrl } from "@/lib/socket-url";
import { currentPageVisible } from "./preview-visibility";
import {
  fieldAt,
  KEYBOARD_FILL,
  KEYBOARD_KEYS,
  KEYBOARD_MOST,
  keyboardFor,
  type PageBox,
  type PageFields,
  readFields,
  touchDevice,
  typedSince,
} from "./screen-keyboard";
import { pageCoordinates } from "./take-the-wheel";

/**
 * Low-latency screencast used while a human is driving the Bot's browser.
 *
 * The inline card keeps using cheap polling for passive watching. This view uses Chrome's
 * screencast socket so input and visual feedback stay synchronized during takeover.
 *
 * Follows Chrome DevTools' own `InputModel.ts` (BSD-3) for the event translation and
 * `steel-dev/steel-browser`'s casting handler (Apache-2.0) for the frame loop, because no maintained
 * library publishes this and every real implementation is one app-internal file.
 */

/**
 * CDP's modifier bitmask. Alt 1, Control 2, Meta 4, Shift 8.
 *
 * Needed or a capital letter typed with Shift arrives lower-case, and Ctrl+A selects nothing.
 * Command is sent as Control: the Bot's computer is Linux, where Meta+A selects nothing, and a Mac
 * user's hands reach for Command+A, Command+C and Command+Z.
 */
function modifierBits(event: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): number {
  return (
    (event.altKey ? 1 : 0) |
    (event.ctrlKey || event.metaKey ? 2 : 0) |
    (event.shiftKey ? 8 : 0)
  );
}

/** The Command key itself, pressed or released, as the Control key the Linux browser expects. */
function remoteKey(event: KeyboardEvent) {
  return event.key === "Meta"
    ? {
        key: "Control",
        code: event.code === "MetaRight" ? "ControlRight" : "ControlLeft",
        windowsVirtualKeyCode: 17,
      }
    : {
        key: event.key,
        code: event.code,
        windowsVirtualKeyCode: event.keyCode,
      };
}

/**
 * Let the local browser create a paste event, whose clipboard text is forwarded separately.
 *
 * The V is read the way a shortcut is (`keyOf`), so a layout that writes another script still has
 * one: Ctrl and the V key report "м" on Russian and "ω" on Greek.
 */
function isPasteShortcut(event: KeyboardEvent): boolean {
  return (event.ctrlKey || event.metaKey) && keyOf(event) === "v";
}

/**
 * A frame's JPEG bytes from its base64.
 *
 * The browser's own decoder where it has one. Otherwise a plain loop: `Uint8Array.from(string, fn)`
 * called a function for every byte, a hundred thousand calls a frame on the thread handling the
 * person's clicks.
 */
function jpegBytes(base64: string): Uint8Array<ArrayBuffer> {
  const native = (
    Uint8Array as unknown as {
      fromBase64?: (data: string) => Uint8Array<ArrayBuffer>;
    }
  ).fromBase64;
  if (native) return native(base64);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** How long a refused input is said on the screen. */
const INPUT_PROBLEM_MS = 4_000;

/** How long a reconnect asks again, refused "not now", whether the person still holds the wheel. */
const OWNERSHIP_WITHIN_MS = 15_000;

/**
 * How long the paste field holds the keyboard for a paste that never comes, before it goes back to the screen. A paste
 * comes in a moment; one that doesn't (a clipboard holding only a picture, a shortcut the browser kept) must not leave
 * the next keys typed into a field nobody sees.
 */
const PASTE_WAIT_MS = 1_000;

/**
 * How long after a tap raised the phone's keyboard a report that no field has the focus is taken as one read before the
 * tap reached the page, and not as the focus leaving: the report and the tap cross on the way.
 */
const KEYBOARD_SETTLE_MS = 1_500;

/** What a touch-screen viewer sends once the computer's hello says it can tell where the page's fields are. */
const FIELDS_WANTED = '{"type":"fields"}';

/** How far one line of a wheel reported in lines scrolls. */
const LINE_PIXELS = 40;

/** How long the screen's size has to hold still before the computer is told it, so a window being dragged wider sends one size, not every one on the way. */
const VIEW_SIZE_SETTLE_MS = 150;

/** Keys that change other keys rather than typing. */
const MODIFIER_KEYS = new Set(["Alt", "Control", "Meta", "Shift", "AltGraph"]);

/** Whether a key's name is the one character it types: "a", "é", "😀"; not "Enter" or "ArrowLeft". */
function isCharacter(key: string): boolean {
  return [...key].length === 1;
}

/**
 * The widest picture a live screen is sent, in device pixels: a Bot's browser page is 1280 by 800 of its own pixels,
 * and its computer paints it at twice that, so a frame is at most 2560 wide however large the screen is drawn. A screen
 * drawn wider than this over the display's pixel ratio stretches every frame, which blurs it; the windows that hold a
 * live screen are never that wide (`sharpPageWidth`, `useFittedWidth`'s `sharpest`).
 */
export const SHARPEST_FRAME_WIDTH = 2560;

/**
 * The shapes the pointer takes over the screen while driving, as the Bot's page sets them: a hand over a link, a text
 * cursor over text (the computer's `cursor` message, sent as the shape changes under the person's mouse).
 *
 * The canvas showed the default arrow everywhere, so nothing under the mouse said what it was until a frame came back a
 * round trip later with the page's hover on it, which on a slow link read as a mouse that lagged behind the hand. Only
 * these keywords are taken: whatever else the computer sends is the default arrow, and nothing it sends can name a
 * picture to load.
 */
const CURSORS = new Set([
  "default",
  "pointer",
  "text",
  "vertical-text",
  "wait",
  "progress",
  "help",
  "context-menu",
  "cell",
  "crosshair",
  "alias",
  "copy",
  "move",
  "no-drop",
  "not-allowed",
  "grab",
  "grabbing",
  "all-scroll",
  "col-resize",
  "row-resize",
  "n-resize",
  "e-resize",
  "s-resize",
  "w-resize",
  "ne-resize",
  "nw-resize",
  "se-resize",
  "sw-resize",
  "ew-resize",
  "ns-resize",
  "nesw-resize",
  "nwse-resize",
  "zoom-in",
  "zoom-out",
]);

/** What a page can ask of its live screen: to take the keyboard, as a click on the screen does. */
export type LiveScreenHandle = { focus: () => void };

type Props = {
  /**
   * Computer identity is part of the stream URL so input and frames stay scoped to the active Bot.
   */
  computerId: string;
  /** Whether the user currently holds the wheel. Input is only sent when true. */
  driving: boolean;
  /** Called with a human-readable reason when the stream cannot be established. */
  onProblem?: (problem: string | null) => void;
  /** Called while a dropped stream is being retried on its own, and again when it is back or gone. */
  onReconnecting?: (reconnecting: boolean) => void;
  retryKey?: number;
  /** What a screen reader calls the screen while driving. A Bot's screen unless this says whose it is. */
  label?: string;
  /**
   * Take the keyboard as soon as there is input to take, without a click: for a view opened to drive the screen, where
   * the screen is what the person came to type into (the full-size view of a Bot's screen).
   */
  autoFocus?: boolean;
  /**
   * Where the stream is, under the organization's API address, when it is not a Bot's computer's: the
   * Windows computer's screen (`/windows-computer/screen`).
   */
  socketPath?: string;
  /**
   * Whether the person holds control right now, asked again before input is taken after a reconnect.
   * A Bot's computer's control unless given: the Windows computer's page asks its own.
   */
  ownership?: () => Promise<boolean>;
  /**
   * How the picture is sized: across its container's width (the default), or as large as its container allows both
   * ways at the screen's own shape (`contain`), for a container with a height of its own, such as a full-size view.
   * Input is mapped through the picture's box, so either is driven the same way.
   */
  fit?: "width" | "contain";
  /**
   * Told the page's shape, width over height, as its frames say it and whenever it changes: a window around the screen
   * sized for its page (the full-size view's) is sized for this one, not the browser's usual 1280 by 800.
   */
  onPageRatio?: (ratio: number) => void;
  ref?: Ref<LiveScreenHandle>;
};

type FrameMessage = {
  data: string;
  width: number;
  height: number;
  /** `png` on a still page sent lossless (`LOSSLESS`); a frame without it is a JPEG. */
  format?: "png";
};

/**
 * What the screen says once the computer's hello has said it listens for it: it draws PNG frames too, so a still page
 * may come lossless. Every letter of a still page then reaches the screen as the Bot's browser painted it; a JPEG, even
 * at the computer's still quality, keeps colour at half resolution and blurs coloured text (asked for 4 Dec 2026: "when
 * the image is not moving, make it truly lossless").
 */
const LOSSLESS = '{"type":"lossless"}';

export function LiveScreen({
  computerId,
  driving,
  socketPath,
  ownership,
  onProblem,
  onReconnecting,
  retryKey = 0,
  label = "The Bot's screen. You have control. Click and type here.",
  autoFocus = false,
  fit = "width",
  onPageRatio,
  ref,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  /** The text field a paste lands in, for the browsers that make no paste on the screen itself (`onKeyDown`). */
  const pasteRef = useRef<HTMLTextAreaElement | null>(null);
  /**
   * The text field that holds a phone's keyboard while the person types into the Bot's page (`screen-keyboard.ts`):
   * laid over the field they tapped, so the phone shows that part of the screen above its keyboard.
   */
  const keyboardRef = useRef<HTMLInputElement | null>(null);
  /** Where the page's text fields are, as the computer last said; null for a computer that doesn't say. */
  const fieldsRef = useRef<PageFields | null>(null);
  /** Told each report of the page's fields while the keyboard is being driven (the keyboard's effect sets it). */
  const fieldsChanged = useRef<((fields: PageFields) => void) | null>(null);
  /** The press on the screen came from a finger or a pen, not a mouse: see `onClick`. */
  const touchPress = useRef(false);
  /** Where on the Bot's page the last tap landed, where the Keyboard button lays the keyboard field when nothing has the focus. */
  const lastTap = useRef<{ x: number; y: number } | null>(null);
  /** A touch screen, which gets the Keyboard button while driving (`toggleKeyboard`). */
  const [touch] = useState(touchDevice);
  /** The phone's keyboard is up for the Bot's page: the Keyboard button shows it pressed. */
  const [keyboardUp, setKeyboardUp] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  /** Keys sent down to the remote browser, by code, whose release goes there too, wherever the focus is by then. */
  const keysDown = useRef(new Map<string, ReturnType<typeof remoteKey>>());
  /**
   * Every key still down in the remote browser, released there: when the keyboard stops being forwarded (control handed
   * back, the screen closed, its stream ended) with a key held, its release would never be sent, and a Shift or a Control
   * left down there changes every key and click after it. Straight to the socket, as the person's own release would
   * have gone; with modifiers none, since every one is being let go.
   */
  const releaseKeys = useCallback(() => {
    const socket = socketRef.current;
    for (const key of keysDown.current.values())
      if (socket?.readyState === WebSocket.OPEN)
        socket.send(
          JSON.stringify({ type: "key", event: "up", ...key, modifiers: 0 }),
        );
    keysDown.current.clear();
  }, []);

  /** The size of the frames Chrome is sending, which is what input coordinates are relative to. */
  const frameSize = useRef<{ width: number; height: number } | null>(null);
  /**
   * The screen's size in the display's own pixels, exactly as the browser laid it out (its device-pixel content box),
   * once the computer takes a size from the screen (`view-size`). The canvas holds exactly that many pixels and each
   * frame is drawn into it unscaled, so the screen shows the computer's pixels one for one.
   *
   * The canvas used to hold the frame's pixels and leave the browser to fit them to the box, and the box was rarely the
   * frame's size to the pixel: at 2.2 the browser laid out 1952 by 1219 for a frame of 1952 by 1220 (measured 4 Dec
   * 2026), and a frame scaled by even one pixel is resampled whole, which blurs every letter of it.
   */
  const deviceBox = useRef<{ width: number; height: number } | null>(null);
  /** The computer said it takes the screen's size (`hello.viewSize`): frames come at `deviceBox`, and are drawn 1:1. */
  const sizedByScreen = useRef(false);
  /** The page's shape, width over height: the canvas is laid out at it, whatever size its pixels are. */
  const [pageRatio, setPageRatio] = useState(1280 / 800);
  useEffect(() => {
    onPageRatio?.(pageRatio);
  }, [onPageRatio, pageRatio]);
  /** Latest validated encoded frame. Hidden tabs keep only this, never decoded bitmaps. */
  const latestFrame = useRef<FrameMessage | null>(null);
  /** Monotonic guard so a slow older decode cannot replace a newer frame. */
  const latestFrameId = useRef(0);
  const [connected, setConnected] = useState(false);
  /** The pointer's shape where the mouse is on the Bot's page, while driving. See `CURSORS`. */
  const [cursor, setCursor] = useState<string | null>(null);
  /**
   * The last input that was refused or did not land, said for a few seconds in a corner of the screen.
   *
   * It used to come back as the same error that ends the stream, so one key typed a moment before the
   * wheel was handed over put the Retry panel over the whole screen and reconnected it.
   */
  const [inputProblem, setInputProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!inputProblem) return;
    const timer = setTimeout(() => setInputProblem(null), INPUT_PROBLEM_MS);
    return () => clearTimeout(timer);
  }, [inputProblem]);
  const inputReady = useRef(false);
  const previouslyDriving = useRef(driving);

  // biome-ignore lint/correctness/useExhaustiveDependencies: explicit Retry restarts this connection.
  useEffect(() => {
    let closed = false;
    setConnected(false);
    inputReady.current = false;
    frameSize.current = null;
    latestFrame.current = null;
    latestFrameId.current++;

    const drawFrame = async (frame: FrameMessage, frameId: number) => {
      /**
       * Decoded off the main thread and drawn as a bitmap.
       *
       * `createImageBitmap` rather than assigning a data URI to an `<img>`: the image path decodes
       * synchronously on the main thread for every frame, which at screencast rates is the difference
       * between a smooth page and one that stutters while you are trying to click something on it.
       */
      try {
        const bitmap = await createImageBitmap(
          new Blob([jpegBytes(frame.data)], {
            type: frame.format === "png" ? "image/png" : "image/jpeg",
          }),
        );
        if (
          closed ||
          frameId !== latestFrameId.current ||
          !currentPageVisible()
        ) {
          bitmap.close();
          return;
        }
        const canvas = canvasRef.current;
        if (!canvas) {
          bitmap.close();
          return;
        }
        // The canvas holds the screen's own device pixels where the computer sends frames that size (`deviceBox`), and
        // the frame's otherwise, as it always did.
        const box =
          fit === "width" && sizedByScreen.current ? deviceBox.current : null;
        const width = box?.width ?? bitmap.width;
        const height = box?.height ?? bitmap.height;
        // Assigning a size reallocates the canvas and clears it, even the same size, so only on a change.
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        const context = canvas.getContext("2d");
        if (context) {
          const near =
            Math.abs(bitmap.width - width) <= 2 &&
            Math.abs(bitmap.height - height) <= 2;
          if (near) {
            // One frame pixel to one display pixel. A frame a pixel short of the box first fills it scaled, so its
            // edge has no gap, then lies over it unscaled.
            if (bitmap.width < width || bitmap.height < height)
              context.drawImage(bitmap, 0, 0, width, height);
            context.drawImage(bitmap, 0, 0);
          } else {
            // A frame of another size (the page's own pixels while it moves): scaled to the box, as well as it can be.
            context.imageSmoothingEnabled = true;
            context.imageSmoothingQuality = "high";
            context.drawImage(bitmap, 0, 0, width, height);
          }
        }
        bitmap.close();
      } catch {
        // Ignore a single corrupt frame; the next frame replaces it.
      }
    };

    /*
     * One frame decoding at a time, and only the newest waiting behind it.
     *
     * Every frame used to start its own decode the moment it arrived, and a decode that finished after
     * a newer one was thrown away, so while the page moved the browser decoded frames nobody would see.
     */
    let decoding = false;
    let waiting: { frame: FrameMessage; frameId: number } | null = null;
    const show = async (frame: FrameMessage, frameId: number) => {
      waiting = { frame, frameId };
      if (decoding) return;
      decoding = true;
      try {
        while (waiting && !closed) {
          const next: { frame: FrameMessage; frameId: number } = waiting;
          waiting = null;
          await drawFrame(next.frame, next.frameId);
        }
      } finally {
        decoding = false;
      }
    };

    /** The newest frame that arrived while the tab was hidden, not even parsed. See `onMessage`. */
    let hiddenFrame: string | null = null;
    /**
     * Whether the computer has said it wants to hear as each frame arrives. It then keeps no more than
     * a couple on their way, so on a slow link the screen shows the page as it is, not seconds ago.
     * Only once it has said so: a computer from before this would refuse a message it does not know.
     */
    let confirmFrames = false;
    const confirmFrame = () => {
      const socket = socketRef.current;
      if (confirmFrames && socket?.readyState === WebSocket.OPEN)
        socket.send(FRAME_RECEIVED);
    };

    /*
     * How large this screen is drawn, in the device's own pixels, told to the computer so it sends
     * frames that size.
     *
     * The frames used to be the page's own 1280x800 whatever the screen, and a Retina display drew each
     * of its pixels as four or more, so the Bot's page looked soft beside everything else in the
     * window. The frame's `width` and `height` stay the page's own size, which clicks are measured in;
     * only the picture has more pixels. Sent while only watching too, since a watched screen is the
     * same size as a driven one, and only once the computer has said it understands it: one from
     * before this would answer a message it does not know with an input error on the screen.
     */
    let viewSize = false;
    let sentViewSize: string | null = null;
    let viewSizeTimer: ReturnType<typeof setTimeout> | null = null;
    /**
     * How many device pixels wide the screen is drawn, exactly, as the browser laid it out (its device-pixel content
     * box), where the browser says. Its width on the page times the pixel ratio, rounded, was a pixel off it at some
     * sizes (1074.18 CSS pixels at 2.2 is 2363.2, and the browser drew it 2364 wide, measured 4 Dec 2026), and a frame
     * a pixel narrower than the screen is stretched by the browser, which blurs every letter of it.
     */
    const tellViewSize = () => {
      if (viewSizeTimer !== null) clearTimeout(viewSizeTimer);
      viewSizeTimer = null;
      const socket = socketRef.current;
      const canvas = canvasRef.current;
      if (!viewSize || !canvas || socket?.readyState !== WebSocket.OPEN) return;
      const width =
        deviceBox.current?.width ??
        Math.round(
          canvas.getBoundingClientRect().width * window.devicePixelRatio,
        );
      if (width <= 0) return;
      // Not the canvas's own height, which is the placeholder's shape until a frame arrives.
      const page = frameSize.current ?? { width: 1280, height: 800 };
      const height = Math.round((width * page.height) / page.width);
      const size = `${width}x${height}`;
      if (size === sentViewSize) return;
      sentViewSize = size;
      socket.send(JSON.stringify({ type: "view-size", width, height }));
    };
    const tellViewSizeSoon = () => {
      if (!viewSize) return;
      if (viewSizeTimer !== null) clearTimeout(viewSizeTimer);
      viewSizeTimer = setTimeout(tellViewSize, VIEW_SIZE_SETTLE_MS);
    };
    const resized =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver((entries) => {
            const canvas = canvasRef.current;
            const box = entries[0]?.devicePixelContentBoxSize?.[0];
            if (canvas) {
              const rect = canvas.getBoundingClientRect();
              const ratio = window.devicePixelRatio;
              // Only a box in device pixels: a browser emulating a pixel ratio (Playwright's Chromium) says it in CSS
              // pixels, which this takes for what it is. Where the browser says none (WebKit), the box is reckoned.
              const exact =
                box &&
                Math.abs(box.inlineSize - rect.width * ratio) <= 2 &&
                Math.abs(box.blockSize - rect.height * ratio) <= 2;
              const next = exact
                ? { width: box.inlineSize, height: box.blockSize }
                : {
                    width: Math.round(rect.width * ratio),
                    height: Math.round(rect.height * ratio),
                  };
              const was = deviceBox.current;
              deviceBox.current = next.width > 0 ? next : null;
              // The newest frame again at the new size, so a still page is not left scaled until it changes.
              if (
                was &&
                (was.width !== next.width || was.height !== next.height) &&
                latestFrame.current
              )
                void show(latestFrame.current, latestFrameId.current);
            }
            tellViewSizeSoon();
          });
    if (canvasRef.current) {
      try {
        resized?.observe(canvasRef.current, {
          box: "device-pixel-content-box",
        });
      } catch {
        // A browser that can't say a box in device pixels (WebKit): its width on the page times the pixel ratio.
        resized?.observe(canvasRef.current);
      }
    }
    /*
     * A window moved to a display of another density, or zoomed, changes the device pixels without
     * changing the screen's size on the page. A media query for the current ratio is the way a page
     * hears of that; it matches one ratio, so it is asked again for the new one after each change.
     */
    let pixelRatio: MediaQueryList | null = null;
    const onPixelRatio = () => {
      watchPixelRatio();
      tellViewSizeSoon();
    };
    const watchPixelRatio = () => {
      pixelRatio?.removeEventListener("change", onPixelRatio);
      pixelRatio =
        window.matchMedia?.(`(resolution: ${window.devicePixelRatio}dppx)`) ??
        null;
      pixelRatio?.addEventListener("change", onPixelRatio);
    };
    watchPixelRatio();

    const drawLatestFrame = () => {
      if (!currentPageVisible()) return;
      if (hiddenFrame !== null) {
        const raw = hiddenFrame;
        hiddenFrame = null;
        // Already confirmed when it arrived.
        onMessage({ data: raw }, { replay: true });
        return;
      }
      const frame = latestFrame.current;
      if (!frame) return;
      void show(frame, latestFrameId.current);
    };

    const onMessage = (
      event: { data: unknown },
      { replay = false }: { replay?: boolean } = {},
    ) => {
      const isFrame =
        typeof event.data === "string" && event.data.startsWith(FRAME_PREFIX);
      // On arrival, before any decoding: what the computer is pacing itself by is the link.
      if (isFrame && !replay) confirmFrame();
      // A hidden tab keeps only the newest frame, as it arrived. Parsing every frame nobody can see
      // was the main cost of a live screen in a background tab.
      if (isFrame && !currentPageVisible()) {
        hiddenFrame = event.data as string;
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(event.data));
      } catch {
        return;
      }
      // A frame that is not an object (`null`, a number, a string, an array) has
      // no `type` to read: reaching for it throws a `TypeError` inside this
      // handler and stops the live view from drawing further frames. Drop it.
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        return;
      }
      const message = parsed as {
        type: string;
        data?: string;
        width?: number;
        height?: number;
        error?: string;
      };
      if (typeof message.type !== "string") return;
      if (message.type === "hello") {
        confirmFrames =
          (message as { confirmFrames?: unknown }).confirmFrames === true;
        viewSize = (message as { viewSize?: unknown }).viewSize === true;
        sizedByScreen.current = viewSize;
        sentViewSize = null;
        tellViewSize();
        if ((message as { lossless?: unknown }).lossless === true)
          socketRef.current?.send(LOSSLESS);
        // A touch screen asks where the page's text fields are, so a tap on one can raise the phone's keyboard.
        if ((message as { fields?: unknown }).fields === true && touchDevice())
          socketRef.current?.send(FIELDS_WANTED);
        return;
      }
      if (message.type === "fields") {
        const fields = readFields(message);
        if (!fields) return;
        fieldsRef.current = fields;
        fieldsChanged.current?.(fields);
        return;
      }
      if (message.type === "error") {
        onProblem?.(message.error ?? "Couldn't show the screen.");
        return;
      }
      // One input that did not land. The screen is still live, so it is said, not put over the screen.
      if (message.type === "input-error") {
        setInputProblem(message.error ?? "That input didn't reach the page.");
        return;
      }
      if (message.type === "cursor") {
        const shape = (message as { cursor?: unknown }).cursor;
        setCursor(
          typeof shape === "string" && CURSORS.has(shape) ? shape : null,
        );
        return;
      }
      if (message.type !== "frame" || !message.data) return;
      // A picture in a format this screen doesn't know is one it doesn't draw (`format`, the computer's frame).
      const format = (message as { format?: unknown }).format;
      if (format !== undefined && format !== "png") return;
      // Live-run JSON only checks `typeof type === "string"` upstream. Non-finite or negative
      // dimensions would poison frameSize and every coordinate scaled from it; a huge payload
      // would hit `atob` before any bound. Both are dropped as corrupt frames.
      const width = message.width ?? 1280;
      const height = message.height ?? 800;
      if (
        typeof width !== "number" ||
        typeof height !== "number" ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0 ||
        width > 8192 ||
        height > 8192
      ) {
        return;
      }
      if (
        typeof message.data !== "string" ||
        message.data.length > 20_000_000
      ) {
        return;
      }

      const canvas = canvasRef.current;
      if (!canvas || closed) return;

      // A page of another shape is drawn at another height, so the computer is told that too.
      const reshaped =
        frameSize.current?.width !== width ||
        frameSize.current?.height !== height;
      frameSize.current = {
        width: message.width ?? 1280,
        height: message.height ?? 800,
      };
      if (reshaped) {
        tellViewSizeSoon();
        setPageRatio(width / height);
      }
      const frame: FrameMessage = {
        data: message.data,
        width,
        height,
        ...((message as { format?: unknown }).format === "png"
          ? { format: "png" as const }
          : {}),
      };
      latestFrame.current = frame;
      const frameId = ++latestFrameId.current;

      if (!currentPageVisible()) return;
      void show(frame, frameId);
    };

    const connection = connectScreen({
      open: () => {
        const socket = new WebSocket(
          socketUrl(
            apiSocketPath(
              socketPath ??
                `/computers/${encodeURIComponent(computerId)}/screen`,
            ),
          ),
        );
        socketRef.current = socket;
        // Event handlers use only data, so adapt the native event surface without changing the protocol.
        return {
          set onopen(callback: ScreenSocket["onopen"]) {
            socket.onopen = callback
              ? () => {
                  void callback();
                }
              : null;
          },
          set onclose(callback: ScreenSocket["onclose"]) {
            socket.onclose = callback;
          },
          set onerror(callback: ScreenSocket["onerror"]) {
            socket.onerror = callback;
          },
          set onmessage(callback: ScreenSocket["onmessage"]) {
            socket.onmessage = callback;
          },
          close: () => socket.close(),
        };
      },
      verifyOwnership: async () => {
        if (ownership) return ownership();
        // Refused "not now" (a 429, an outage), asked again on the app's one rule rather than
        // taken as not holding the wheel, which left the person without control until the next
        // reconnect (lib/failure-wait.ts).
        const startedAt = Date.now();
        const state = await askAgainWhileNotNow(
          async () => {
            let failed: unknown;
            const read = await readControl(
              computerId,
              undefined,
              undefined,
              (error) => {
                failed = error;
              },
            );
            if (failed !== undefined) throw failed;
            return read;
          },
          { until: () => startedAt + OWNERSHIP_WITHIN_MS },
        );
        return state?.holder === "human" && !state.transitioning;
      },
      onReady: (ready) => {
        inputReady.current = ready;
        setConnected(ready);
      },
      onProblem: (problem) => onProblem?.(problem),
      onReconnecting: (reconnecting) => onReconnecting?.(reconnecting),
      onDisconnect: () => {
        // A new connection says again whether it wants confirmations, and whether it takes a size.
        confirmFrames = false;
        viewSize = false;
        sentViewSize = null;
        if (viewSizeTimer !== null) clearTimeout(viewSizeTimer);
        viewSizeTimer = null;
        frameSize.current = null;
        latestFrame.current = null;
        sizedByScreen.current = false;
        fieldsRef.current = null;
        hiddenFrame = null;
        setCursor(null);
        latestFrameId.current++;
        const canvas = canvasRef.current;
        if (canvas)
          canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      },
      onMessage,
    });
    document.addEventListener("visibilitychange", drawLatestFrame);
    return () => {
      closed = true;
      // Before the socket goes: a key still down over there would stay held in the remote browser.
      releaseKeys();
      connection.stop();
      document.removeEventListener("visibilitychange", drawLatestFrame);
      resized?.disconnect();
      pixelRatio?.removeEventListener("change", onPixelRatio);
      if (viewSizeTimer !== null) clearTimeout(viewSizeTimer);
      socketRef.current = null;
    };
  }, [computerId, onProblem, onReconnecting, retryKey]);

  useEffect(() => {
    const wasDriving = previouslyDriving.current;
    previouslyDriving.current = driving;
    if (
      wasDriving ||
      !driving ||
      inputReady.current ||
      socketRef.current?.readyState !== WebSocket.OPEN
    )
      return;
    let live = true;
    void (
      ownership
        ? ownership()
        : readControl(computerId).then(
            (state) => state?.holder === "human" && !state.transitioning,
          )
    )
      .then((holds) => {
        if (!live || socketRef.current?.readyState !== WebSocket.OPEN) return;
        inputReady.current = holds;
        setConnected(inputReady.current);
      })
      .catch(() => {
        inputReady.current = false;
      });
    return () => {
      live = false;
    };
  }, [computerId, driving, ownership]);

  /**
   * A move or a scroll not sent yet, held until the next animation frame.
   *
   * A mouse reports a move 60 to 144 times a second and a trackpad scrolls faster than that, and every
   * one was its own message, each a trip into the remote browser that the computer applies in turn.
   * The queue over there grew for as long as the hand moved, and a click landed behind it. One move per
   * frame is all the screen can show anyway, and scrolls held in the same frame add up to one.
   */
  const heldInput = useRef<Record<string, unknown> | null>(null);
  const heldFrame = useRef<number | null>(null);

  const sendNow = useCallback(
    (message: Record<string, unknown>) => {
      const socket = socketRef.current;
      if (
        !driving ||
        !inputReady.current ||
        socket?.readyState !== WebSocket.OPEN
      )
        return;
      socket.send(JSON.stringify(message));
    },
    [driving],
  );

  /** Send the held move or scroll now, so whatever comes next lands after it. */
  const flushHeld = useCallback(() => {
    if (heldFrame.current !== null) cancelAnimationFrame(heldFrame.current);
    heldFrame.current = null;
    const held = heldInput.current;
    heldInput.current = null;
    if (held) sendNow(held);
  }, [sendNow]);

  /** A press, a release, a key or a paste: never held, never merged, and always after the move before it. */
  const send = useCallback(
    (message: Record<string, unknown>) => {
      flushHeld();
      sendNow(message);
    },
    [flushHeld, sendNow],
  );

  /** A move or a scroll: held to the next frame and merged with any of the same kind held already. */
  const sendSoon = useCallback(
    (message: Record<string, unknown>) => {
      const held = heldInput.current;
      if (
        held &&
        held.type === message.type &&
        held.modifiers === message.modifiers
      ) {
        heldInput.current =
          message.type === "wheel"
            ? {
                ...message,
                deltaX: Number(held.deltaX) + Number(message.deltaX),
                deltaY: Number(held.deltaY) + Number(message.deltaY),
              }
            : message;
      } else {
        flushHeld();
        heldInput.current = message;
      }
      heldFrame.current ??= requestAnimationFrame(() => {
        heldFrame.current = null;
        flushHeld();
      });
    },
    [flushHeld],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: handing back control drops a held move too.
  useEffect(
    () => () => {
      if (heldFrame.current !== null) cancelAnimationFrame(heldFrame.current);
      heldFrame.current = null;
      heldInput.current = null;
    },
    [driving],
  );

  /**
   * Convert from displayed canvas coordinates to page coordinates with the shared, tested helper.
   * A screencast frame is the viewport, so its frame size stands in for natural image size.
   */
  const at = useCallback((event: { clientX: number; clientY: number }) => {
    const canvas = canvasRef.current;
    const size = frameSize.current;
    if (!canvas || !size) return null;
    return pageCoordinates(
      { naturalWidth: size.width, naturalHeight: size.height },
      canvas.getBoundingClientRect(),
      event,
    );
  }, []);

  /** Whether a button went down on the screen and has not come up yet, wherever the pointer is now. */
  const pressedOnScreen = useRef(false);

  /**
   * One mouse event as the computer takes it.
   *
   * `button` is the one this event is about, and `buttons` every one held, as the page reads them in
   * `MouseEvent.button` and `MouseEvent.buttons`. A move with nothing held is `none`: it used to say
   * "left", so to the page every hover was a drag with the left button down.
   */
  const mouseMessage = useCallback(
    (
      kind: "pressed" | "released" | "moved",
      event: MouseEvent | React.MouseEvent,
      point: { x: number; y: number },
    ) => ({
      type: "mouse",
      event: kind,
      ...point,
      button:
        kind === "moved"
          ? event.buttons & 1
            ? "left"
            : event.buttons & 2
              ? "right"
              : event.buttons & 4
                ? "middle"
                : "none"
          : event.button === 2
            ? "right"
            : event.button === 1
              ? "middle"
              : "left",
      buttons: event.buttons,
      /*
       * The browser's own count, not a fixed one.
       *
       * `MouseEvent.detail` is how many times in a row this button has been pressed in the same
       * place, worked out by the browser to its own timing and distance rules. Chrome fires
       * `dblclick` on the far page only when the second press says it is the second, so sending 1
       * every time meant a double click arrived as two separate clicks: no `dblclick` ever
       * reached the page, `event.detail` was always 1, and opening a row, expanding a node and
       * selecting a word were all things a person holding the wheel could not do.
       *
       * At least one on a press, because the computer refuses a press of zero for the reason its
       * own comment gives -- Chrome would see a move that happens to have a button set, and no
       * click at all. `detail` is zero on an event a script dispatched rather than a person.
       */
      clickCount: kind === "moved" ? 0 : Math.max(1, event.detail),
      modifiers: modifierBits(event),
    }),
    [],
  );

  const onMouse = useCallback(
    (kind: "pressed" | "released" | "moved") =>
      (event: React.MouseEvent<HTMLCanvasElement>) => {
        // A press on the screen gives it the keyboard, as a press on any focusable element does, so typing into the
        // remote page after clicking a field on it needs no second click.
        //
        // Not a finger's: a phone's keyboard is held by the keyboard field, and the screen taking the focus would put
        // it away, from under the field being typed into. Where the keyboard goes after a tap is `onTap`'s to say.
        if (kind === "pressed") {
          if (touchPress.current) event.preventDefault();
          else event.currentTarget.focus({ preventScroll: true });
        }
        const point = at(event);
        if (!point) return;
        if (kind === "pressed") pressedOnScreen.current = true;
        if (kind === "released" && event.buttons === 0)
          pressedOnScreen.current = false;
        (kind === "moved" ? sendSoon : send)(mouseMessage(kind, event, point));
      },
    [at, send, sendSoon, mouseMessage],
  );

  /*
   * A drag that leaves the screen is still a drag.
   *
   * A button pressed on the screen and let go outside it never sent its release, so the Bot's browser
   * went on believing it was held: the next move there dragged a selection or a slider nobody was
   * holding. While a button is down, moves and the release are followed on the whole window, at the
   * nearest point on the edge of the screen, the way a browser follows a drag past its own window.
   */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!driving || !connected || !canvas) return;
    const edge = (event: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      return at({
        clientX: Math.min(
          Math.max(event.clientX, rect.left),
          rect.left + rect.width - 1,
        ),
        clientY: Math.min(
          Math.max(event.clientY, rect.top),
          rect.top + rect.height - 1,
        ),
      });
    };
    const onMove = (event: MouseEvent) => {
      if (!pressedOnScreen.current || event.target === canvas) return;
      const point = edge(event);
      if (point) sendSoon(mouseMessage("moved", event, point));
    };
    const onUp = (event: MouseEvent) => {
      if (!pressedOnScreen.current || event.target === canvas) return;
      if (event.buttons === 0) pressedOnScreen.current = false;
      const point = edge(event);
      if (point) send(mouseMessage("released", event, point));
    };
    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("mouseup", onUp, true);
    return () => {
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("mouseup", onUp, true);
      pressedOnScreen.current = false;
    };
  }, [driving, connected, at, send, sendSoon, mouseMessage]);

  useImperativeHandle(
    ref,
    () => ({ focus: () => canvasRef.current?.focus({ preventScroll: true }) }),
    [],
  );

  /** When the keyboard field last took the keyboard, and whether the page has said a field has the focus since. */
  const raisedAt = useRef(0);
  const sawFocus = useRef(false);

  /** Lay the keyboard field over `box` on the Bot's page, where the screen draws it. */
  const placeKeyboard = useCallback((box: PageBox) => {
    const keyboard = keyboardRef.current;
    const canvas = canvasRef.current;
    const size = frameSize.current;
    if (!keyboard || !canvas || !size) return;
    const across = canvas.clientWidth / size.width;
    const down = canvas.clientHeight / size.height;
    keyboard.style.left = `${canvas.offsetLeft + box.x * across}px`;
    keyboard.style.top = `${canvas.offsetTop + box.y * down}px`;
    keyboard.style.width = `${Math.max(1, box.width * across)}px`;
    keyboard.style.height = `${Math.max(1, box.height * down)}px`;
  }, []);

  /** Show the phone's keyboard for the kind of field that has the focus on the Bot's page. */
  const keyboardKind = useCallback(() => {
    const keyboard = keyboardRef.current;
    if (!keyboard) return;
    const wanted = keyboardFor(fieldsRef.current?.focused?.kind ?? null);
    if (keyboard.inputMode !== wanted.inputMode)
      keyboard.inputMode = wanted.inputMode;
    if (keyboard.enterKeyHint !== wanted.enterKeyHint)
      keyboard.enterKeyHint = wanted.enterKeyHint;
  }, []);

  /**
   * Give the keyboard field the focus, which raises the phone's keyboard. Only inside the tap itself: iOS raises no
   * keyboard for a field focused later, after an answer from the computer.
   *
   * `over` says what the keyboard field lies over. `field`: a text field the computer named, so it takes a press there
   * (a long press offers the phone's Paste) and a tap off every field puts the keyboard away. `free`: raised with the
   * Keyboard button, for a place the computer can't see into (another site's frame, a computer that doesn't say where
   * its fields are); it never takes a press, so every tap still reaches the Bot's page, and only the button, the
   * phone's own Done or Escape puts it away.
   */
  const raiseKeyboard = useCallback(
    (box: PageBox, over: "field" | "free") => {
      const keyboard = keyboardRef.current;
      if (!keyboard) return;
      placeKeyboard(box);
      keyboardKind();
      raisedAt.current = Date.now();
      sawFocus.current = false;
      keyboard.dataset.raised = over;
      setKeyboardUp(true);
      if (document.activeElement !== keyboard) {
        keyboard.value = KEYBOARD_FILL;
        // Not `preventScroll`: the phone brings the field, laid over the one tapped, into view above its keyboard.
        keyboard.focus();
      }
      const end = keyboard.value.length;
      keyboard.setSelectionRange(end, end);
    },
    [placeKeyboard, keyboardKind],
  );

  /** Put the phone's keyboard away, as a tap outside a text field does on any page. */
  const lowerKeyboard = useCallback(() => {
    const keyboard = keyboardRef.current;
    if (!keyboard) return;
    delete keyboard.dataset.raised;
    setKeyboardUp(false);
    if (document.activeElement === keyboard) keyboard.blur();
  }, []);

  /**
   * A tap with a finger: the keyboard comes up only when it lands on a text field the computer named, and a tap
   * anywhere else is a plain click (a button, a captcha's box, a link), as on any page. In the tap's own `click`, the
   * last of the events a tap makes, so nothing after it takes the focus back.
   *
   * Nothing else raises it on its own: not a tap on another site's frame, which may hold a captcha as well as a field,
   * nor a tap on a computer that doesn't say where its fields are (one from before `fields`, a Windows computer). There
   * the Keyboard button raises it, as noVNC's, Microsoft's Remote Desktop and Chrome Remote Desktop's do on a phone:
   * raising it on every tap left a captcha that could not be pressed (Atai, 12 Dec 2026, an hCaptcha on a sign-up).
   */
  const onTap = useCallback(
    (event: React.MouseEvent<HTMLCanvasElement>) => {
      if (!touchPress.current) return;
      touchPress.current = false;
      const point = at(event);
      if (!point) return;
      lastTap.current = point;
      const keyboard = keyboardRef.current;
      // Raised with the button: it stays up while the person taps their way around a place the computer can't see.
      if (keyboard?.dataset.raised === "free") return;
      const fields = fieldsRef.current;
      const field = fields ? fieldAt(fields, point) : null;
      if (field) raiseKeyboard(field, "field");
      else lowerKeyboard();
    },
    [at, raiseKeyboard, lowerKeyboard],
  );

  /**
   * The Keyboard button: the phone's keyboard up, or away again, whatever the computer says of its fields. Over the
   * text field the page says has the focus, else where the person last tapped, else the middle of the screen.
   */
  const toggleKeyboard = useCallback(() => {
    if (keyboardRef.current?.dataset.raised) {
      lowerKeyboard();
      return;
    }
    const focused = fieldsRef.current?.focused;
    if (focused && focused.kind !== "frame") {
      raiseKeyboard(focused, "field");
      return;
    }
    const size = frameSize.current;
    const point =
      lastTap.current ??
      (size ? { x: size.width / 2, y: size.height / 2 } : { x: 0, y: 0 });
    raiseKeyboard(
      focused ?? { x: point.x, y: point.y - 20, width: 1, height: 40 },
      "free",
    );
  }, [raiseKeyboard, lowerKeyboard]);

  /*
   * What the page says of its fields moves the keyboard with the focus: over the field that has it (Tab, or Next on
   * the phone's keyboard, to the next field), and away once none has (the form sent with Enter). A report that no
   * field has the focus, just after a tap raised the keyboard, can have been read before the tap reached the page, so
   * it is waited out (`KEYBOARD_SETTLE_MS`) unless the page has since said a field has the focus.
   *
   * The focus gone into another site's frame (Tab into a card field) keeps the keyboard up, but lying free: the frame
   * may hold anything, and a tap on it is the frame's. A keyboard raised with the button follows the focus the same
   * way and goes only when the person says.
   */
  useEffect(() => {
    if (!driving) return;
    fieldsChanged.current = (fields) => {
      const keyboard = keyboardRef.current;
      const raised = keyboard?.dataset.raised;
      if (!keyboard || !raised) return;
      if (fields.focused) {
        sawFocus.current = true;
        placeKeyboard(fields.focused);
        keyboardKind();
        keyboard.dataset.raised =
          fields.focused.kind === "frame" ? "free" : "field";
        return;
      }
      if (raised === "free") return;
      if (
        sawFocus.current ||
        Date.now() - raisedAt.current > KEYBOARD_SETTLE_MS
      )
        lowerKeyboard();
    };
    return () => {
      fieldsChanged.current = null;
    };
  }, [driving, placeKeyboard, keyboardKind, lowerKeyboard]);

  /*
   * A view opened to drive the screen puts the keyboard on it, as a dialog puts focus inside itself: taking control
   * and typing needs no click on the page first, as it needed none before the screen took keys only with focus.
   */
  useEffect(() => {
    if (autoFocus && driving && connected)
      canvasRef.current?.focus({ preventScroll: true });
  }, [autoFocus, driving, connected]);

  /**
   * Keystrokes, forwarded while driving, and only those the screen itself has: it takes the keyboard the way any focused
   * element does, by a click on it (or Tab to it), and gives it back on Escape or a click anywhere else.
   *
   * It used to take every keystroke on the window that was not aimed at a text field, because the canvas could not hold
   * focus. So nothing else on the page could have a key: the Browser page's tabs never heard their arrows, Home, End or
   * Delete, no button took Enter or Space, and Tab never left anything. And every one of those keys went to the remote
   * browser instead, where a stray arrow is not harmless. Now the canvas holds focus, as noVNC's does (its keyboard
   * listens on the canvas it focuses on a click), and a key aimed anywhere else is that element's.
   *
   * Still listened for on the window, in the capture phase, and stopped as well as prevented, because a keystroke sent to
   * the Bot's browser is not also this page's: the app's own shortcuts listen on this window too, and they were bound
   * first, when the signed-in app mounted, so they would see it first (a capital N typed into the remote page started a
   * new chat, and Ctrl+B there toggled the sidebar here). The paste shortcut is not stopped, because the paste event it
   * makes is how the clipboard's text arrives. Nor is Escape, which closes a full-size view; on its way it also takes the
   * keyboard off the screen, which is how a person who reached it with Tab leaves it again (WCAG's "no keyboard trap").
   */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!driving || !connected || !canvas) return;
    const held = keysDown.current;
    const catcher = pasteRef.current;
    const keyboard = keyboardRef.current;
    /** The keyboard is on the screen: the canvas, the text field a paste is on its way into, or a phone's keyboard field. */
    const onScreen = (target: EventTarget | null) =>
      target === canvas ||
      (catcher !== null && target === catcher) ||
      (keyboard !== null && target === keyboard);
    /** A key pressed and let go at once on the Bot's page, as a phone's keyboard sends its Enter, Tab and Backspace. */
    const tapKey = (key: string, code: string, modifiers = 0) => {
      const windowsVirtualKeyCode = KEYBOARD_KEYS[key];
      const named = {
        key,
        code: code || key,
        ...(windowsVirtualKeyCode ? { windowsVirtualKeyCode } : {}),
      };
      send({ type: "key", event: "down", ...named, modifiers });
      send({ type: "key", event: "up", ...named, modifiers });
    };
    /**
     * What was typed into the keyboard field since the last look, sent on (`typedSince`): Backspace once for each
     * character that went, then the text that came, as one insertion, as a paste is.
     */
    let typed = keyboard?.value ?? KEYBOARD_FILL;
    const sendTyped = () => {
      if (!keyboard) return;
      const { deleted, inserted } = typedSince(typed, keyboard.value);
      for (let i = 0; i < deleted; i += 1) tapKey("Backspace", "Backspace");
      if (inserted) send({ type: "text", text: inserted });
      // Filled afresh when the fill is gone or the field has grown long, so Backspace always has something to delete.
      if (
        !keyboard.value.startsWith(KEYBOARD_FILL) ||
        keyboard.value.length > KEYBOARD_MOST
      ) {
        keyboard.value = KEYBOARD_FILL;
        keyboard.setSelectionRange(KEYBOARD_FILL.length, KEYBOARD_FILL.length);
      }
      typed = keyboard.value;
    };
    const onKeyboardInput = (event: Event) => {
      // A word still being composed (Japanese, Chinese, Korean) goes once it is chosen (`compositionend`).
      if ((event as InputEvent).isComposing) return;
      sendTyped();
    };
    const onKeyboardFocus = () => {
      typed = keyboard?.value ?? KEYBOARD_FILL;
    };
    const onKeyboardBlur = () => {
      // Put away by the phone (its Done, or a swipe): the next tap on a field, or the button, raises it again.
      if (keyboard) delete keyboard.dataset.raised;
      setKeyboardUp(false);
    };
    keyboard?.addEventListener("input", onKeyboardInput);
    keyboard?.addEventListener("compositionend", sendTyped);
    keyboard?.addEventListener("focus", onKeyboardFocus);
    keyboard?.addEventListener("blur", onKeyboardBlur);
    /**
     * A key on the keyboard field. Characters, and Backspace, are the field's to take, and go on from its `input`
     * (`sendTyped`): a phone's keyboard names most of its keys "Unidentified". The keys a phone's keyboard has that type
     * nothing (Enter, Tab, and the arrows and Escape of a keyboard attached to it) are sent as keys, and a shortcut held
     * with Control or Command as on the screen. None of them is this page's: the app's shortcuts never see them.
     */
    const onKeyboardKey = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        lowerKeyboard();
        return;
      }
      if (isPasteShortcut(event)) return;
      if (event.key === "Backspace" && !(event.ctrlKey || event.metaKey))
        return;
      if (event.key in KEYBOARD_KEYS) {
        event.preventDefault();
        tapKey(event.key, event.code, modifierBits(event));
        return;
      }
      if (
        (event.ctrlKey || event.metaKey || event.altKey) &&
        !MODIFIER_KEYS.has(event.key)
      ) {
        event.preventDefault();
        const key = remoteKey(event);
        const modifiers = modifierBits(event);
        send({ type: "key", event: "down", ...key, modifiers });
        send({ type: "key", event: "up", ...key, modifiers });
      }
    };
    /** How long the paste field may keep the keyboard when no paste comes (a clipboard holding only a picture). */
    let pasteTimer: ReturnType<typeof setTimeout> | null = null;
    const backToScreen = () => {
      if (pasteTimer !== null) clearTimeout(pasteTimer);
      pasteTimer = null;
      if (catcher) catcher.value = "";
      if (document.activeElement === catcher)
        canvas.focus({ preventScroll: true });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // A browser's suggestion picked in a field sends a keydown no key made: nothing to send.
      if (pressedKey(event) === null || !onScreen(event.target)) return;
      if (keyboard !== null && event.target === keyboard) {
        onKeyboardKey(event);
        return;
      }
      if (event.key === "Escape") {
        backToScreen();
        canvas.blur();
        return;
      }
      /*
       * THE PASTE GOES THROUGH A TEXT FIELD. The shortcut is let through so the person's own browser pastes, which is
       * how the clipboard's text arrives without asking for leave to read it, but WebKit (Safari, and OpenBot Desktop's
       * Mac window) pastes only into something that can be typed in: with the keyboard on the screen its Paste is off,
       * no paste event is made, and Command+V did nothing at all (WebKit bug 75891; reported from OpenBot Desktop 8 Dec
       * 2026, a password that could not be pasted into a Google sign-in). So the keyboard goes to a hidden text field
       * the moment the shortcut goes down, before the browser pastes, and the paste lands there, where every engine
       * makes one; it comes straight back once the text is sent. A hidden text field is how editors drawn on a canvas
       * take a paste in every browser (xterm.js, CodeMirror), and Guacamole's remote screen pastes through one too.
       */
      if (isPasteShortcut(event)) {
        if (catcher && document.activeElement !== catcher) {
          catcher.value = "";
          catcher.focus({ preventScroll: true });
          if (pasteTimer !== null) clearTimeout(pasteTimer);
          pasteTimer = setTimeout(backToScreen, PASTE_WAIT_MS);
        }
        return;
      }
      // Any other key, the paste field's included, is the remote browser's, and the keyboard is the screen's again.
      if (event.target === catcher) backToScreen();
      event.preventDefault();
      event.stopPropagation();
      // The first half of an accent typed in two keys. The browser reports the accented character on
      // the second key, which is the one that goes; this one has nothing to send.
      if (event.key === "Dead") return;
      held.set(event.code, remoteKey(event));
      send({
        type: "key",
        event: "down",
        ...remoteKey(event),
        // Only a printable character carries text. Sending text for Backspace makes Chrome insert a
        // character instead of deleting one. Counted in characters, not UTF-16 units, so an emoji is
        // text too.
        ...(isCharacter(event.key) ? { text: event.key } : {}),
        modifiers: modifierBits(event),
      });
    };
    /**
     * The release of a key that went down to the remote browser, wherever the focus is now: a key released after a
     * click took the focus elsewhere is still held over there otherwise. Only those: the Tab that brought the focus to
     * the screen, say, was this page's, and its release is too.
     */
    const onKeyUp = (event: KeyboardEvent) => {
      if (!held.delete(event.code)) return;
      event.preventDefault();
      send({
        type: "key",
        event: "up",
        ...remoteKey(event),
        modifiers: modifierBits(event),
      });
      /*
       * On a Mac a key let go while Command is down never reports its release: Command+A sends A down
       * and no A up. Sent as Control+A, the A stayed held in the Bot's browser and every key after it
       * repeated or combined with it. Command coming up lets go of whatever it was held with.
       */
      if (event.key === "Meta")
        for (const [code, key] of held)
          if (!MODIFIER_KEYS.has(key.key)) {
            held.delete(code);
            send({ type: "key", event: "up", ...key, modifiers: 0 });
          }
    };
    /**
     * Paste arrives as one block, and goes as a paste (`paste`), so the Bot's page gets a paste event of its own: a code
     * split over boxes of one character each spreads it across them, which text typed in at once never did (the first
     * box kept one digit of a Slack sign-in code, and the rest were lost). On the screen itself (Chromium makes one
     * there), in the paste field (`onKeyDown`), or in a phone's keyboard field (its own Paste), and never left in the
     * field: it goes to the Bot's page only.
     */
    const onPaste = (event: ClipboardEvent) => {
      if (!onScreen(event.target)) return;
      event.preventDefault();
      const text = event.clipboardData?.getData("text");
      backToScreen();
      if (!text) return;
      send({ type: "text", text, paste: true });
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("paste", onPaste);
      keyboard?.removeEventListener("input", onKeyboardInput);
      keyboard?.removeEventListener("compositionend", sendTyped);
      keyboard?.removeEventListener("focus", onKeyboardFocus);
      keyboard?.removeEventListener("blur", onKeyboardBlur);
      if (pasteTimer !== null) clearTimeout(pasteTimer);
      releaseKeys();
    };
  }, [driving, connected, send, releaseKeys, lowerKeyboard]);

  /**
   * The wheel, forwarded while driving, from a listener that is allowed to stop it here.
   *
   * Not React's `onWheel`: React attaches that to its root as a passive listener, so the
   * `preventDefault` in it was ignored ("Unable to preventDefault inside passive event listener
   * invocation."). The wheel reached the Bot's page and also scrolled whatever on this page was
   * under it, the frame that holds this screen included, and Ctrl and the wheel zoomed this page.
   */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!driving || !connected || !canvas) return;
    const onWheel = (event: WheelEvent) => {
      const point = at(event);
      if (!point) return;
      event.preventDefault();
      /*
       * In pixels, which is what the computer scrolls by. Firefox reports a mouse wheel in lines, three
       * a notch, so it scrolled the Bot's page three pixels at a time. A line is taken as 40 pixels, as
       * Chrome scrolls one, and a page as the height of the screen.
       */
      const unit =
        event.deltaMode === 1
          ? LINE_PIXELS
          : event.deltaMode === 2
            ? (frameSize.current?.height ?? 800)
            : 1;
      sendSoon({
        type: "wheel",
        ...point,
        deltaX: event.deltaX * unit,
        deltaY: event.deltaY * unit,
        modifiers: modifierBits(event),
      });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [driving, connected, at, sendSoon]);

  return (
    <>
      <canvas
        ref={canvasRef}
        className={`block ${fit === "contain" ? "mx-auto h-auto max-h-full w-auto max-w-full" : "h-auto w-full"} ${driving ? "cursor-default focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" : ""}`}
        // Only forward input during takeover. Then the screen is a stop in the Tab order and takes every key while it has
        // the focus, which is what a screen reader is told by `application`.
        {...(driving
          ? {
              onPointerDown: (event: React.PointerEvent) => {
                touchPress.current = event.pointerType !== "mouse";
              },
              onClick: onTap,
              onMouseDown: onMouse("pressed"),
              onMouseUp: onMouse("released"),
              onMouseMove: onMouse("moved"),
              onContextMenu: (event: React.MouseEvent) =>
                event.preventDefault(),
              role: "application",
              tabIndex: 0,
            }
          : {})}
        // Laid out at the page's shape, so how many pixels the canvas holds (`deviceBox`) never changes its size; and,
        // while driving, the pointer's shape the Bot's page sets where the mouse is (`CURSORS`).
        style={{
          ...(fit === "width" ? { aspectRatio: pageRatio } : {}),
          ...(driving && cursor ? { cursor } : {}),
        }}
        aria-label={driving ? label : "The Bot's screen, live"}
        data-connected={connected}
      />
      {driving ? (
        /*
         * Where a paste lands on its way to the Bot's page (`onKeyDown`): a text field, because WebKit pastes only into
         * one. Never seen, never reached with Tab or the pointer, and hidden from screen readers, which are told of the
         * screen; it holds the keyboard only between the paste shortcut and its paste. `inputMode` none, so a phone's
         * keyboard does not open for it.
         */
        <textarea
          ref={pasteRef}
          aria-hidden="true"
          tabIndex={-1}
          inputMode="none"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          data-slot="paste-catcher"
          className="pointer-events-none absolute top-0 left-0 size-px resize-none overflow-hidden border-0 p-0 opacity-0"
        />
      ) : null}
      {driving ? (
        /*
         * Where a phone's keyboard types (`screen-keyboard.ts`): a real text field, because a phone raises its keyboard
         * for nothing else, laid over the field tapped on the Bot's page (`placeKeyboard`), so the phone shows that
         * part of the screen above its keyboard. Never seen: its text, caret and selection are transparent, and what
         * the Bot's page shows is the screen under it. 16 pixels, or iOS zooms the page in on it. Takes a press only
         * while it has the keyboard over a text field the computer named, so a long press on the field offers the
         * phone's Paste; never over anything else, where a press is the Bot's page's (a captcha in another site's frame).
         */
        <input
          ref={keyboardRef}
          type="text"
          tabIndex={-1}
          aria-label="Type into the Bot's page"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          defaultValue={KEYBOARD_FILL}
          data-slot="screen-keyboard"
          className="pointer-events-none absolute top-0 left-0 m-0 size-px resize-none appearance-none overflow-hidden rounded-none border-0 bg-transparent p-0 text-base text-transparent caret-transparent outline-none selection:bg-transparent data-[raised=field]:pointer-events-auto"
        />
      ) : null}
      {driving && connected && touch ? (
        /*
         * The keyboard on demand, for a place the computer can't see into: another site's frame (a card field), or a
         * computer that doesn't say where its fields are. A tap on a named text field raises it without this, and a
         * tap anywhere else never does. Pressing it leaves the focus where it is (`onMouseDown`), as noVNC's keyboard
         * button does, so pressing it again puts the keyboard away rather than raising it twice.
         */
        <Button
          variant="outline"
          size="icon"
          aria-label="Keyboard"
          aria-pressed={keyboardUp}
          data-slot="screen-keyboard-button"
          className="absolute right-2 bottom-2 rounded-full shadow-lg aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:hover:bg-primary/80"
          onMouseDown={(event) => event.preventDefault()}
          onClick={toggleKeyboard}
        >
          <IconKeyboard aria-hidden="true" />
        </Button>
      ) : null}
      {inputProblem ? (
        <span
          role="status"
          className="absolute bottom-2 left-2 max-w-[80%] rounded-full bg-black/70 px-2.5 py-1 font-medium text-white text-xs backdrop-blur-sm"
        >
          {inputProblem}
        </span>
      ) : null}
    </>
  );
}
