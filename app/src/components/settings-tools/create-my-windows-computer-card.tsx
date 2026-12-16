import { IconDeviceDesktop } from "@/components/icons";
import type { SettingsToolCardProps } from "./registry";
import { openScreen } from "./screen-link";
import { SettingsChangeCard, settingsChangeOf } from "./settings-change-card";

/**
 * `create_my_windows_computer`, drawn: the person asked a Bot to create their own Windows computer, where the
 * organization lets people make their own, and approved it. The rows are the server's (`changes`), the same rows the
 * approval card showed while it waited. Once it ran, the computer is being created, which takes a few minutes: the
 * badge says so, and the card opens the Windows computer page, which shows it start. Live and after a reload it is
 * drawn from the same output.
 */

type CreateMyWindowsComputerOutput = {
  /** Where the computer is now, as the server's machine says it: `creating` once it ran. */
  state?: unknown;
  screen?: { label?: unknown; path?: unknown };
};

const TITLE = "Create your Windows computer";

export function CreateMyWindowsComputerCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const read = (output ?? {}) as CreateMyWindowsComputerOutput;
  const screen =
    typeof read.screen?.path === "string" &&
    typeof read.screen.label === "string"
      ? { to: read.screen.path, label: openScreen(read.screen.label) }
      : null;
  return (
    <SettingsChangeCard
      change={settingsChangeOf(output)}
      icon={IconDeviceDesktop}
      state={state}
      stateLabels={{
        running: "Creating",
        done: read.state === "creating" ? "Being created" : "Created",
        refused: "Not created",
      }}
      title={TITLE}
      {...(reason ? { reason } : {})}
      {...(state === "done" && screen ? { link: screen } : {})}
    />
  );
}
