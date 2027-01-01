import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { Fragment } from "react";
import type {
  AdminEntry,
  AdminSection,
} from "@/components/admin/admin-sections";
import {
  IconChevronRight,
  IconCreditCard,
  IconListCheck,
} from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-parts";
import { PageSearch } from "@/components/layout/page-search";
import { routeExists } from "@/components/layout/redesign-page";
import { Item, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { appAccessInboxQueryOptions } from "@/lib/app-access/queries";
import { botAdminSummaryQueryOptions } from "@/lib/bot-admin/queries";
import { setupWords, useSectionFacts, useSetup } from "./access";
import { useKeptFilter } from "./behaviour";
import { ADMIN_SYNONYMS, matchesSearch } from "./places";

/**
 * The new design's groups for Admin settings, by each page's address under /admin: the everyday
 * five first with no label, then Deployment, Bots and data, Access, Controls and Organization. A
 * page the design does not place keeps its own section's name, after these.
 */
const GROUPS: readonly { title: string | null; keys: readonly string[] }[] = [
  {
    title: null,
    keys: ["bot-admin", "skills", "plugins", "approvals", "audit", "activity"],
  },
  {
    title: "Deployment",
    keys: ["identity-providers", "management", "license"],
  },
  {
    title: "Bots and data",
    keys: [
      "providers",
      "instructions",
      "artifacts",
      "proactive",
      "components",
      "history-sync",
    ],
  },
  { title: "Access", keys: ["permissions", "boundaries", "what-if"] },
  {
    title: "Controls",
    keys: ["computers", "setup", "spend", "learning", "support-access"],
  },
  {
    title: "Organization",
    keys: ["credentials", "people", "teams", "billing", "usage"],
  },
];

/**
 * The rows Admin settings has in the new design beyond Admin's own pages: Setup (an admin's
 * checklist, today's Settings → Setup) and Billing (the organization's plan, once its page is in
 * this app). Each only where its page would open.
 */
function useExtraEntries(): IndexEntry[] {
  const router = useRouter();
  const facts = useSectionFacts();
  const setup = useSetup();
  const entries: IndexEntry[] = [];
  if (setup.mayOpen)
    entries.push({
      title: "Setup",
      description: "What this OpenBot has, and what it still needs.",
      icon: IconListCheck,
      to: "/settings/setup",
    });
  if (facts.inOrganization && routeExists(router, BILLING_PATH))
    entries.push({
      title: "Billing",
      description: "The organization's plan, payment and invoices.",
      icon: IconCreditCard,
      to: BILLING_PATH,
    });
  return entries;
}

/** Billing's own page, the organization builder's; its row shows once this app has it. */
const BILLING_PATH = "/settings/billing";

/**
 * A row of the list: one of Admin's pages, or one of the new design's own rows, which may go to a
 * page this app adds later, so it names its address as a plain path.
 */
type IndexEntry =
  | AdminEntry
  | (Omit<AdminEntry, "linkOptions"> & { to: string });

const addressOf = (entry: IndexEntry): string =>
  "to" in entry
    ? entry.to
    : ((entry.linkOptions as { to?: string }).to ?? "");

/**
 * What a row counts at its end, by its key, as the design's rows do: how many Bots there are, how
 * many connector requests wait, and how many setup items need something. Nothing while a count is
 * loading or is nought.
 */
function useCounts(keys: ReadonlySet<string>): Record<string, string> {
  const facts = useSectionFacts();
  const setup = useSetup();
  const bots = useQuery({
    ...botAdminSummaryQueryOptions(),
    enabled: keys.has("bot-admin"),
  }).data?.totals.bots;
  const requests = useQuery(
    appAccessInboxQueryOptions(facts.admin && keys.has("plugins")),
  ).data?.counts.total;
  const counts: Record<string, string> = {};
  if (bots) counts["bot-admin"] = String(bots);
  if (requests)
    counts.plugins = `${requests} ${requests === 1 ? "request" : "requests"}`;
  if (setup.toFix > 0) counts.setup = setupWords(setup.toFix);
  return counts;
}

/** A page's key: the last part of its address ("/admin/people" is "people"). */
function keyOf(entry: IndexEntry): string {
  const to = addressOf(entry);
  return to.split("/").filter(Boolean).pop() ?? to;
}

/**
 * ADMIN SETTINGS' LIST in the new design: a search over every page, then the pages in the design's
 * groups, each a row with its glyph, its count where it has one (`useCounts`) and a chevron, a
 * hairline between rows. The search keeps a row
 * when every word typed is in its group's name, its title, its description or its other names
 * (`ADMIN_SYNONYMS`); a group with no row left is hidden, and "No matching settings." says when
 * nothing is.
 */
export function AdminSettingsIndex({
  organizationName,
  sections,
}: {
  organizationName?: string;
  sections: readonly AdminSection[];
}) {
  const [filter, setFilter] = useKeptFilter();
  const extra = useExtraEntries();
  const entries = [
    ...sections.flatMap((section) =>
      section.items.map((item) => ({ item, from: section.title })),
    ),
    ...extra.map((item) => ({ item, from: "Organization" })),
  ];
  const counts = useCounts(new Set(entries.map(({ item }) => keyOf(item))));
  const placed = new Set<string>();
  const groups = GROUPS.map((group) => {
    const items = group.keys.flatMap((key) =>
      entries.filter(({ item }) => {
        if (keyOf(item) !== key || placed.has(item.title)) return false;
        placed.add(item.title);
        return true;
      }),
    );
    return { title: group.title, items };
  });
  // Pages the design does not place, under their own section's name.
  for (const { item, from } of entries) {
    if (placed.has(item.title)) continue;
    placed.add(item.title);
    const group = groups.find((one) => one.title === from);
    if (group) group.items.push({ item, from });
    else groups.push({ title: from, items: [{ item, from }] });
  }
  const shown = groups
    .map((group) => ({
      ...group,
      items: group.items.filter(({ item }) =>
        matchesSearch(
          filter,
          [
            group.title ?? "",
            item.title,
            item.description,
            ADMIN_SYNONYMS[keyOf(item)] ?? "",
          ].join(" "),
        ),
      ),
    }))
    .filter((group) => group.items.length > 0);

  return (
    <>
      <PageSearch
        id="admin-search"
        label="Search admin settings"
        onChange={setFilter}
        placeholder={
          organizationName
            ? `Search settings for ${organizationName}`
            : "Search settings"
        }
        value={filter}
      />
      {shown.length === 0 ? (
        <p data-slot="page-intro" role="status">
          No matching settings.
        </p>
      ) : null}
      {shown.map((group) => (
        // The everyday pages lead with no label, as the design has them.
        <PageSection key={group.title ?? ""} title={group.title ?? undefined}>
          <PageRows>
            {group.items.map(({ item }, index) => (
              <Fragment key={item.title}>
                <Item
                  data-pref={keyOf(item)}
                  render={(props) =>
                    "to" in item ? (
                      <Link to={item.to} {...props} />
                    ) : (
                      <Link {...item.linkOptions} {...props} />
                    )
                  }
                  size="sm"
                >
                  <ItemMedia variant="icon">
                    <item.icon />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{item.title}</ItemTitle>
                  </ItemContent>
                  {counts[keyOf(item)] ? (
                    <span className="settings-suffix" data-slot="row-count">
                      {counts[keyOf(item)]}
                    </span>
                  ) : null}
                  <IconChevronRight className="icon-chevron-right" />
                </Item>
                {index !== group.items.length - 1 && <Separator />}
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ))}
    </>
  );
}
