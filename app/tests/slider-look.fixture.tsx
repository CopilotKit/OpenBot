import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Slider } from "@/components/ui/slider";

/**
 * The Slider, as a page of its own for slider-look.test.tsx to bundle and load in a browser: the
 * default look (a range) and the `steps` look (a few stops), each on the panel and on a popover, as
 * the model picker puts it, and a disabled one.
 */

const SIZES = ["Extra small", "Small", "Medium", "Large", "Extra large"];

function Steps({ label }: { label: string }) {
  const [value, setValue] = useState(2);
  return (
    <Slider
      aria-label={label}
      getAriaValueText={(_, stop) => SIZES[stop] ?? ""}
      max={SIZES.length - 1}
      min={0}
      onValueChange={(next) => setValue(next as number)}
      step={1}
      value={value}
      variant="steps"
    />
  );
}

function Sliders({ on }: { on: string }) {
  return (
    <div className="flex flex-col gap-6">
      <Slider aria-label={`Volume, ${on}`} defaultValue={[40]} />
      <Steps label={`Size, ${on}`} />
      <Slider aria-label={`Off, ${on}`} defaultValue={[60]} disabled />
      <Slider
        aria-label={`Off steps, ${on}`}
        defaultValue={[1]}
        disabled
        max={4}
        variant="steps"
      />
    </div>
  );
}

function Page() {
  return (
    <div className="flex min-h-svh flex-col gap-8 bg-background p-4 text-foreground">
      <section className="flex flex-col gap-3" data-surface="panel">
        <h2 className="font-medium text-sm">On the panel</h2>
        <Sliders on="panel" />
      </section>
      <section
        className="flex w-80 max-w-full flex-col gap-3 rounded-xl border bg-popover p-3 text-popover-foreground shadow-lg"
        data-surface="popover"
      >
        <h2 className="font-medium text-sm">On a popover</h2>
        <Sliders on="popover" />
      </section>
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Page />);
