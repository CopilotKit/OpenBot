import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import type {
  AdminEntry,
  AdminSection,
} from "@/components/admin/admin-sections";
import { IconChevronRight, IconSearch } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-parts";
import {
  Item,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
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
    keys: ["computers", "setup", "usage", "learning", "support-access"],
  },
  { title: "Organization", keys: ["credentials", "people", "teams"] },
];

/** A page's key: the last part of its address ("/admin/people" is "people"). */
function keyOf(entry: AdminEntry): string {
  const to = (entry.linkOptions as { to?: string }).to ?? "";
  return to.split("/").filter(Boolean).pop() ?? to;
}

/**
 * ADMIN SETTINGS' LIST in the new design: a search over every page, then the pages in the design's
 * groups, each a row with its glyph and a chevron, a hairline between rows. The search keeps a row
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
  const entries = sections.flatMap((section) =>
    section.items.map((item) => ({ item, from: section.title })),
  );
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
      <div data-slot="page-search">
        <IconSearch />
        <input
          aria-label="Search admin settings"
          autoComplete="off"
          id="admin-search"
          onChange={(event) => setFilter(event.target.value)}
          placeholder={
            organizationName
              ? `Search settings for ${organizationName}`
              : "Search settings"
          }
          spellCheck={false}
          type="search"
          value={filter}
        />
      </div>
      {shown.length === 0 ? (
        <p data-slot="page-intro" role="status">
          No matching settings.
        </p>
      ) : null}
      {shown.map((group) => {
        const rows = (
          <PageRows>
            {group.items.map(({ item }, index) => (
              <Fragment key={item.title}>
                <Item
                  data-pref={keyOf(item)}
                  render={(props) => <Link {...item.linkOptions} {...props} />}
                  size="sm"
                >
                  <ItemMedia variant="icon">
                    <item.icon />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{item.title}</ItemTitle>
                  </ItemContent>
                  <IconChevronRight className="icon-chevron-right" />
                </Item>
                {index !== group.items.length - 1 && <Separator />}
              </Fragment>
            ))}
          </PageRows>
        );
        return group.title ? (
          <PageSection key={group.title} title={group.title}>
            {rows}
          </PageSection>
        ) : (
          <section data-slot="page-section" key="first">
            {rows}
          </section>
        );
      })}
    </>
  );
}
