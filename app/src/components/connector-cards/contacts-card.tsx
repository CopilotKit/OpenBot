import type { ContactItem } from "@openbot/shared/connector-results";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { CardRow, CardRows, ConnectorCardFrame, Details, keyed } from "./parts";

/** People as a CRM or an address book lists them: name, role and company, and how to reach them. */
export function ContactsCard({
  appId,
  appName,
  items,
  changed,
}: {
  appId: string;
  appName: string;
  items: readonly ContactItem[];
  changed: boolean;
}) {
  return (
    <ConnectorCardFrame
      appId={appId}
      appName={appName}
      changed={changed}
      title={`${items.length} ${items.length === 1 ? "contact" : "contacts"}`}
    >
      <CardRows>
        {keyed(items).map(([key, contact]) => (
          <CardRow
            className="items-center"
            href={contact.link}
            key={key}
            name={contact.name}
          >
            <Avatar size="sm">
              <AvatarFallback>{initials(contact.name)}</AvatarFallback>
            </Avatar>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">
                {contact.name}
              </span>
              {/* Who they are, then how to reach them, each on a line of its own, so a long title
                  never hides the address. */}
              <Details
                parts={[
                  [contact.role, contact.company].filter(Boolean).join(", "),
                ]}
              />
              <Details parts={[contact.email, contact.phone]} />
            </span>
          </CardRow>
        ))}
      </CardRows>
    </ConnectorCardFrame>
  );
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");
}
