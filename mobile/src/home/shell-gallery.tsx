import type { ComponentType, ReactNode } from "react";
import { useState } from "react";
import { View } from "react-native";
import { useUniwind } from "uniwind";
import {
  AccountHeading,
  AccountPerson,
  AccountRow,
} from "../account/account-list";
import { botFinish, finishPaint } from "../bot-finish";
import { fieldOpacity, fieldTint } from "../home";
import {
  IconBell,
  IconBook,
  IconBrain,
  IconBug,
  IconBuilding,
  IconChecks,
  IconClock,
  IconHierarchy2,
  IconLogout,
  IconPlug,
  IconSettings,
  IconSparkles,
  IconTrash,
} from "../icons";
import { HomeBoxDraft, HomeBoxTools } from "./home-box-tools";
import { type HomeChoice, HomeComposer } from "./home-composer";
import { HomeField } from "./home-field";

/** Sample Bots, with the finishes the design's own phone Home and Bots captures show. */
const CHOICES: (HomeChoice & { finish: string })[] = [
  { id: "g1", name: "Growth Analyst", seed: "demo-growth-301", finish: "red" },
  { id: "g2", name: "Sales", seed: "demo-sales-1", finish: "sky" },
  { id: "g3", name: "Engineering", seed: "demo-eng-7", finish: "lilac" },
  { id: "g4", name: "Campaign Manager", seed: "demo-camp-2", finish: "orange" },
];

type PartProps = { only?: string; title: string; children: ReactNode };

/** Home's +, @ and microphone for a sample box, @ listing the Bots other than the picked one. */
function homeTools(picked: string, disabled = false) {
  return (
    <HomeBoxTools
      onAttach={() => {}}
      tag={{
        bots: CHOICES.filter((one) => one.id !== picked),
        onTag: () => {},
      }}
      // Drawn as the design draws it; Home offers it only where the phone takes a spoken message.
      onSpeak={() => {}}
      disabled={disabled}
    />
  );
}

/**
 * The new design's shell for the development gallery (app/gallery.tsx): Home's message box in its states (empty, with
 * something to send, sending, no Bot to send to) over its field of dots, in each finish the design's captures show, and
 * Account's rows. Drawn with the gallery's own `Part`, so `?only=` finds them.
 */
