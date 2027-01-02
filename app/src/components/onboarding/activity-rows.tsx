import { motion, useReducedMotionConfig } from "motion/react";
import { IconCheck } from "@/components/icons";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { ProviderTile } from "@/components/settings/ai-connection-chooser";
import { providerById } from "@/lib/ai-connection/providers";
import type { ActivityRow } from "@/lib/onboarding/activity";

export function ActivityRows({
  rows,
  revealEntries = false,
}: {
  rows: readonly ActivityRow[];
  revealEntries?: boolean;
}) {
  const reduced = useReducedMotionConfig();
  const Item = revealEntries && !reduced ? motion.li : "li";
  return (
    <ul className="flex flex-col gap-3">
      {rows.map(({ id, label, detail, logo, provider, sidebarName }, index) => (
        <Item
          className="flex items-center gap-3 text-sm"
          key={id}
          {...(Item === motion.li
            ? {
                initial: { opacity: 0, y: 4 },
                animate: { opacity: 1, y: 0 },
                transition: {
                  duration: 0.3,
                  delay: Math.min(index, 5) * 0.05,
                  ease: "easeOut" as const,
                },
              }
            : {})}
        >
          {provider ? (
            <ProviderTile plain provider={providerById(provider)} />
          ) : logo ? (
            <PluginLogo
              appId={
                id.startsWith("app:") ? id.slice("app:".length) : undefined
              }
              logo={logo}
              name={sidebarName ?? label}
            />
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
        </Item>
      ))}
    </ul>
  );
}
