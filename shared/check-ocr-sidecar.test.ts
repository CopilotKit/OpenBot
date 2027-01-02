import { describe, expect, test } from "bun:test";
import {
  CHECK_OCR_PREFER_LOCAL_ENV,
  CHECK_OCR_SIDECAR_TIMEOUT_ENV,
  CHECK_OCR_SIDECAR_URL_ENV,
  type CheckOcrFetch,
  callCheckOcrSidecar,
  checkOcrSidecarConfigFromEnv,
} from "./check-ocr-sidecar";

describe("checkOcrSidecarConfigFromEnv", () => {
  test("returns null when unset (vision-only)", () => {
    expect(checkOcrSidecarConfigFromEnv({})).toBeNull();
  });

  test("reads url, timeout and prefer-local", () => {
    const config = checkOcrSidecarConfigFromEnv({
      [CHECK_OCR_SIDECAR_URL_ENV]: "http://127.0.0.1:8091/",
      [CHECK_OCR_SIDECAR_TIMEOUT_ENV]: "8000",
      [CHECK_OCR_PREFER_LOCAL_ENV]: "1",
    });
    expect(config).toEqual({
      url: "http://127.0.0.1:8091",
      timeoutMs: 8000,
      preferLocal: true,
    });
  });
});

describe("callCheckOcrSidecar", () => {
  test("posts image and returns rawText", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl: CheckOcrFetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({ rawText: "PAY TO ACME", engine: "rapidocr" }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    };
    const result = await callCheckOcrSidecar(
      { url: "http://127.0.0.1:8091", timeoutMs: 5000, preferLocal: false },
      { imageBase64: "abc", mimeType: "image/png" },
      fetchImpl,
    );
    expect(result).toEqual({ rawText: "PAY TO ACME", engine: "rapidocr" });
    expect(calls[0]?.url).toBe("http://127.0.0.1:8091/extract");
  });

  test("throws when rawText is missing", async () => {
    const fetchImpl: CheckOcrFetch = async () =>
      new Response(JSON.stringify({ engine: "paddle" }), { status: 200 });
    await expect(
      callCheckOcrSidecar(
        { url: "http://127.0.0.1:8091", timeoutMs: 5000, preferLocal: false },
        { imageBase64: "abc", mimeType: "image/jpeg" },
        fetchImpl,
      ),
    ).rejects.toThrow(/rawText/);
  });
});
