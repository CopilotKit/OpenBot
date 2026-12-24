import { useQuery } from "@tanstack/react-query";
import { botAdminQueryOptions } from "@/lib/deployment/queries";

/**
 * Whether to draw anything of Bot Admin (roles on a Bot, its Sharing tab): true only once the server
 * has said it offers Bot Admin here. False while the answer is on its way, on an older server, and
 * wherever it says no, so those get today's app and nothing new.
 */
export function useBotAdmin(): boolean {
  return useQuery(botAdminQueryOptions()).data === true;
}
