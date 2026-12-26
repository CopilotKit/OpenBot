/**
 * Optional local OCR sidecar for check extraction (Slice B of #2405).
 *
 * Vision-model extraction is the default and needs no sidecar. When operators want a second pass
 * (PaddleOCR, RapidOCR, or DeepSeek-OCR via Ollama), they run a small HTTP service and point
 * OpenBot at it with env vars. The sidecar is never required for CI or a default deploy.
 *
 * Contract: POST JSON `{ imageBase64, mimeType }` → `{ rawText: string, engine?: string }`.
 * Images and account numbers stay on the machine that runs the sidecar; the Bot still masks
 * account numbers before anything reaches logs or chat (`maskCheckForLog`).
 */

export type CheckOcrSidecarConfig = {
  /** Base URL of the sidecar, e.g. http://127.0.0.1:8091 — no trailing slash. */
  url: string;
  /** Request timeout in milliseconds. */
  timeoutMs: number;
  /**
   * When true, the skill / Bot should prefer sidecar text for printed MICR and amount digits,
   * and still use the vision model for handwriting reconciliation.
   */
  preferLocal: boolean;
};

export const CHECK_OCR_SIDECAR_URL_ENV = "OPENBOT_CHECK_OCR_SIDECAR_URL";
export const CHECK_OCR_SIDECAR_TIMEOUT_ENV =
  "OPENBOT_CHECK_OCR_SIDECAR_TIMEOUT_MS";
export const CHECK_OCR_PREFER_LOCAL_ENV = "OPENBOT_CHECK_OCR_PREFER_LOCAL";

const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * Read sidecar config from environment. Returns null when unset — vision-only mode.
 * Does not probe the network; callers decide whether to call {@link callCheckOcrSidecar}.
 */
export function checkOcrSidecarConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): CheckOcrSidecarConfig | null {
  const url = env[CHECK_OCR_SIDECAR_URL_ENV]?.trim();
  if (!url) return null;
  const timeoutRaw = env[CHECK_OCR_SIDECAR_TIMEOUT_ENV]?.trim();
  const timeoutMs = timeoutRaw ? Number(timeoutRaw) : DEFAULT_TIMEOUT_MS;
  return {
    url: url.replace(/\/$/, ""),
    timeoutMs:
      Number.isFinite(timeoutMs) && timeoutMs > 0
        ? timeoutMs
        : DEFAULT_TIMEOUT_MS,
    preferLocal: env[CHECK_OCR_PREFER_LOCAL_ENV]?.trim() === "1",
  };
}

export type CheckOcrSidecarRequest = {
  imageBase64: string;
  mimeType: string;
};

export type CheckOcrSidecarResponse = {
  rawText: string;
  engine?: string;
};

/**
 * Call the optional local OCR sidecar. Throws on network / HTTP / shape errors so the Bot can
 * fall back to vision-only and say the sidecar failed rather than inventing text.
 */
export type CheckOcrFetch = (
  url: string,
  init?: RequestInit,
) => Promise<Response>;

export async function callCheckOcrSidecar(
  config: CheckOcrSidecarConfig,
  request: CheckOcrSidecarRequest,
  fetchImpl: CheckOcrFetch = fetch,
): Promise<CheckOcrSidecarResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    const response = await fetchImpl(`${config.url}/extract`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        imageBase64: request.imageBase64,
        mimeType: request.mimeType,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(
        `Check OCR sidecar returned ${response.status} ${response.statusText}`.trim(),
      );
    }
    const body = (await response.json()) as Partial<CheckOcrSidecarResponse>;
    if (typeof body.rawText !== "string") {
      throw new Error("Check OCR sidecar response missing rawText string");
    }
    return {
      rawText: body.rawText,
      engine: typeof body.engine === "string" ? body.engine : undefined,
    };
  } finally {
    clearTimeout(timer);
  }
}
