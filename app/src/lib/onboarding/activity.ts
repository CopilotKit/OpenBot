import type { AiConnectionProviderAnswer } from "@/lib/api/generated/model";

export type ActivityRow = {
  id: string;
  label: string;
  detail?: string;
  provider?: AiConnectionProviderAnswer;
  sidebarName?: string;
  logo?: string | null;
};

export function uniqueActivity(rows: readonly ActivityRow[]): ActivityRow[] {
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}

export function isActiveApp(
  id: string | null,
  rows: readonly { serverId: string; revoked?: boolean | null }[],
): boolean {
  return (
    id !== null &&
    rows.some((row) => row.serverId === id && row.revoked !== true)
  );
}
