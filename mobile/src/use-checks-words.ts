import { type ChecksWords, checksWords } from "./checks-words";
import { useRedesign } from "./use-redesign";

/** The words for checks across Bots in the design this person is offered (./checks-words.ts). */
export function useChecksWords(signedIn?: boolean): ChecksWords {
  return checksWords(useRedesign(signedIn).on);
}
