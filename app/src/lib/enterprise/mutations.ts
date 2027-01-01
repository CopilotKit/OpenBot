import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { agentKeys } from "@/lib/agents/queries";
import {
  stopPersonComputers,
  updateCapability,
} from "@/lib/api/generated/capabilities/capabilities";
import type {
  AppsLockDownPreview,
  AppsSetting,
  Capability,
  CapabilityChangeScopeKind,
  McpAllowlistChange,
  ModelAllowlistChange,
  NetworkPolicyChange,
  UpdateCapabilityRequest,
  WindowsAllowlist,
} from "@/lib/api/generated/model";
import {
  deleteNetworkPolicy,
  replaceNetworkPolicy,
  updateNetworkPolicy,
} from "@/lib/api/generated/network-policies/network-policies";
import {
  stopInactiveComputers,
  updateAppsSetting,
  updateMcpAllowlist,
  updateModelAllowlist,
  updateOrganizationSettings,
  updateWindowsAllowlist,
} from "@/lib/api/generated/organization-settings/organization-settings";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { inBackground } from "@/lib/in-background";
import { takesListEntryChanges } from "@/lib/list-change";
import { modelKeys } from "@/lib/models/queries";
import { drawAnswer, optimistically } from "@/lib/optimistic";
import { invalidatePlugins } from "@/lib/plugins/mutations";
import {
  type CapabilityKey,
  type EgressRule,
  type EnterpriseOverview,
  type EnterpriseSettings,
  enterpriseKeys,
  type NetworkMode,
  type NetworkScopeKind,
  windowsAllowlistQueryOptions,
} from "./queries";

const FALLBACK = "Couldn't save that setting. Try again.";

function invalidateEnterprise(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: enterpriseKeys.all });
}

/**
 * Every write to the admin's settings screens, one key for all of them: they are drawn from reads
 * under one root, so the read after them waits for the last one in flight (`optimistically`), or
 * an earlier answer would draw over a later press.
 */
export const enterpriseWriteKey = ["enterprise", "write"] as const;
/** A write of one of the organization's settings, read by its row (`variables.key`). */
export const enterpriseSettingWriteKey = [
  ...enterpriseWriteKey,
  "setting",
] as const;
/** A write of one permission switch at one scope, read by its row. */
export const capabilityWriteKey = [
  ...enterpriseWriteKey,
  "capability",
] as const;

/**
 * What is read again once the last write is settled. The admin's settings and switches; the
 * composer's model catalogue, which the server reads through the model switch and allowlist; and
 * Bots, whose profile says whether a computer of their own is in effect, decided from the owner's
 * "Isolated Bots" switch.
 */
const AFTER_A_WRITE = [enterpriseKeys.all, modelKeys.all, agentKeys.all];

/** A record with one key set, or taken out where the value is null. */
function withEntry(
  record: Record<string, boolean>,
  key: string,
  value: boolean | null,
): Record<string, boolean> {
  const next = { ...record };
  if (value === null) delete next[key];
  else next[key] = value;
  return next;
}

export type CapabilityChange = {
  scopeKind: CapabilityChangeScopeKind;
  scopeId: string;
  capability: CapabilityKey;
  allowed: boolean | null;
};

/** The switches with one level of one switch changed, as the server will store it. */
function withCapability(
  overview: EnterpriseOverview,
  { scopeKind, scopeId, capability, allowed }: CapabilityChange,
): EnterpriseOverview {
  return {
    ...overview,
    capabilities: overview.capabilities.map((setting) => {
      if (setting.capability !== capability) return setting;
      if (scopeKind === "organization")
        return { ...setting, organization: allowed };
      if (scopeKind === "role")
        return {
          ...setting,
          roles: withEntry(setting.roles, scopeId, allowed),
        };
      if (scopeKind === "team")
        return {
          ...setting,
          teams: withEntry(setting.teams, scopeId, allowed),
        };
      return {
        ...setting,
        groups: withEntry(setting.groups, scopeId, allowed),
      };
    }),
  };
}

/**
 * `allowed: null` removes the switch at that scope, so it inherits again.
 *
 * The switch or select moves in the frame it is pressed in (`optimistically`), dimmed until the
 * server answers, and goes back with the server's reason when it refuses. The answer is the switch
 * as the server stored it at every scope, which replaces the guess.
 */
