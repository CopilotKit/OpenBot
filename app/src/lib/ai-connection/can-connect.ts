import { useQuery } from "@tanstack/react-query";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { desktopShell } from "@/lib/desktop/shell";
import { readSettled } from "@/lib/settled-read";
import { queryClient } from "@/query-client";
import {
  ADD_MODEL_KEY_PATH,
  connectProviderAddress,
  PROVIDERS_ADDRESS,
} from "./paths";
import {
  aiConnectionQueryOptions,
  personalAiConnectionQueryOptions,
} from "./queries";

/**
 * Whether this person can connect an AI provider themselves, in Settings → AI providers: on OpenBot
 * Cloud, where everybody may bring their own; where the organization's connection is theirs to
 * change; or inside OpenBot Desktop, which changes it in place. Anyone else (a member of a team
 * OpenBot whose admin set the AI, in a browser) finds only "Set by your organization" there, so
 * nothing should send them to it. False until both answers are in.
 *
 * On the app's own query client, as the voice controls read theirs, so a picker drawn anywhere
 * (a settings field, a test) needs no provider above it. `enabled` false asks nothing, and is
 * false.
 */
export function useCanConnectProviders(enabled = true): boolean {
  return useConnectProviderAddress(enabled, false) !== null;
}

/**
 * Where this person connects one more AI provider, or null where they can't
 * (`useCanConnectProviders`). The model picker's "Connect more providers" goes here.
 *
 * ONE PRESS TO THE CHOOSER, IN THE LIST THEIR RUNS USE. The picker offers the providers of the one
 * list a person's runs use: their own where they have any (OpenBot Cloud), else the organization's.
 * So a provider connected from it is put in that list, and is in the picker beside the others: their
 * own list, or, for whoever may change the organization's and runs on it, the organization's. A
 * person on OpenBot Cloud who can't change the organization's connects their own. The picker once
 * sent everyone to the list of providers, a press short of the chooser.
 *
 * `listed` false is a server older than several connections, whose chooser page can't read a list:
 * there, and inside an OpenBot Desktop that can only change its one connection in place, the list of
 * providers as before.
 */
export function useConnectProviderAddress(
  enabled = true,
  listed = true,
): string | null {
  const connection = useQuery(
    { ...aiConnectionQueryOptions(), enabled },
    queryClient,
  );
  const personal = useQuery(
    { ...personalAiConnectionQueryOptions(), enabled },
    queryClient,
  );
  if (!enabled) return null;
  if (!readSettled(connection) || !readSettled(personal)) return null;
  return connectAddressOf(
    personal.data?.available === true,
    connection.data?.editable === true,
    personal.data?.uses,
    listed,
  );
}

function connectAddressOf(
  own: boolean,
  editable: boolean,
  uses: string | undefined,
  listed: boolean,
): string | null {
  if (!own && !editable)
    return desktopShell() !== null ? PROVIDERS_ADDRESS : null;
  if (!listed) return PROVIDERS_ADDRESS;
  return connectProviderAddress(
    own && (uses === "personal" || !editable) ? "personal" : "organization",
  );
}

/** The one press that connects an AI where there is none, as `useConnectAiFix` answers it. */
export type ConnectAiFix = { label: string; href: string };

/**
 * NO AI ANYWHERE: WHERE THIS PERSON CONNECTS ONE, OR NULL WHERE THEY CAN'T. Read from what the server
 * says they can do, the same verdicts the server's own sentence is chosen by (the server's
 * `noAiSentence`):
 *
 * - Whoever can connect one in Settings → AI providers (their own, or the organization's they may
 *   change, or inside OpenBot Desktop): Connect your AI, there.
 * - An admin of a company's own OpenBot, whose configuration names the provider: Add a model key, in
 *   Admin, under Vault. Settings → AI providers has nothing to connect there.
 * - Anybody else (a member there): nothing. The sentence says an admin has to.
 *
 * FOUND 15 DEC 2026: on a company's own OpenBot with no AI, the admin's refused first message read
 * "Connect an AI in Settings", and its card offered nothing. Null until every answer is in, so a
 * press never shows and then changes.
 */
export function useConnectAiFix(enabled = true): ConnectAiFix | null {
  const connection = useQuery(
    { ...aiConnectionQueryOptions(), enabled },
    queryClient,
  );
  const personal = useQuery(
    { ...personalAiConnectionQueryOptions(), enabled },
    queryClient,
  );
  const me = useQuery({ ...currentUserQueryOptions(), enabled }, queryClient);
  if (!enabled) return null;
  if (!readSettled(connection) || !readSettled(personal) || !readSettled(me))
    return null;
  const address = connectAddressOf(
    personal.data?.available === true,
    connection.data?.editable === true,
    personal.data?.uses,
    true,
  );
  if (address) return { label: "Connect your AI", href: address };
  return isOrganizationAdmin(me.data?.role)
    ? { label: "Add a model key", href: ADD_MODEL_KEY_PATH }
    : null;
}
