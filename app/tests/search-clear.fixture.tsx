import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { IconSearch } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { InputGroupAddon } from "@/components/ui/input-group";
import { SearchInput } from "@/components/ui/search-input";

/**
 * The search boxes for search-clear-browser.test.tsx to load in a real browser: each way a screen
 * draws one, from the app's own primitives. A list narrowed by a search box with its icon, as the
 * sidebar's Bots are; one with nothing typed into React's state, only into the field; one in a
 * dialog, as the pickers in dialogs are; and a picker's search, as a combobox draws it.
 */
const BOTS = ["Ada", "Atlas", "Bramble", "Clio", "Dot", "Echo"];

function Narrowed() {
  const [search, setSearch] = useState("");
  const shown = BOTS.filter((bot) =>
    bot.toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <section aria-label="Bots" className="flex w-72 flex-col gap-2">
      <SearchInput
        aria-label="Search Bots"
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Search Bots…"
        value={search}
      >
        <InputGroupAddon>
          <IconSearch />
        </InputGroupAddon>
      </SearchInput>
      <ul aria-label="Bots shown" className="text-sm">
        {shown.map((bot) => (
          <li key={bot}>{bot}</li>
        ))}
      </ul>
    </section>
  );
}

function InDialog() {
  const [search, setSearch] = useState("");
  return (
    <Dialog>
      <DialogTrigger className="text-sm underline">Choose a Bot</DialogTrigger>
      <DialogContent>
        <DialogTitle>Choose a Bot</DialogTitle>
        <SearchInput
          aria-label="Search the Bots to choose"
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search by name"
          value={search}
        />
      </DialogContent>
    </Dialog>
  );
}

/** A picker as the app's are: a button that opens it, and the search at the top of its list. */
function Picker() {
  return (
    <Combobox items={BOTS}>
      <ComboboxPrimitive.Trigger
        nativeButton
        render={<Button className="w-72" type="button" variant="outline" />}
      >
        Pick a Bot
      </ComboboxPrimitive.Trigger>
      <ComboboxContent>
        <ComboboxInput
          aria-label="Search the picker"
          className="w-auto"
          placeholder="Search Bots"
          search
          showTrigger={false}
        />
        <ComboboxEmpty>No Bot matches.</ComboboxEmpty>
        <ComboboxList>
          {(bot: string) => (
            <ComboboxItem key={bot} value={bot}>
              {bot}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

function Screen() {
  return (
    <main className="flex min-h-svh flex-col gap-6 bg-background p-6 text-foreground">
      <Narrowed />
      <SearchInput
        aria-label="Search notes"
        className="w-72"
        defaultValue=""
        placeholder="Search notes"
      />
      <InDialog />
      <Picker />
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Screen />);