export function setCapabilityMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: CapabilityChange): Promise<Capability> => {
      const { scopeKind, scopeId, capability, allowed } = variables;
      // One level of one switch: the organization's, one role's by name, one team's by id, or one
      // directory group's by name.
      return updateCapability(
        organizationId(),
        capability,
        (scopeKind === "organization"
          ? { organization: allowed }
          : scopeKind === "role"
            ? { roles: { [scopeId]: allowed } }
            : scopeKind === "team"
              ? { teams: { [scopeId]: allowed } }
              : { groups: { [scopeId]: allowed } }) as UpdateCapabilityRequest,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      );
    },
    ...optimistically<CapabilityChange, EnterpriseOverview>(queryClient, {
      mutationKey: capabilityWriteKey,
      among: enterpriseWriteKey,
      queryKey: enterpriseKeys.overview(),
      apply: withCapability,
      refresh: AFTER_A_WRITE,
    }),
    onSuccess: ({ id, teams, ...saved }) =>
      queryClient.setQueryData<EnterpriseOverview>(
        enterpriseKeys.overview(),
        (overview) =>
          overview && {
            ...overview,
            capabilities: overview.capabilities.map((setting) =>
              setting.capability === id
                ? { ...saved, capability: id, teams: teams ?? {} }
                : setting,
            ),
          },
      ),
  });
}

/**
 * Settings that say who may sign in, never drawn as changed before the server has changed them:
 * an admin who reads "SSO is required" must be able to rely on it. Its row shows the pressed value
 * dimmed while the write is out (`useSettingWrites`), and the server's answer draws it saved.
 */
const CONFIRMED_FIRST: ReadonlySet<keyof EnterpriseSettings> = new Set([
  "ssoRequired",
]);

/**
 * What changed in an allowlist: the switch, and the entries put on and taken off. Every part left
 * out, and every entry not named, keeps what the server holds.
 */
export type AllowlistChange = {
  enabled?: boolean;
  add?: string[];
  remove?: string[];
};

export type EnterpriseSettingChange = {
  key: keyof EnterpriseSettings;
  /** The setting as the screen draws it once changed: what is drawn while the write is out. */
  value: unknown;
  /**
   * For the model and connector allowlists: only what changed. Sent in place of `value` where the
   * server takes a list an entry at a time (`listEntryChanges`), so the list as this screen read it
   * is never written back over an entry another admin added or took off since (a lost update).
   */
  change?: AllowlistChange;
};

/** The entries of a change, each named only when it names any. */
function entries(
  change: AllowlistChange,
  add: string,
  remove: string,
): Record<string, unknown> {
  return {
    ...(change.enabled === undefined ? {} : { enabled: change.enabled }),
    ...(change.add?.length ? { [add]: change.add } : {}),
    ...(change.remove?.length ? { [remove]: change.remove } : {}),
  };
}

/**
 * One of the organization's settings. Drawn in its new place from the frame it is pressed in, as a
 * switch is (`optimistically`), except a setting about who may sign in (`CONFIRMED_FIRST`). The
 * answer is every setting as saved, and the one written is drawn from it: another write still out
 * keeps its own pressed value.
 *
 * The model and connector allowlists send only what changed (`change`), applied by the server to
 * the list as it is stored now, as Jira's add and remove and Linear's added and removed labels are.
 * Only a server that doesn't say `listEntryChanges` gets the whole list, as every change was sent
 * before.
 */
export function setEnterpriseSettingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (
      variables: EnterpriseSettingChange,
    ): Promise<{ value: unknown }> => {
      const { key, value, change } = variables;
      const byEntry = change && (await takesListEntryChanges(queryClient));
      if (byEntry && key === "modelAllowlist")
        return {
          value: await updateModelAllowlist(
            organizationId(),
            entries(
              change,
              "addModels",
              "removeModels",
            ) as ModelAllowlistChange,
            { "Idempotency-Key": idempotencyKey() },
            { fallback: FALLBACK },
          ),
        };
      if (byEntry && key === "mcpAllowlist")
        return {
          value: await updateMcpAllowlist(
            organizationId(),
            entries(
              change,
              "addServers",
              "removeServers",
            ) as McpAllowlistChange,
            { "Idempotency-Key": idempotencyKey() },
            { fallback: FALLBACK },
          ),
        };
      const saved = await updateOrganizationSettings(
        organizationId(),
        { [key]: value },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      );
      return { value: saved[key as keyof typeof saved] };
    },
    ...optimistically<EnterpriseSettingChange, EnterpriseOverview>(
      queryClient,
      {
        mutationKey: enterpriseSettingWriteKey,
        among: enterpriseWriteKey,
        queryKey: enterpriseKeys.overview(),
        apply: (overview, { key, value }) =>
          CONFIRMED_FIRST.has(key)
            ? overview
            : { ...overview, settings: { ...overview.settings, [key]: value } },
        refresh: AFTER_A_WRITE,
      },
    ),
    // The setting as saved: the whole answer of an allowlist's own address, or its key of every setting.
    onSuccess: (saved, { key }) =>
      queryClient.setQueryData<EnterpriseOverview>(
        enterpriseKeys.overview(),
        (overview) =>
          overview && {
            ...overview,
            settings: { ...overview.settings, [key]: saved.value },
          },
      ),
  });
}

