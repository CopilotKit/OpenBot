import { createRoot } from "react-dom/client";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/**
 * A select drawn as the Bot page's Notifications control draws it, near the bottom of the window,
 * as a page of its own for select-scrolls-layout.test.tsx to bundle and load in a browser. `?room=`
 * is how many pixels are left under the control: at 200% zoom on a laptop, the Bot page's
 * Notifications row sits that close to the window's bottom edge.
 *
 * `?align=trigger` draws the list over the control instead (`alignItemWithTrigger`, the default),
 * the other way a select opens.
 */
const params = new URLSearchParams(location.search);
const room = Number(params.get("room") ?? 80);
const overTrigger = params.get("align") === "trigger";

const LABELS = {
  everything: "Everything",
  "needs-me": "Only when it needs me",
  nothing: "Nothing",
};

function Page() {
  return (
    <div
      className="flex h-screen flex-col justify-end p-4"
      style={{ paddingBottom: room }}
    >
      <div className="flex justify-end">
        <Select
          items={LABELS}
          defaultValue="everything"
          onValueChange={(value) => {
            document.body.dataset.chosen = String(value);
          }}
        >
          <SelectTrigger aria-label="Notifications">
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            {...(overTrigger
              ? {}
              : {
                  align: "end" as const,
                  alignItemWithTrigger: false,
                  className: "w-max min-w-(--anchor-width)",
                })}
          >
            {Object.entries(LABELS).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Page />);
