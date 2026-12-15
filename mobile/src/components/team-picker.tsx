import { type ReactNode, useState } from "react";
import { View } from "react-native";
import type { Team } from "../api/generated/model";
import { teamsFound } from "../teams";
import { useLoadPages } from "../use-load-pages";
import { useSettled } from "../use-settled";
import { LoadMore } from "./load-more";
import { Notice } from "./notice";
import { Row, Rows } from "./rows";
import { SearchField } from "./search-field";
import { Text } from "./text";

/** How long the typing settles before the teams are searched. */
const SETTLE_MS = 250;

/**
 * Find one of the organization's teams: a search field over its teams, the first 50 (or the first 50 matches), and
 * more as the person asks. However many teams there are, only what the person asks for is read and drawn. Each
 * team's row ends with `trailing` (a switch), or is pressed to pick it (`onPick`). Teams in `leftOut` aren't offered.
 */
export function TeamPicker({
  enabled,
  leftOut,
  trailing,
  onPick,
  disabled,
}: {
  enabled: boolean;
  leftOut?: ReadonlySet<string>;
  trailing?: (team: Team) => ReactNode;
  onPick?: (team: Team) => void;
  disabled?: boolean;
}) {
  const [typed, setTyped] = useState("");
  const search = useSettled(typed, SETTLE_MS);
  const teams = useLoadPages(teamsFound(search), enabled);
  const offered = (teams.data ?? []).filter((team) => !leftOut?.has(team.id));
  return (
    <View className="gap-2">
      <SearchField
        value={typed}
        onChangeText={setTyped}
        placeholder="Find a team"
      />
      <Notice message={teams.error} />
      {teams.data && offered.length === 0 && !teams.more ? (
        <Text tone="muted" className="px-1 text-sm">
          {search.trim()
            ? `No team has “${search.trim()}” in its name.`
            : "There are no teams yet. An admin creates them on the Teams page."}
        </Text>
      ) : null}
      {offered.length ? (
        <Rows iconless>
          {offered.map((team) => (
            <Row
              key={team.id}
              title={team.name}
              trailing={trailing?.(team)}
              chevron={false}
              onPress={onPick && !disabled ? () => onPick(team) : undefined}
            />
          ))}
        </Rows>
      ) : null}
      <LoadMore
        more={teams.more}
        loading={teams.loadingMore}
        onPress={() => void teams.loadMore()}
      />
    </View>
  );
}