/**
 * The apps setting as a change to it answers: `takenBack`, only when that change locked down apps
 * that were open, says how many Bots lost which apps, counted from what the server removed. A read
 * of the setting never carries it, and an older server never sends it.
 */
export type AppsSettingSaved = AppsSetting & {
  takenBack?: AppsLockDownPreview;
};

/**
 * Open the organization's apps, or lock them down (`lockedDown`, at the apps setting's own address).
 * Either changes what giving an app does from then on. Locking down takes nothing back unless
 * `takeBackWhatOpenGave` asks it to: what OpenBot gave Bots by itself while open goes, and what
 * anybody gave or changed by hand stays. Opening never sends it.
 *
 * NEVER DRAWN AS CHANGED BEFORE THE SERVER SAYS SO: whether Bots get people's apps is access, as
 * requiring SSO is. The switch shows the pressed value dimmed while the write is out (its
 * `variables`), and the server's answer is the setting the screen then draws.
 */
export function setAppsLockedDownMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (
      variables:
        | { lockedDown: true; takeBackWhatOpenGave: boolean }
        | { lockedDown: false },
    ): Promise<AppsSettingSaved> =>
      updateAppsSetting(
        organizationId(),
        variables,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't change how connectors are given. Try again." },
      ),
    /*
     * What every Bot may use moves with it: each app's page and Bots, and a Bot's own app list, are
     * asked again beside the settings, behind the screen.
     */
    onSuccess: (saved) => {
      queryClient.setQueryData(enterpriseKeys.appsSetting(), saved);
      inBackground(
        invalidateEnterprise(queryClient),
        invalidatePlugins(queryClient),
        queryClient.invalidateQueries({ queryKey: agentKeys.all }),
      );
    },
  });
}

/**
 * Turn OpenBot's list of the programs Bots may use on Windows computers on or off, and set what is on
 * it. The server sends it to the organization's Windows computers; the answer is the list as saved.
 *
 * The switch moves in the frame it is pressed in (`optimistically`). The programs listed change on
 * the server's answer, the list as saved: a program removed still applies until the server has
 * removed it, and one added closes its dialog when it is on the list.
 *
 * A change names only what the admin changed: the switch alone, or the one program added or taken
 * off. Sending the whole list as this screen last read it would write it back over a program another
 * admin added or removed since (a lost update), where the server applies each change to the list as
 * it is stored now, as Linear's and Jira's added and removed labels do. Only a server that doesn't
 * say `partialWindowsAllowlistChanges`, which needs the switch and the list every time, gets both,
 * worked out from the list as last read, as every change was sent before.
 */
export type WindowsAllowlistChange =
  | { enabled: boolean }
  | { addApps: string[] }
  | { removeApps: string[] };

export function setWindowsAllowlistMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (change: WindowsAllowlistChange) => {
      const partial =
        queryClient.getQueryData(deploymentCapabilitiesQueryOptions().queryKey)
          ?.partialWindowsAllowlistChanges === true;
      const whole = async () => {
        const list = await queryClient.ensureQueryData(
          windowsAllowlistQueryOptions(),
        );
        const drop = new Set("removeApps" in change ? change.removeApps : []);
        return {
          enabled: "enabled" in change ? change.enabled : list.enabled,
          apps: [
            ...list.apps.filter((app) => !drop.has(app)),
            ...("addApps" in change
              ? change.addApps.filter((app) => !list.apps.includes(app))
              : []),
          ],
        };
      };
      return updateWindowsAllowlist(
        organizationId(),
        partial ? change : await whole(),
        { "Idempotency-Key": idempotencyKey() },
        {
          fallback:
            "Couldn't save the programs Bots may use on Windows computers. Try again.",
        },
      );
    },
    ...optimistically<WindowsAllowlistChange, WindowsAllowlist>(queryClient, {
      mutationKey: [...enterpriseWriteKey, "windows-allowlist"],
      among: enterpriseWriteKey,
      queryKey: enterpriseKeys.windowsAllowlist(),
      apply: (list, change) =>
        "enabled" in change ? { ...list, enabled: change.enabled } : list,
      refresh: AFTER_A_WRITE,
    }),
    onSuccess: (saved, _change, kept) =>
      drawAnswer(queryClient, enterpriseKeys.windowsAllowlist(), saved, kept),
  });
}

