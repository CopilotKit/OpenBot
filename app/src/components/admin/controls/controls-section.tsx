import { useMutation, useMutationState, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ForATeam, useEditionRead } from "@/components/edition/for-a-team";
import { PageSection } from "@/components/layout/page-shell";
import {
  type AllowlistChange,
  type CapabilityChange,
  capabilityWriteKey,
  type EnterpriseSettingChange,
  enterpriseSettingWriteKey,
  setCapabilityMutationOptions,
  setEnterpriseSettingMutationOptions,
} from "@/lib/enterprise/mutations";
import {
  type CapabilityKey,
  type EnterpriseOverview,
  type EnterpriseSettings,
  enterpriseOverviewQueryOptions,
} from "@/lib/enterprise/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

const COULD_NOT_LOAD = "Couldn't load these settings. Try again in a moment.";

/** What a section of the admin's controls reads and changes. */
export type Controls = {
  data: EnterpriseOverview;
  /**
   * `value` is the setting as the screen draws it once changed. For an allowlist, `change` is only
   * what changed, which is what is sent where the server takes it (`AllowlistChange`).
   */
  setSetting: <K extends keyof EnterpriseSettings>(
    key: K,
    value: EnterpriseSettings[K],
    change?: AllowlistChange,
  ) => void;
  /** At the organization's scope. Roles and teams are set in the overrides dialog. */
  setCapability: (capability: CapabilityKey, allowed: boolean) => void;
  /** Whether a write of this setting is out: its row waits on its own write alone. */
  savingSetting: (key: keyof EnterpriseSettings) => boolean;
  /**
   * The value pressed for a setting whose write is out, or undefined. A setting about who may sign
   * in is drawn changed only once the server has changed it, so its switch shows this, dimmed.
   */
  pressed: <K extends keyof EnterpriseSettings>(
    key: K,
  ) => EnterpriseSettings[K] | undefined;
  /** Whether a write of this permission switch is out, at any scope. */
  savingCapability: (capability: CapabilityKey) => boolean;
};

/**
 * The writes of the organization's settings and switches that are out, by what each changes, from
 * every section on the page: a row waits on its own write, and the others stay as they were.
 */
export function useEnterpriseWrites() {
  const settings = useMutationState({
    filters: { mutationKey: enterpriseSettingWriteKey, status: "pending" },
    select: (write) =>
      write.state.variables as EnterpriseSettingChange | undefined,
  });
  const capabilities = useMutationState({
    filters: { mutationKey: capabilityWriteKey, status: "pending" },
    select: (write) => write.state.variables as CapabilityChange | undefined,
  });
  return {
    savingSetting: (key: keyof EnterpriseSettings) =>
      settings.some((change) => change?.key === key),
    pressed: <K extends keyof EnterpriseSettings>(key: K) =>
      settings.findLast((change) => change?.key === key)?.value as
        | EnterpriseSettings[K]
        | undefined,
    savingCapability: (capability: CapabilityKey) =>
      capabilities.some((change) => change?.capability === capability),
  };
}

/**
 * One section of the controls that apply to everybody, drawn on the admin page it is about.
 *
 * WHY EACH SECTION LOADS ITS OWN. These used to be one page, Enterprise controls, which held eight
 * unrelated decisions under a name that said nothing about any of them. Each now sits beside the
 * page it governs: the network policy on Computers, the MCP allowlist on Plugins, Action Recording
 * on Audit. They all read the one overview query, so a page with two of them still asks once, and
 * each keeps its own save state so a refused change is reported where it was made.
 *
 * IN THE PERSONAL EDITION, EVERY ONE IS FOR A TEAM. Each setting here is one the personal edition
 * fixes for its one person (`PERSONAL_ENTERPRISE_SETTINGS`, `PERSONAL_CAPABILITIES`), and the server
 * has no API for them there. The section keeps its title and says so, and asks the server nothing.
 */
export function ControlsSection({
  title,
  description,
  children,
}: {
  /** Absent on a page whose only section this is: the page title already names it. */
  title?: string;
  description?: ReactNode | ((data: EnterpriseOverview) => ReactNode);
  children: (controls: Controls) => ReactNode;
}) {
  const { edition, read: editionRead } = useEditionRead();
  const overview = useQuery({
    ...enterpriseOverviewQueryOptions(),
    enabled: edition === "team",
  });
  const setCapability = useMutation(setCapabilityMutationOptions(queryClient));
  const setSetting = useMutation(
    setEnterpriseSettingMutationOptions(queryClient),
  );
  const writes = useEnterpriseWrites();
  // Which edition decides what it draws: loading, and couldn't load, as its own read is said below.
  if (edition === undefined)
    return (
      <PageSection title={title}>
        <NotReadYet
          className="mt-4"
          loading="Loading these settings"
          read={editionRead}
          said={COULD_NOT_LOAD}
        />
      </PageSection>
    );
  if (edition === "personal")
    return title ? (
      <PageSection
        description={
          typeof description === "function" ? undefined : description
        }
        title={title}
      >
        <ForATeam />
      </PageSection>
    ) : (
      <ForATeam />
    );
  if (overview.isPending)
    return (
      <PageSection title={title}>
        <NotReadYet
          className="mt-4"
          loading="Loading these settings"
          read={overview}
          said={COULD_NOT_LOAD}
        />
      </PageSection>
    );
  /*
   * These sections sit on pages with work of their own (Plugins, Audit, Computers), so one that
   * cannot read its settings says so in place. An answer without settings is treated the same,
   * rather than taking the page it sits on down with it.
   */
  if (overview.error || !overview.data?.settings)
    return (
      <PageSection title={title}>
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(overview.error, COULD_NOT_LOAD)}
        </p>
      </PageSection>
    );
  const failure = setCapability.error ?? setSetting.error;
  return (
    <PageSection
      description={
        typeof description === "function"
          ? description(overview.data)
          : description
      }
      title={title}
    >
      {failure ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(failure)}
        </p>
      ) : null}
      {children({
        data: overview.data,
        setSetting: (key, value, change) =>
          setSetting.mutate({ key, value, ...(change ? { change } : {}) }),
        setCapability: (capability, allowed) =>
          setCapability.mutate({
            scopeKind: "organization",
            scopeId: "",
            capability,
            allowed,
          }),
        ...writes,
      })}
    </PageSection>
  );
}