export function ShellGallery({
  only,
  Part,
}: {
  only?: string;
  Part: ComponentType<PartProps>;
}) {
  const { theme } = useUniwind();
  const scheme = theme === "dark" ? "dark" : "light";
  const [draft, setDraft] = useState("");
  const [picked, setPicked] = useState("g1");
  const choice = CHOICES.find((one) => one.id === picked) ?? CHOICES[0];
  const paintOf = (one: (typeof CHOICES)[number]) =>
    finishPaint(botFinish(one.seed, one.finish).finish, scheme);
  return (
    <>
      <Part only={only} title="Home">
        <View className="h-[400px] items-center justify-center">
          {choice ? (
            <View className="absolute">
              <HomeField
                size={354}
                tint={fieldTint(paintOf(choice), scheme)}
                opacity={fieldOpacity(scheme)}
              />
            </View>
          ) : null}
          <View className="w-full">
            <HomeComposer
              value={draft}
              onChangeText={setDraft}
              onSend={() => setDraft("")}
              choices={CHOICES}
              picked={choice ?? null}
              onPick={setPicked}
              paint={choice ? paintOf(choice) : null}
              tools={homeTools(picked)}
            />
          </View>
        </View>
      </Part>
      <Part only={only} title="Home message box">
        <View className="gap-3">
          {CHOICES.map((one) => (
            <HomeComposer
              key={one.id}
              value={one.id === "g2" ? "Draft the renewal note for Acme" : ""}
              onChangeText={() => {}}
              onSend={() => {}}
              choices={CHOICES}
              picked={one}
              onPick={() => {}}
              paint={paintOf(one)}
              sending={one.id === "g4"}
              // The design draws +, @ and the microphone between the Bot and Send (src/home/home-box-tools.tsx).
              tools={homeTools(one.id, one.id === "g4")}
            />
          ))}
          {/* With a Bot tagged and a file picked: the main chat's line says what Send will do. */}
          {CHOICES[0] ? (
            <HomeComposer
              value="Plan the Q3 launch together"
              onChangeText={() => {}}
              onSend={() => {}}
              choices={CHOICES}
              picked={CHOICES[0]}
              onPick={() => {}}
              paint={paintOf(CHOICES[0])}
              tools={homeTools("g1")}
              draft={
                <HomeBoxDraft
                  scope={{ action: "new-subthread", botIds: ["g2", "g3"] }}
                  bots={new Map(CHOICES.map((one) => [one.id, one]))}
                  tagged={CHOICES.slice(1, 3)}
                  onUntag={() => {}}
                  files={[
                    {
                      key: "f1",
                      name: "Q3 plan.pdf",
                      image: false,
                      uploading: false,
                    },
                  ]}
                  onRemoveFile={() => {}}
                />
              }
            />
          ) : null}
          {/* Sending: the file not held yet is on its way up. */}
          {CHOICES[1] ? (
            <HomeComposer
              value="Summarise this"
              onChangeText={() => {}}
              onSend={() => {}}
              choices={CHOICES}
              picked={CHOICES[1]}
              onPick={() => {}}
              paint={paintOf(CHOICES[1])}
              sending
              tools={homeTools("g2", true)}
              draft={
                <HomeBoxDraft
                  scope={null}
                  bots={new Map()}
                  tagged={[]}
                  onUntag={() => {}}
                  files={[
                    {
                      key: "f2",
                      name: "Pipeline.xlsx",
                      image: false,
                      uploading: true,
                    },
                  ]}
                />
              }
            />
          ) : null}
          {/* A server without main chats: + only, as Home's send there carries files but no tags. */}
          {CHOICES[2] ? (
            <HomeComposer
              value=""
              onChangeText={() => {}}
              onSend={() => {}}
              choices={CHOICES}
              picked={CHOICES[2]}
              onPick={() => {}}
              paint={paintOf(CHOICES[2])}
              tools={<HomeBoxTools onAttach={() => {}} />}
            />
          ) : null}
          <HomeComposer
            value=""
            onChangeText={() => {}}
            onSend={() => {}}
            choices={[]}
            picked={null}
            onPick={() => {}}
            paint={null}
            disabled
          />
        </View>
      </Part>
      <Part only={only} title="Account rows">
        <View className="-mx-4">
          <AccountPerson
            name="Mike Ryan"
            email="mike@example.com"
            onPress={() => {}}
          />
          <AccountHeading title="Preferences" />
          <AccountRow icon={IconSettings} title="General" onPress={() => {}} />
          <AccountRow
            icon={IconBell}
            title="Notifications"
            onPress={() => {}}
          />
          <AccountRow
            icon={IconHierarchy2}
            title="Chief of Staff"
            value="Set up"
            onPress={() => {}}
          />
          <AccountHeading title="Your Bots" />
          <AccountRow
            icon={IconSparkles}
            title="AI providers"
            onPress={() => {}}
          />
          <AccountRow icon={IconChecks} title="Approvals" onPress={() => {}} />
          <AccountRow icon={IconClock} title="Routines" onPress={() => {}} />
          <AccountRow icon={IconBrain} title="Memory" onPress={() => {}} />
          <AccountRow icon={IconBook} title="Skills" onPress={() => {}} />
          <AccountRow icon={IconPlug} title="Connectors" onPress={() => {}} />
          <AccountHeading title="Northstar" />
          <AccountRow
            icon={IconBuilding}
            title="Organizations"
            value="Northstar"
            onPress={() => {}}
          />
          <View className="pt-[22px]">
            <AccountRow
              icon={IconBug}
              title="Report a problem"
              value="Share this app's details with your report"
              chevron={false}
              onPress={() => {}}
            />
            <AccountRow
              icon={IconLogout}
              title="Sign out"
              tone="danger"
              chevron={false}
              onPress={() => {}}
            />
            <AccountRow
              icon={IconTrash}
              title="Delete account"
              tone="danger"
              onPress={() => {}}
            />
          </View>
        </View>
      </Part>
    </>
  );
}
