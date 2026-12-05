import { sendRetrying } from "@/lib/api/retrying";
import { DEFAULT_ATTACHMENT_LIMITS } from "@/lib/channels/attachments";
import { queryClient } from "@/query-client";
import {
  type AttachmentReading,
  attachmentLimitsQueryOptions,
} from "./queries";

/**
 * WHAT THIS OPENBOT SAYS ABOUT ATTACHED FILES, ONCE IT HAS SAID IT: for a decision about a file that
 * can't be taken back, made the moment the file is picked or sent.
 *
 * A screen draws with `useAttachmentLimits`, which reads as the smallest limits any OpenBot takes,
 * and as no parts, until the deployment answer arrives. On a slow connection that answer takes
 * longest exactly when somebody picks a file as soon as the message box appears, and a decision
 * made from what was drawn then sticks: a 10MB PDF refused at 8MB on an OpenBot that takes 100MB, a
 * large file sent in one request that the edge cuts off. So this waits for the answer itself: the
 * one already held, or the one on its way.
 *
 * Asked again, up to three more times, only while its failure may pass (no answer, a timeout, a busy
 * or broken server: `mayPass`), so one dropped read on a slow connection doesn't send a large file
 * the way that connection can't carry. A refusal is the answer at once: a file is waiting on it.
 * When the deployment can't be read, the defaults, which every OpenBot takes.
 */
export async function attachmentLimitsNow(): Promise<AttachmentReading> {
  try {
    // Retried here rather than by the query, on the uploads' own rule and backoff.
    return await sendRetrying(
      () =>
        queryClient.ensureQueryData({
          ...attachmentLimitsQueryOptions(),
          retry: false,
        }),
      { tries: 4 },
    );
  } catch {
    return { limits: DEFAULT_ATTACHMENT_LIMITS, readsWhole: false };
  }
}
