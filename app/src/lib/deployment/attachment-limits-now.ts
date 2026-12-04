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
 * Asked once, with none of the query client's retries: a file is waiting on it. When the deployment
 * can't be read, the defaults, which every OpenBot takes.
 */
export async function attachmentLimitsNow(): Promise<AttachmentReading> {
  try {
    return await queryClient.ensureQueryData({
      ...attachmentLimitsQueryOptions(),
      retry: false,
    });
  } catch {
    return { limits: DEFAULT_ATTACHMENT_LIMITS, readsWhole: false };
  }
}
