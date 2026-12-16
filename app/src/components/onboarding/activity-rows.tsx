import { IconCheck } from "@/components/icons";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { ProviderTile } from "@/components/settings/ai-connection-chooser";
import { providerById } from "@/lib/ai-connection/providers";
import type { ActivityRow } from "@/lib/onboarding/activity";

export function ActivityRows({ rows }: { rows: readonly ActivityRow[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {rows.map(({ id, label, detail, logo, provider }) => (
        <li className="flex items-center gap-3 text-sm" key={id}>
          {provider ? (
            <ProviderTile plain provider={providerById(provider)} />
          ) : logo ? (
            <PluginLogo logo={logo} name={label} />
          ) : (
            <span
              aria-hidden
              className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"
            >
              <IconCheck className="size-4" />
            </span>
          )}
          <span>
            <span className="font-medium">{label}</span>
            {detail && (
              <span className="text-muted-foreground"> · {detail}</span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
