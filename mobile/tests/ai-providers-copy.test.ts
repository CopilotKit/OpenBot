/**
 * The phone's copies of the AI provider pickers' shared half (src/shared-copy/ai-providers.ts,
 * ai-provider-brands.ts and ai-provider-marks.ts, written by scripts/generate-mobile-shared.ts) say what shared/
 * says: the rows shown first, the presets and AWS Regions, each provider's name, and each mark's artwork. So the
 * phone's provider list can't drift from the web app's and OpenBot Desktop's. When this fails, run
 * `bun run mobile:shared` and commit the copies.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  COPIED,
  copiedFile,
  marksFile,
} from "../../scripts/generate-mobile-shared";
import * as sharedBrands from "../../shared/ai-provider-brands";
import * as sharedProviders from "../../shared/ai-providers";
import * as copiedBrands from "../src/shared-copy/ai-provider-brands";
import { PROVIDER_MARKS } from "../src/shared-copy/ai-provider-marks";
import * as copiedProviders from "../src/shared-copy/ai-providers";

setDefaultTimeout(15_000);

const repo = join(import.meta.dir, "..", "..");
const read = (...path: string[]) => readFileSync(join(repo, ...path), "utf8");

for (const file of COPIED)
  test(`the phone's copy of shared/${file} is the file itself, word for word`, () => {
    expect(read("mobile", "src", "shared-copy", file)).toBe(
      copiedFile(file, read("shared", file)),
    );
  });

/*
 * A COPY'S OWN IMPORTS ARE COPIES TOO. FOUND ON THE 1.5 TIP (1 Jan 2027): shared/approval-outcomes.ts began to
 * import shared/bot-prompt/unsent.ts, which was never on the list, so writing the copies again broke the phone's
 * typecheck, and the word-for-word test above only said the text differed. This one reads each file in shared/
 * that is copied and fails on any file of shared/ it imports that isn't copied, before anything is written.
 */
for (const file of COPIED)
  test(`every file shared/${file} imports from shared/ is copied too`, () => {
    const source = read("shared", file);
    const imported = [
      ...source.matchAll(/\bfrom\s+["'](\.{1,2}\/[^"']+)["']/g),
      ...source.matchAll(/\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g),
    ].map((found) => {
      const path = join(dirname(file), found[1] ?? "").replaceAll("\\", "/");
      return path.endsWith(".ts") ? path : `${path}.ts`;
    });
    const copied = new Set<string>(COPIED);
    expect(imported.filter((path) => !copied.has(path))).toEqual([]);
  });

test("the phone's copy of the marks is every mark shared/ai-provider-brands.ts names, unchanged", async () => {
  expect(read("mobile", "src", "shared-copy", "ai-provider-marks.ts")).toBe(
    await marksFile(),
  );
  const named = Object.values(sharedBrands.PROVIDER_BRANDS).flatMap((brand) =>
    brand.mark ? [brand.mark] : [],
  );
  expect(Object.keys(PROVIDER_MARKS).sort()).toEqual(
    [...new Set(named)].sort(),
  );
  for (const mark of named)
    expect(PROVIDER_MARKS[mark]).toBe(
      read("shared", "marks", `${mark}.svg`).trim(),
    );
});

test("the copies answer as shared/ does: rows first, presets, regions and names", () => {
  expect(copiedProviders.PROVIDERS_SHOWN_FIRST).toEqual(
    sharedProviders.PROVIDERS_SHOWN_FIRST,
  );
  expect(copiedProviders.ENDPOINT_PRESETS).toEqual(
    sharedProviders.ENDPOINT_PRESETS,
  );
  expect(copiedProviders.BEDROCK_REGIONS).toEqual(
    sharedProviders.BEDROCK_REGIONS,
  );
  expect(copiedBrands.PROVIDER_BRANDS).toEqual(sharedBrands.PROVIDER_BRANDS);
  const bedrock = sharedProviders.ENDPOINT_PRESETS.bedrock;
  if (!bedrock) throw new Error("Amazon Bedrock has no preset.");
  for (const region of ["eu-west-1", "ap-southeast-2", "nowhere-1", undefined])
    expect(copiedProviders.addressIn(bedrock, region)).toBe(
      sharedProviders.addressIn(bedrock, region),
    );
});
