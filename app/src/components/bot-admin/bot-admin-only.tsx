import { useQuery } from "@tanstack/react-query";
import { Navigate } from "@tanstack/react-router";
import type * as React from "react";
import { botAdminQueryOptions } from "@/lib/deployment/queries";
import { readSettled } from "@/lib/settled-read";

/**
 * A Bot Admin screen, drawn only where the server offers Bot Admin to this person. Nothing while the
 * answer is on its way; anywhere it isn't exactly true (no, an older server, a failed read), the
 * address leads to the Bot's own page, as if the screen didn't exist.
 */
export function BotAdminOnly({
  agentId,
  children,
}: {
  agentId: string;
  children: React.ReactNode;
}) {
  const offered = useQuery(botAdminQueryOptions());
  if (!readSettled(offered) && offered.fetchStatus !== "idle") return null;
  if (offered.data !== true)
    return <Navigate params={{ agentId }} replace to="/bots/$agentId" />;
  return children;
}
