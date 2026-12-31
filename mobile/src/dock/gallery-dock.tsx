/**
 * The dock in the gallery (app/gallery.tsx), on sample requests held in the query cache as if the server had sent
 * them, so every view can be opened by hand: the card, the pager, the list, folded, and a reply.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { BotRequest } from "../api/generated/model";
import { queries } from "../queries";
import { RequestDockShown } from "./request-dock";

export function GalleryDock({
  sample,
  requests,
}: {
  /** Keeps each sample's dock apart. */
  sample: string;
  requests: BotRequest[];
}) {
  const client = useQueryClient();
  const botId = "gallery-bot";
  const conversationId = `gallery-${sample}`;
  // Held before the dock reads them, and never read from the server.
  useState(() => {
    const { queryKey } = queries.openRequests(botId, conversationId);
    client.setQueryDefaults(queryKey, { staleTime: Number.POSITIVE_INFINITY });
    client.setQueryData(queryKey, requests);
    return null;
  });
  return (
    <RequestDockShown
      botId={botId}
      conversationId={conversationId}
      isMain={false}
      onOpenConversation={() => {}}
    />
  );
}