/** A network policy's parts an admin sets. */
export type NetworkPolicyParts = {
  mode: NetworkMode;
  rules: EgressRule[];
  locked: boolean;
};

/**
 * Save a network policy. A new one is set whole. One that exists sends only `changes`, the parts the
 * admin changed since the dialog opened (changed-fields.ts), never the rest as the dialog read it,
 * which another admin may have saved over since: sent back, it would undo theirs (a lost update). The
 * server keeps every part a change leaves out, as Google's update mask, GitHub's PATCH and Notion's
 * page update do. The list is one text the admin edits whole, so it is sent whole when it changed.
 *
 * Only a server that doesn't say `partialNetworkPolicyChanges` gets the whole policy for a change,
 * as the dialog holds it, as every save was sent before.
 */
export function setNetworkPolicyMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      scopeKind: NetworkScopeKind;
      scopeId: string;
      /** The policy as the dialog holds it. */
      policy: NetworkPolicyParts;
      /** For a policy that exists, only the parts changed since the dialog opened. */
      changes?: Partial<NetworkPolicyParts>;
      /** The sentence the list was written from, recorded with the save. */
      authoring?: { source: "english"; text: string };
    }) => {
      const { scopeKind, scopeId, policy, changes, authoring } = variables;
      const id = networkPolicyId(scopeKind, scopeId);
      const partial =
        queryClient.getQueryData(deploymentCapabilitiesQueryOptions().queryKey)
          ?.partialNetworkPolicyChanges === true;
      if (changes && partial)
        return updateNetworkPolicy(
          organizationId(),
          id,
          {
            ...changes,
            ...(authoring ? { authoring } : {}),
          } as NetworkPolicyChange,
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        );
      return replaceNetworkPolicy(
        organizationId(),
        id,
        { ...policy, ...(authoring ? { authoring } : {}) },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      );
    },
    /*
     * The dialog closes on the server's answer, the policy as saved, which goes in its place in the
     * list at once; the rest is read again behind the screen.
     */
    onSuccess: ({ id: _id, ...saved }) => {
      queryClient.setQueryData<EnterpriseOverview>(
        enterpriseKeys.overview(),
        (overview) =>
          overview && {
            ...overview,
            network: [
              ...overview.network.filter((policy) => !sameScope(policy, saved)),
              saved,
            ],
          },
      );
      inBackground(invalidateEnterprise(queryClient));
    },
  });
}

/** Whether two policies are the same scope's. */
const sameScope = (
  a: { scopeKind: string; scopeId: string },
  b: { scopeKind: string; scopeId: string },
) => a.scopeKind === b.scopeKind && a.scopeId === b.scopeId;

export function removeNetworkPolicyMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      scopeKind: NetworkScopeKind;
      scopeId: string;
    }) => {
      try {
        await deleteNetworkPolicy(
          organizationId(),
          networkPolicyId(variables.scopeKind, variables.scopeId),
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        );
      } catch (error) {
        // Already gone, as by another admin a moment ago: what was asked for is so.
        if (
          error instanceof ClientError &&
          error.code === "NETWORK_POLICY_NOT_FOUND"
        )
          return;
        throw error;
      }
    },
    // Out of the list once the server has removed it; until then it still applies.
    onSuccess: (_answer, removed) => {
      queryClient.setQueryData<EnterpriseOverview>(
        enterpriseKeys.overview(),
        (overview) =>
          overview && {
            ...overview,
            network: overview.network.filter(
              (policy) => !sameScope(policy, removed),
            ),
          },
      );
      inBackground(invalidateEnterprise(queryClient));
    },
  });
}

/** Stop a member's Bots' computers. Disks are kept; each Bot starts fresh next session. */
export function terminateMemberComputersMutationOptions() {
  return mutationOptions({
    mutationFn: async (
      userId: string,
    ): Promise<{
      /** The computers stopped: `person:<id>`, and `bot:<id>` for each of their Bots' own. */
      stopped: string[];
      failed: { computer: string; reason: string }[];
    }> =>
      stopPersonComputers(
        organizationId(),
        userId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Could not stop that person's computers" },
      ),
  });
}

export function terminateInactiveComputersMutationOptions() {
  return mutationOptions({
    mutationFn: (): Promise<{ stopped: string[] }> =>
      stopInactiveComputers(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Could not sweep inactive computers" },
      ),
  });
}

/**
 * A network policy's address in the API: `organization`, `team:` and the team's id, or `group:` and
 * the directory group's name.
 */
function networkPolicyId(scopeKind: NetworkScopeKind, scopeId: string): string {
  return scopeKind === "organization"
    ? "organization"
    : `${scopeKind}:${scopeId}`;
}
