import { QueryClientProvider } from "@tanstack/react-query";
import { useId } from "react";
import { createRoot } from "react-dom/client";
import { BotAllowedModels } from "@/components/bot-admin/allowed-models";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

setCurrentOrganization("default");

/**
 * Every way a screen labels a radio, a checkbox or a switch, with the primitives as they are, for
 * control-names-browser.test.ts to load in a real browser and read each control's accessible name.
 * A control is named by a label that points at it (`htmlFor`), by a label around it, by a label
 * around it that also points at it, or by `aria-label`. Then Allowed models (Bot admin), a screen
 * drawn with the third, its saved choice answered by the test (control-names-browser.test.ts).
 */

function Patterns() {
  const id = useId();
  return (
    <main data-patterns="">
      {/* A label beside the control, pointing at it. */}
      <section data-case="Beside">
        <RadioGroup aria-label="Beside radios" defaultValue="a">
          <div>
            <RadioGroupItem id={`${id}-ra`} value="a" />
            <Label htmlFor={`${id}-ra`}>Radio beside</Label>
          </div>
        </RadioGroup>
        <div>
          <Checkbox id={`${id}-c`} />
          <Label htmlFor={`${id}-c`}>Checkbox beside</Label>
        </div>
        <div>
          <Switch id={`${id}-s`} />
          <Label htmlFor={`${id}-s`}>Switch beside</Label>
        </div>
      </section>
      {/* A label around the control. */}
      <section data-case="Around">
        <RadioGroup aria-label="Around radios" defaultValue="a">
          <Label>
            <RadioGroupItem value="a" />
            Radio around
          </Label>
        </RadioGroup>
        <Label>
          <Checkbox />
          Checkbox around
        </Label>
        <Label>
          <Switch />
          Switch around
        </Label>
      </section>
      {/* shadcn's choice card: a label around a Field, pointing at the control inside it. */}
      <section data-case="Card">
        <RadioGroup aria-label="Card radios" defaultValue="a">
          <FieldLabel htmlFor={`${id}-card-r`}>
            <Field orientation="horizontal">
              <RadioGroupItem id={`${id}-card-r`} value="a" />
              <FieldContent>
                <FieldTitle>Radio card</FieldTitle>
                <FieldDescription>Its line.</FieldDescription>
              </FieldContent>
            </Field>
          </FieldLabel>
        </RadioGroup>
        <FieldLabel htmlFor={`${id}-card-c`}>
          <Field orientation="horizontal">
            <Checkbox id={`${id}-card-c`} />
            <FieldContent>
              <FieldTitle>Checkbox card</FieldTitle>
            </FieldContent>
          </Field>
        </FieldLabel>
        <FieldLabel htmlFor={`${id}-card-s`}>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldTitle>Switch card</FieldTitle>
            </FieldContent>
            <Switch id={`${id}-card-s`} />
          </Field>
        </FieldLabel>
      </section>
      {/* Named by aria-label. */}
      <section data-case="Named">
        <Checkbox aria-label="Checkbox named" />
        <Switch aria-label="Switch named" />
      </section>
      <section data-case="Allowed models">
        <BotAllowedModels botId="growth" />
      </section>
    </main>
  );
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <Patterns />
    </QueryClientProvider>,
  );
