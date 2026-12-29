/** Each harness profile by its name (`harnessProfileFor`, index.ts). */

import { CLAUDE_PROFILE } from "./claude";
import { DEFAULT_PROFILE } from "./default";
import { GPT_PROFILE } from "./gpt";
import type { HarnessProfileName } from "./index";
import type { HarnessProfile } from "./types";

const PROFILES: Readonly<Record<HarnessProfileName, HarnessProfile>> = {
  claude: CLAUDE_PROFILE,
  gpt: GPT_PROFILE,
  default: DEFAULT_PROFILE,
};

export function harnessProfile(name: HarnessProfileName): HarnessProfile {
  return PROFILES[name];
}

export type { HarnessProfile };
