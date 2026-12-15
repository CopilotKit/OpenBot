import { describe, expect, test } from "bun:test";
import { attachmentUrl } from "./attachments";
import {
  GENERATE_IMAGE_FAILURES,
  GENERATE_IMAGE_TOOL,
  GENERATE_IMAGE_TOOL_DESCRIPTION,
  type GenerateImageResult,
  parseGenerateImageResult,
} from "./generate-image";

/**
 * The answers a `generate_image` call carries, as the server stores them and the conversation reads them back
 * after a reload. The card draws from what this parser returns, so a shape it drops is a card that never shows.
 */

const ATTACHMENT = "0b7d5c1e-3f4a-4a8e-9d2c-6e1f0a9b8c7d";

const made = {
  ok: true,
  image: {
    attachmentId: ATTACHMENT,
    name: "retro-teal-offsite-logo.png",
    mimeType: "image/png",
    sizeBytes: 1_482_113,
    url: attachmentUrl(ATTACHMENT),
    width: 1024,
    height: 1024,
  },
  model: { id: "gpt-image-2", label: "GPT Image 2", vendor: "openai" },
  prompt:
    "A retro logo for our offsite, teal and cream, with the words OFFSITE 2026",
} as const;

describe("a picture that was made", () => {
  test("reads as made, with the picture, the model and the prompt", () => {
    expect(parseGenerateImageResult(made)).toEqual(made);
  });

  test("on a first picture, names the other models the person can ask for", () => {
    const first = {
      ...made,
      otherModels: [{ id: "gemini-3.1-flash-image", label: "Nano Banana 2" }],
    };
    expect(parseGenerateImageResult(first)).toEqual(first);
  });

  test("an empty list of other models reads as none, so the card adds no line", () => {
    const parsed = parseGenerateImageResult({ ...made, otherModels: [] });
    expect(parsed).toEqual(made);
    expect(parsed && "otherModels" in parsed).toBe(false);
  });

  test("a picture with no size given still reads, as a Gemini picture can come", () => {
    const { width: _w, height: _h, ...image } = made.image;
    const gemini = {
      ...made,
      image: { ...image, name: "teal-logo.webp", mimeType: "image/webp" },
      model: {
        id: "gemini-3.1-flash-image",
        label: "Nano Banana 2",
        vendor: "google",
      },
    };
    expect(parseGenerateImageResult(gemini)).toEqual(gemini);
  });

  test("reads the answer as stored text too", () => {
    expect(parseGenerateImageResult(JSON.stringify(made))).toEqual(made);
  });

  test("ignores fields it doesn't know, from a newer server", () => {
    expect(parseGenerateImageResult({ ...made, revisedPrompt: "x" })).toEqual(
      made,
    );
  });
});

