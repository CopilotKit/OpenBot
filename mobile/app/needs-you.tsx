import { Redirect } from "expo-router";

/**
 * Needs you was a tab. What it listed is in Notifications now (./approvals.tsx), with what the person's Bots
 * ask them. Its address stays, since a ping's notification opens it (src/links.ts): it goes there.
 */
export default function NeedsYou() {
  return <Redirect href="/approvals" />;
}
