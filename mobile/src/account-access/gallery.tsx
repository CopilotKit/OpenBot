import { View } from "react-native";
import type { ApiKey, Session } from "../api/generated/model";
import { Text } from "../components";
import {
  IconDeviceDesktop,
  IconDeviceMobile,
  IconDevices,
  IconExternalLink,
  IconKey,
  IconLock,
  IconPlus,
  IconShieldKey,
} from "../icons";
import {
  apiKeyDescription,
  keyName,
  sessionDescription,
  sessionDevice,
  WEB_PATHS,
} from "./model";
import { AccessRow, AccessRows, BrowserHandoff } from "./rows";

const NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

/** Sample sign-ins: this phone, a Mac's Chrome, and a Windows browser left signed in. */
const SESSIONS: Session[] = [
  {
    id: "s_phone",
    createdAt: ago(240),
    lastActiveAt: ago(0),
    expiresAt: ago(-480),
    ipAddress: null,
    userAgent: "OpenBot/1.5.0 (iPhone; iOS 26.1)",
    current: true,
  },
  {
    id: "s_mac",
    createdAt: ago(600),
    lastActiveAt: ago(3),
    expiresAt: ago(-400),
    ipAddress: "203.0.113.24",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
    current: false,
  },
  {
    id: "s_windows",
    createdAt: ago(900),
    lastActiveAt: ago(80),
    expiresAt: ago(-100),
    ipAddress: null,
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36 Edg/138.0.0.0",
    current: false,
  },
];

/** A sample key: its start, never a key. */
const API_KEY: ApiKey = {
  id: "k_nightly",
  name: "Nightly report",
  start: "ob_7Qx",
  createdAt: ago(300),
  expiresAt: null,
  lastUsedAt: ago(9),
};

/** A label over each state, so the lead can find it in a screenshot. */
function Caption({ label }: { label: string }) {
  return (
    <Text tone="muted" className="px-[21px] pt-4 pb-1 text-[12px]">
      {label}
    </Text>
  );
}

/**
 * Account access in the states the design draws, for the development gallery: its three rows with their counts, Where
 * you're signed in with this phone and two others, API keys with a key and Create key, and the browser handoff a phone
 * gets where the API keeps a list to OpenBot in a browser.
 */
export function AccountAccessGallery() {
  return (
    <View className="-mx-4">
      <Caption label="Account (new design): its row" />
      <AccessRows>
        {[
          <AccessRow
            key="row"
            icon={IconShieldKey}
            title="Account access"
            onPress={() => {}}
          />,
        ]}
      </AccessRows>
      <Caption label="Account access" />
      <AccessRows>
        {[
          <AccessRow
            key="vault"
            icon={IconLock}
            title="Vault"
            value="0 logins"
            onPress={() => {}}
          />,
          <AccessRow
            key="sessions"
            icon={IconDeviceDesktop}
            title="Where you're signed in"
            value="3"
            onPress={() => {}}
          />,
          <AccessRow
            key="keys"
            icon={IconShieldKey}
            title="API keys"
            value="0"
            onPress={() => {}}
          />,
        ]}
      </AccessRows>
      <Caption label="Where you're signed in" />
      <AccessRows>
        {SESSIONS.map((one) => {
          const device = sessionDevice(one.userAgent);
          const icon =
            device.kind === "phone"
              ? IconDeviceMobile
              : device.kind === "computer"
                ? IconDeviceDesktop
                : IconDevices;
          return (
            <AccessRow
              key={one.id}
              icon={icon}
              title={device.name}
              description={sessionDescription(one)}
              value={one.current ? "This device" : "Sign out"}
              chevron={false}
              {...(one.current ? {} : { onPress: () => {} })}
            />
          );
        })}
      </AccessRows>
      <View className="pt-[22px]">
        <AccessRow
          title="Sign out of all other devices"
          tone="danger"
          chevron={false}
          onPress={() => {}}
        />
      </View>
      <Caption label="API keys" />
      <AccessRows>
        {[
          <AccessRow
            key="key"
            icon={IconKey}
            title={keyName(API_KEY)}
            description={apiKeyDescription(API_KEY)}
            value="Revoke"
            chevron={false}
            onPress={() => {}}
          />,
          <AccessRow
            key="create"
            icon={IconPlus}
            title="Create key"
            description="Create API keys from OpenBot in your browser."
            endIcon={IconExternalLink}
            onPress={() => {}}
          />,
        ]}
      </AccessRows>
      <Caption label="Kept to a browser by this OpenBot" />
      <View className="min-h-80">
        <BrowserHandoff
          icon={IconDevices}
          title="See this in your browser"
          description="See where you're signed in from OpenBot in your browser."
          path={WEB_PATHS.sessions}
        />
      </View>
    </View>
  );
}
