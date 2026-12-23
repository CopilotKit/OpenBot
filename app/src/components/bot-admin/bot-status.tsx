import { Badge } from "@/components/ui/badge";

/**
 * A Bot's state on Bot Admin home, as the summary gives it: Active (it ran in a conversation in the
 * window), New (it didn't, and it was made in the window) or Quiet (it didn't, and it is older). A
 * value this app doesn't know reads as Quiet, as the API says.
 */
export function BotStatus({ status }: { status: string }) {
  if (status === "active") return <Badge variant="success">Active</Badge>;
  if (status === "new") return <Badge variant="in-progress">New</Badge>;
  return <Badge variant="muted">Quiet</Badge>;
}
