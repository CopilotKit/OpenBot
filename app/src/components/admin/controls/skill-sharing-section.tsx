import { PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { ControlsSection } from "./controls-section";

/** Admin, Automatic learning: whether people may open their recorded Skills to every Bot. */
export function SkillSharingSection() {
  return (
    <ControlsSection
      description="Each person's recordings teach skills in their own Learning space, and those skills reach the Bots that person uses. A shared skill puts its person's recorded and narrated text in front of everybody's Bots."
      title="Sharing"
    >
      {({ data, setSetting, savingSetting }) => (
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>Skill sharing</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {data.settings.skillSharing
                  ? "People may open their skills to every Bot on the Skills page."
                  : "Off. Each person's skills reach only the Bots they use, even skills they opened before."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label="Skill sharing"
                checked={data.settings.skillSharing}
                disabled={savingSetting("skillSharing")}
                onCheckedChange={(checked) =>
                  setSetting("skillSharing", checked)
                }
              />
            </ItemActions>
          </Item>
        </PageRows>
      )}
    </ControlsSection>
  );
}