describe("a picture that wasn't made", () => {
  const messages: Record<string, string> = {
    no_image_model:
      "None of this organization's AI connections can make pictures. Connect OpenAI or Google to make them.",
    unknown_model:
      "Midjourney isn't available here. You can ask for GPT Image 2 or Nano Banana 2.",
    refused: "OpenAI refused this prompt. Try describing it another way.",
    needs_verification:
      "OpenAI asks your organization to verify itself before it makes pictures.",
    limit_reached:
      "Your ChatGPT plan has made as many pictures as it allows for now.",
    too_large: "The picture was too large to keep. Ask for a smaller one.",
    failed: "The picture couldn't be made. Try again.",
  };

  for (const reason of GENERATE_IMAGE_FAILURES) {
    test(`reads ${reason} with what the person reads`, () => {
      const answer = { ok: false, reason, message: messages[reason] };
      expect(parseGenerateImageResult(answer)).toEqual(
        answer as GenerateImageResult,
      );
    });
  }

  test("keeps the link to fix it", () => {
    const answer = {
      ok: false,
      reason: "needs_verification",
      message: messages.needs_verification,
      fixUrl: "https://platform.openai.com/settings/organization/general",
    };
    expect(parseGenerateImageResult(answer)).toEqual(
      answer as GenerateImageResult,
    );
  });

  test("drops a link that isn't a web address, and keeps the message", () => {
    expect(
      parseGenerateImageResult({
        ok: false,
        reason: "needs_verification",
        message: messages.needs_verification,
        fixUrl: "javascript:alert(1)",
      }),
    ).toEqual({
      ok: false,
      reason: "needs_verification",
      message: messages.needs_verification,
    });
  });

  test("a plan's limit keeps when it resets and where to upgrade", () => {
    const answer = {
      ok: false,
      reason: "limit_reached",
      message: messages.limit_reached,
      fixUrl: "https://chatgpt.com/#pricing",
      resetsAt: "2026-12-01T04:00:00Z",
    };
    expect(parseGenerateImageResult(answer)).toEqual(
      answer as GenerateImageResult,
    );
  });

  test("a reset time with an offset reads too", () => {
    const answer = {
      ok: false,
      reason: "limit_reached",
      message: messages.limit_reached,
      resetsAt: "2026-12-01T09:30:00.000+05:30",
    };
    expect(parseGenerateImageResult(answer)).toEqual(
      answer as GenerateImageResult,
    );
  });

  test("drops a reset time that isn't one, and keeps the message", () => {
    for (const resetsAt of ["in 3 hours", "2026-12-01", 1764561600, ""]) {
      expect(
        parseGenerateImageResult({
          ok: false,
          reason: "limit_reached",
          message: messages.limit_reached,
          resetsAt,
        }),
      ).toEqual({
        ok: false,
        reason: "limit_reached",
        message: messages.limit_reached,
      });
    }
  });

  test("drops a reset time on any reason but limit_reached", () => {
    expect(
      parseGenerateImageResult({
        ok: false,
        reason: "refused",
        message: messages.refused,
        resetsAt: "2026-12-01T04:00:00Z",
      }),
    ).toEqual({ ok: false, reason: "refused", message: messages.refused });
  });

  test("a reason from a newer server reads as failed, with its message", () => {
    expect(
      parseGenerateImageResult({
        ok: false,
        reason: "quota_exceeded",
        message: "Your OpenAI account is out of credit.",
      }),
    ).toEqual({
      ok: false,
      reason: "failed",
      message: "Your OpenAI account is out of credit.",
    });
  });
});

describe("an answer with no picture to draw", () => {
  const malformed: [string, unknown][] = [
    ["nothing yet", undefined],
    ["null", null],
    ["text that isn't JSON", "Making the image"],
    ["a number", 42],
    ["another tool's answer", { ok: true, file: made.image }],
    ["made, with no picture", { ...made, image: undefined }],
    ["made, with no model", { ...made, model: undefined }],
    ["made, with no prompt", { ...made, prompt: undefined }],
    [
      "a picture with no id",
      { ...made, image: { ...made.image, attachmentId: "" } },
    ],
    [
      "a picture from anywhere but OpenBot's store",
      {
        ...made,
        image: { ...made.image, url: "https://example.com/logo.png" },
      },
    ],
    [
      "a size that isn't a number",
      { ...made, image: { ...made.image, sizeBytes: "1 MB" } },
    ],
    [
      "a width that isn't a whole number",
      { ...made, image: { ...made.image, width: 10.5 } },
    ],
    ["not made, with no message", { ok: false, reason: "refused" }],
    ["not made, with no reason", { ok: false, message: "No." }],
    ["neither made nor not", { reason: "failed", message: "No." }],
  ];

  for (const [name, answer] of malformed) {
    test(`${name} reads as null`, () => {
      expect(parseGenerateImageResult(answer)).toBeNull();
    });
  }
});

describe("what the model reads", () => {
  test("is the tool the server answers", () => {
    expect(GENERATE_IMAGE_TOOL).toBe("generate_image");
  });

  test("says one picture a call, the shapes, how to edit, and when to name a model", () => {
    const description = GENERATE_IMAGE_TOOL_DESCRIPTION;
    expect(description).toContain("one picture");
    for (const aspect of ["square", "portrait", "landscape"])
      expect(description).toContain(aspect);
    expect(description).toContain("editOf");
    expect(description).toContain("attached");
    expect(description).toContain("pass model only when the person names one");
    expect(description).toContain("tell the person plainly");
  });
});
