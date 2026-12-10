import {
  RECORDER_COLLECTS,
  type RecorderCollectedKind,
} from "@openbot/shared/recorder-disclosure";
import { Fragment } from "react";
import {
  type Icon,
  IconAiChat,
  IconDatabase,
  IconEyeOff,
  IconMicrophone,
  IconPointer,
  IconShieldLock,
} from "@/components/icons";
import { PageRows } from "@/components/layout/page-parts";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";

/** Each kind's mark on its row's tile, as the design draws the list. */
const KIND_ICON: Record<RecorderCollectedKind, Icon> = {
  steps: IconPointer,
  saves: IconDatabase,
  assistants: IconAiChat,
  narration: IconMicrophone,
  masking: IconShieldLock,
  sites: IconEyeOff,
};

/**
 * What a recording holds, one read-only row each (@openbot/shared/recorder-disclosure). Drawn by OpenBot's Settings,
 * Browsers before the first Connect and by the Recorder's own setup page (the extension builds with this app's
 * components), so the person reads the same list in both before anything is collected.
 */
export function RecorderCollectsRows() {
  return (
    <PageRows>
      {RECORDER_COLLECTS.map(({ kind, title, description }, index) => {
        const Glyph = KIND_ICON[kind];
        return (
          <Fragment key={kind}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm">
              <ItemMedia variant="icon">
                <Glyph />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{title}</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {description}
                </ItemDescription>
              </ItemContent>
            </Item>
          </Fragment>
        );
      })}
    </PageRows>
  );
}
