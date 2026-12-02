import { RECORDER_COLLECTS } from "@openbot/shared/recorder-disclosure";
import { Fragment } from "react";
import { PageRows } from "@/components/layout/page-parts";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";

/**
 * What a recording holds, one read-only row each (@openbot/shared/recorder-disclosure). Drawn by OpenBot's Settings,
 * Browsers before the first Connect and by the Recorder's own setup page (the extension builds with this app's
 * components), so the person reads the same list in both before anything is collected.
 */
export function RecorderCollectsRows() {
  return (
    <PageRows>
      {RECORDER_COLLECTS.map(({ kind, title, description }, index) => {
        return (
          <Fragment key={kind}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm">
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
