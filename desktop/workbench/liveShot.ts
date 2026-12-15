// Workbench only. A screenshot of the window as it is now, clicks and typed text included, which
// the shot command cannot replay. The browser draws it: it asks to share this tab, and the window's
// part of one frame is kept. The dev server saves it (`liveShotServer.ts`).
import { LIVE_SHOT_PATH, type SavedShot } from "./liveShotContract";

type CropTargetApi = {
  fromElement(element: Element): Promise<unknown>;
};
type CroppableTrack = MediaStreamTrack & {
  cropTo?(target: unknown): Promise<void>;
};

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** One frame of this tab, cut to `target`'s box, as a PNG. */
export async function captureElement(target: Element): Promise<Blob> {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: "browser" },
    audio: false,
    // Chrome: offer this tab first, and keep it among the choices.
    preferCurrentTab: true,
    selfBrowserSurface: "include",
  } as DisplayMediaStreamOptions);
  const track = stream.getVideoTracks()[0] as CroppableTrack | undefined;
  try {
    if (!track) throw new Error("The browser shared no picture.");
    if (track.getSettings().displaySurface !== "browser")
      throw new Error("Share this tab, not a window or the screen.");
    // Chrome's region capture cuts the frame to the element itself, wherever it is drawn.
    const crop = (globalThis as { CropTarget?: CropTargetApi }).CropTarget;
    const cropped = Boolean(crop && track.cropTo);
    if (crop && track.cropTo)
      await track.cropTo(await crop.fromElement(target));
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    // The sharing bar Chrome adds can resize the page; let it settle, and the frame catch up.
    await sleep(400);
    await new Promise((done) => requestAnimationFrame(done));
    const box = target.getBoundingClientRect();
    const scale = cropped ? 1 : video.videoWidth / window.innerWidth;
    const width = Math.round(cropped ? video.videoWidth : box.width * scale);
    const height = Math.round(cropped ? video.videoHeight : box.height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("The browser could not draw the picture.");
    if (cropped) context.drawImage(video, 0, 0);
    else
      context.drawImage(
        video,
        box.left * scale,
        box.top * scale,
        width,
        height,
        0,
        0,
        width,
        height,
      );
    const png = await new Promise<Blob | null>((done) =>
      canvas.toBlob(done, "image/png"),
    );
    if (!png) throw new Error("The browser could not make a PNG.");
    return png;
  } finally {
    for (const one of stream.getTracks()) one.stop();
  }
}

async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** Sends the PNG and the page's report to the dev server, which says where it saved them. */
export async function saveShot(shot: {
  scene: string;
  fake?: string;
  png: Blob;
  report: unknown;
}): Promise<SavedShot> {
  const answer = await fetch(LIVE_SHOT_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...shot, png: await base64(shot.png) }),
  });
  const body = (await answer.json().catch(() => ({}))) as Partial<
    SavedShot & { said: string }
  >;
  if (!answer.ok || !body.png || !body.json)
    throw new Error(body.said ?? `The workbench answered ${answer.status}.`);
  return { png: body.png, json: body.json };
}
