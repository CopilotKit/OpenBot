import { createRoot } from "react-dom/client";
import { PresenceAvatars } from "@/components/artifacts/presence/presence-avatars";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * People's pictures as OpenBot draws them, for avatar-fallback-browser.test.tsx: the artifact
 * viewer's header, with who else has it open, and a list of people, as a team's page lists them.
 * Each person's picture is one the test's browser answers: one that loads, one that's gone (404),
 * and somebody with no picture at all.
 */
const PICTURES = "https://pictures.test";
const PEOPLE = [
  {
    personId: "u-ok",
    name: "Olga Kim",
    email: "olga@example.test",
    image: `${PICTURES}/olga.png`,
  },
  {
    personId: "u-gone",
    name: "Gus Nolan",
    email: "gus@example.test",
    image: `${PICTURES}/gone.png`,
  },
  {
    personId: "u-none",
    name: "Nia Ode",
    email: "nia@example.test",
    image: null,
  },
];

function Screen() {
  return (
    <TooltipProvider>
      <main className="mx-auto flex max-w-xl flex-col gap-6 bg-background p-6 text-foreground">
        <header className="flex items-center justify-between border-border border-b pb-3">
          <h1 className="font-medium text-sm">Quarterly plan</h1>
          <PresenceAvatars
            viewers={[
              ...PEOPLE.map((person, index) => ({
                ...person,
                since: `2026-12-16T09:0${index}:00.000Z`,
                isMe: false,
              })),
              {
                personId: "u-me",
                name: "Sam Lee",
                image: null,
                since: "2026-12-16T09:05:00.000Z",
                isMe: true,
              },
            ]}
          />
        </header>
        <section aria-label="People">
          <ul className="flex flex-col gap-2">
            {PEOPLE.map((person) => (
              <li key={person.personId}>
                <Item size="sm" variant="muted">
                  <ItemMedia>
                    <PersonAvatar person={person} />
                  </ItemMedia>
                  <ItemContent className="min-w-0">
                    <ItemTitle>{person.name}</ItemTitle>
                    <ItemDescription>{person.email}</ItemDescription>
                  </ItemContent>
                </Item>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </TooltipProvider>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Screen />);
