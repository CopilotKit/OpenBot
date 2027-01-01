import type { MenuAction } from "@expo/ui/community/menu";
import {
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useColorScheme, View } from "react-native";
import {
  GestureDetector,
  type NativeGesture,
  useNativeGesture,
  usePanGesture,
} from "react-native-gesture-handler";
import Animated, {
  Easing,
  measure,
  type SharedValue,
  scrollTo,
  useAnimatedRef,
  useAnimatedStyle,
  useFrameCallback,
  useReducedMotion,
  useScrollOffset,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useCSSVariable } from "uniwind";
import type { BotGroup } from "../api/generated/model";
import { finishOf, finishPaint } from "../bot-finish";
import { Refresh } from "../components";
import { BotRow, GripGlyph, type RowBot } from "./bot-row";
import {
  AIM_STICKINESS,
  clamp,
  gapAt,
  gapShift,
  LIFT_TOUCH,
  PREVIEW_DELAY_MS,
  type RailHit,
  type RailSlot,
  railEdgeScroll,
  railLocate,
  railSettleDuration,
  SETTLE_SPRING,
  SWALLOW_TAP_MS,
  settleShift,
  slot,
  type UnitSlot,
  unitShift,
  unitTarget,
} from "./drag-maths";
import { type GroupChoice, GroupHeading } from "./group-heading";
import { type OrderRow, type RailDrop, TOP, type TopUnit } from "./rail-order";
import { AFTER_GROUP, GUTTER, LIST_TOP, RULE_INSET } from "./row-geometry";

/**
 * The Bots tab's list in the new design: the person's Bots in their own order, with their groups, and the grips that
 * reorder them (the handoff's gesture contract). A Bot's grip sorts it at the first touch that moves: the row lifts,
 * only its orb showing; the rows near where it would land part to leave one gap, after the finger rests on a place
 * for a moment; a group heading it is held over lights and takes it in; below the last row a Bot leaves its group.
 * A group's grip moves the whole group among the top-level places. Letting go uses the place under the finger at once,
 * the row settles there, and the move is made once. Near the list's top or bottom edge it scrolls.
 *
 * It runs with the finger, on the UI thread: the rows' boxes are measured once when a drag lifts, and each frame moves
 * transforms only. With reduced motion on, rows move without animating.
 */

/** What a row is, for the hit test: its Bot or its group, its section, its top-level place. */
type RowMeta = {
  bot?: string;
  group?: string;
  /** The section it sits in, by the web rail's names: a group's id, or "other" for the top level. */
  section: string;
  unit: number;
};

/** A top-level place, for a group's drop. */
type UnitMeta = TopUnit & { first: number; last: number };

const NO_GAP = -1;
const NO_UNIT = -1;
const NEIGHBOUR_MS = 184;
const NEIGHBOUR_EASING = Easing.bezier(0.21, 0.79, 0.26, 1);

/** Everything the rows and their grips share while one of them is held. */
type DragState = {
  /** The held row, or -1. */
  from: SharedValue<number>;
  /** A group is held (with its rows), not a Bot. */
  carried: SharedValue<boolean>;
  unitFrom: SharedValue<number>;
  /** Where the held group would go: before this top-level place, or -1. */
  unitTo: SharedValue<number>;
  /** How far the held row has travelled, the list's scroll included. */
  lift: SharedValue<number>;
  /** The row the gap opens before, or -1. */
  gap: SharedValue<number>;
  /** The group heading a held Bot would join, or "". */
  join: SharedValue<string>;
  /** The release is settling: the rows move to the places the new order gives them. */
  settling: SharedValue<boolean>;
  slots: SharedValue<RailSlot[]>;
  units: SharedValue<UnitSlot[]>;
};

/** A row's offset while something is held: its own travel, room for the gap, or its settle. */
function rowOffset(d: DragState, i: number, unit: number): number {
  "worklet";
  const from = d.from.value;
  if (from < 0) return 0;
  if (d.carried.value) {
    if (unit === d.unitFrom.value) return d.lift.value;
    const to = d.unitTo.value;
    return unitShift(unit, d.unitFrom.value, to < 0 ? null : to, d.units.value);
  }
  if (i === from) return d.lift.value;
  return d.settling.value
    ? settleShift(i, from, d.gap.value, d.slots.value)
    : gapShift(i, from, d.gap.value);
}

function withAlpha(color: string, alpha: string): string {
  return /^#[0-9a-f]{6}$/i.test(color) ? `${color}${alpha}` : color;
}

export type BotsListProps = {
  rows: OrderRow[];
  bots: ReadonlyMap<string, RowBot>;
  /** Which Bots have a request waiting on the person. */
  needsYou: (botId: string) => boolean;
  /** Bots and groups can be moved (the server keeps the person's own order, and no search is on). */
  sortable: boolean;
  /** Groups have grips: there is more than one top-level place. */
  groupsSortable: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onOpen: (botId: string) => void;
  onChat: (botId: string) => void;
  botMenu?: (
    row: Extract<OrderRow, { kind: "bot" }>,
  ) => { actions: MenuAction[]; onPick: (id: string) => void } | undefined;
  onToggleGroup: (group: BotGroup) => void;
  onGroupChoice: (group: BotGroup, choice: GroupChoice) => void;
  canMoveGroup: (groupId: string, direction: -1 | 1) => boolean;
  onDropBot: (botId: string, drop: RailDrop) => void;
  onDropGroup: (groupId: string, over: TopUnit, before: boolean) => void;
  /** Above the rows: what failed, a notice. */
  header?: ReactNode;
  /** Instead of the rows, when there are none. */
  empty?: ReactNode;
  /** Under the rows: the Bots the person hid, folded away. */
  footer?: ReactNode;
};

export function BotsList(props: BotsListProps) {
  const { rows, sortable } = props;
  const reduceMotion = useReducedMotion();
  const scheme = useColorScheme();
  const paper = (useCSSVariable("--color-background") as string) || "#fff";
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const scroll = useScrollOffset(scrollRef);
  const nativeScroll = useNativeGesture({});

  // The rows' boxes in the list's content, as they last laid out; read when a drag lifts.
  const boxes = useRef<{ y: number; h: number }[]>([]);
  const laidOut = useSharedValue<{ y: number; h: number }[]>([]);
  const contentHeight = useSharedValue(0);
  const viewHeight = useSharedValue(0);

  const from = useSharedValue(-1);
  const carriedGroup = useSharedValue(false);
  const unitFrom = useSharedValue(NO_UNIT);
  const unitTo = useSharedValue(NO_UNIT);
  const travel = useSharedValue(0);
  const gapAtRow = useSharedValue(NO_GAP);
  const join = useSharedValue("");
  const settling = useSharedValue(false);
  const frozenSlots = useSharedValue<RailSlot[]>([]);
  const frozenUnits = useSharedValue<UnitSlot[]>([]);
  // One object for the rows, the same on every render, so a re-render never drops a drag.
  const d: DragState = useMemo(
    () => ({
      from,
      carried: carriedGroup,
      unitFrom,
      unitTo,
      lift: travel,
      gap: gapAtRow,
      join,
      settling,
      slots: frozenSlots,
      units: frozenUnits,
    }),
    [
      from,
      carriedGroup,
      unitFrom,
      unitTo,
      travel,
      gapAtRow,
      join,
      settling,
      frozenSlots,
      frozenUnits,
    ],
  );
  // The held Bot's colour, for the insertion line.
  const [carry, setCarry] = useState("");
  // Where the finger is, where it started, and the preview it is resting on.
  const finger = useSharedValue(0);
  const startFinger = useSharedValue(0);
  const startScroll = useSharedValue(0);
  const startY = useSharedValue(0);
  const box = useSharedValue({ top: 0, bottom: 0 });
  const aim = useSharedValue({ key: "", at: 0, y: 0, shownY: 0 });
  const carryColor = useSharedValue("");

  const meta = useMemo(() => {
    const list: RowMeta[] = [];
    const units: UnitMeta[] = [];
    rows.forEach((row, i) => {
      if (row.kind === "heading") {
        units.push({ kind: "group", id: row.group.id, first: i, last: i });
        list.push({
          group: row.group.id,
          section: "other",
          unit: units.length - 1,
        });
        return;
      }
      if (row.section === TOP) {
        units.push({ kind: "bot", id: row.botId, first: i, last: i });
        list.push({ bot: row.botId, section: "other", unit: units.length - 1 });
        return;
      }
      const unit = units.length - 1;
      const owner = units[unit];
      if (owner) owner.last = i;
      list.push({ bot: row.botId, section: row.section, unit });
    });
    return { list, units };
  }, [rows]);
  const metaShared = useSharedValue(meta);
  // A new order is drawn: whatever was held has landed.
  const reset = useCallback(() => {
    d.from.value = -1;
    d.carried.value = false;
    d.unitFrom.value = NO_UNIT;
    d.unitTo.value = NO_UNIT;
    d.lift.value = 0;
    d.gap.value = NO_GAP;
    d.join.value = "";
    d.settling.value = false;
  }, [d]);
  useLayoutEffect(() => {
    metaShared.value = meta;
    reset();
  }, [meta, metaShared, reset]);

  // A tap right after a drag is not a tap on the row the list moved under the finger.
  const droppedAt = useRef(0);
  const tapping = () => Date.now() - droppedAt.current > SWALLOW_TAP_MS;

  const commitBot = useCallback(
    (from: number, drop: RailDrop | null) => {
      droppedAt.current = Date.now();
      const row = rows[from];
      if (drop && row?.kind === "bot") props.onDropBot(row.botId, drop);
      // Nothing moved, or the server's order doesn't change what is drawn: put the rows back.
      setTimeout(reset, 120);
    },
    [rows, props, reset],
  );
  const commitGroup = useCallback(
    (unitFrom: number, to: number) => {
      droppedAt.current = Date.now();
      const moving = meta.units[unitFrom];
      const last = meta.units.length - 1;
      const over = to > last ? meta.units[last] : meta.units[to];
      if (moving && over)
        props.onDropGroup(
          moving.id,
          { kind: over.kind, id: over.id },
          to <= last,
        );
      setTimeout(reset, 120);
    },
    [meta, props, reset],
  );

  /** Measure the rows and the list once, as a row lifts. */
  const lift = (i: number, carried: boolean, color: string) => {
    "worklet";
    const laid = laidOut.value;
    const m = metaShared.value;
    const slots: RailSlot[] = [];
    for (let j = 0; j < m.list.length; j++) {
      const b = laid[j] ?? { y: 0, h: 0 };
      const r = m.list[j] as RowMeta;
      slots.push({
        ...slot(b.y, b.h),
        i: j,
        bot: r.bot,
        group: r.group,
        section: r.section,
      });
    }
    const units: UnitSlot[] = m.units.map((u, k) => {
      const top = laid[u.first] ?? { y: 0, h: 0 };
      const end = laid[u.last] ?? top;
      return {
        ...slot(top.y, end.y + end.h - top.y),
        i: k,
        first: u.first,
        last: u.last,
      };
    });
    const frame = measure(scrollRef);
    box.value = frame
      ? { top: frame.pageY, bottom: frame.pageY + frame.height }
      : { top: 0, bottom: viewHeight.value };
    d.slots.value = slots;
    d.units.value = units;
    d.carried.value = carried;
    d.unitFrom.value = (m.list[i] as RowMeta | undefined)?.unit ?? NO_UNIT;
    d.unitTo.value = NO_UNIT;
    d.gap.value = NO_GAP;
    d.join.value = "";
    d.settling.value = false;
    d.lift.value = 0;
    startScroll.value = scroll.value;
    startY.value = slots[i]?.mid ?? 0;
    aim.value = { key: "", at: 0, y: 0, shownY: 0 };
    carryColor.value = color;
    scheduleOnRN(setCarry, color);
    d.from.value = i;
  };

  /** What a held Bot would do with the finger at content `y`. */
  const locate = (y: number): RailHit | undefined => {
    "worklet";
    const slots = d.slots.value;
    const start = slots[d.from.value];
    const last = slots[slots.length - 1];
    if (!start || !last) return undefined;
    return railLocate(slots, start, y, {
      phone: true,
      sortOnly: true,
      endY: last.bottom,
    });
  };

  // Each frame of a drag: scroll at the edge, follow the finger, show what a drop would do once the aim rests.
  const frame = useFrameCallback((info) => {
    "worklet";
    if (d.from.value < 0 || d.settling.value) return;
    const dt = info.timeSincePreviousFrame ?? 16;
    const step = railEdgeScroll(finger.value, box.value, dt, true);
    if (step) {
      const max = Math.max(0, contentHeight.value - viewHeight.value);
      const next = clamp(0, max, scroll.value + step);
      if (next !== scroll.value) scrollTo(scrollRef, 0, next, false);
    }
    d.lift.value =
      finger.value - startFinger.value + scroll.value - startScroll.value;
    const y = startY.value + d.lift.value;
    const now = info.timestamp;
    const shown = aim.value;
    if (d.carried.value) {
      const to = unitTarget(d.units.value, d.unitFrom.value, y);
      const key = `${to}`;
      if (key !== shown.key)
        aim.value = { key, at: now, y, shownY: shown.shownY };
      else if (now - shown.at >= PREVIEW_DELAY_MS.block)
        d.unitTo.value = to ?? NO_UNIT;
      return;
    }
    // A shown preview holds while the finger stays near where it showed.
    if (
      (d.gap.value !== NO_GAP || d.join.value) &&
      Math.abs(y - shown.shownY) < AIM_STICKINESS
    )
      return;
    const hit = locate(y);
    const key = hit
      ? `${hit.kind}:${hit.item.i}:${hit.kind === "sort" ? `${hit.before}:${hit.outside === true}` : ""}`
      : "none";
    if (key !== shown.key) {
      aim.value = { key, at: now, y, shownY: shown.shownY };
      return;
    }
    const delay = !hit
      ? PREVIEW_DELAY_MS.exit
      : hit.kind === "join"
        ? PREVIEW_DELAY_MS.join
        : PREVIEW_DELAY_MS.sort;
    if (now - shown.at < delay) return;
    d.gap.value = gapAt(hit, d.slots.value.length);
    d.join.value = hit?.kind === "join" ? hit.group : "";
    aim.value = { ...shown, shownY: y };
  }, false);

  const startFrames = useCallback(() => frame.setActive(true), [frame]);
  const stopFrames = useCallback(() => frame.setActive(false), [frame]);

  /** Let go: the place under the finger now, the rows settling into it, then the move once. */
  const release = (canceled: boolean) => {
    "worklet";
    const from = d.from.value;
    if (from < 0 || d.settling.value) return;
    scheduleOnRN(stopFrames);
    const y = startY.value + d.lift.value;
    const back = (done: () => void) => {
      d.gap.value = NO_GAP;
      d.unitTo.value = NO_UNIT;
      d.join.value = "";
      d.settling.value = true;
      d.lift.value = reduceMotion
        ? 0
        : withSpring(0, { ...SETTLE_SPRING, velocity: 0 }, () =>
            scheduleOnRN(done),
          );
      if (reduceMotion) scheduleOnRN(done);
    };
    if (d.carried.value) {
      const unitFrom = d.unitFrom.value;
      const to = canceled ? null : unitTarget(d.units.value, unitFrom, y);
      if (to === null) return back(reset);
      d.unitTo.value = to;
      d.settling.value = true;
      const target = unitShift(unitFrom, unitFrom, to, d.units.value);
      d.lift.value = reduceMotion
        ? target
        : withTiming(
            target,
            {
              duration: railSettleDuration(target - d.lift.value, true),
              easing: NEIGHBOUR_EASING,
            },
            () => scheduleOnRN(commitGroup, unitFrom, to),
          );
      if (reduceMotion) scheduleOnRN(commitGroup, unitFrom, to);
      return;
    }
    const hit = canceled ? undefined : locate(y);
    if (!hit) return back(reset);
    const drop: RailDrop =
      hit.kind === "join"
        ? { kind: "join", group: hit.group }
        : hit.kind === "sort"
          ? {
              kind: "sort",
              target: hit.item.bot ?? "",
              before: hit.before,
              outside: hit.outside,
            }
          : { kind: "exit" };
    if (hit.kind !== "sort" || hit.outside) {
      // Into a group, or out of one at the end: drawn where the server puts it.
      d.settling.value = true;
      scheduleOnRN(commitBot, from, drop);
      return;
    }
    const gap = gapAt(hit, d.slots.value.length);
    d.gap.value = gap;
    d.join.value = "";
    d.settling.value = true;
    const target = settleShift(from, from, gap, d.slots.value);
    if (reduceMotion) {
      d.lift.value = target;
      scheduleOnRN(commitBot, from, drop);
      return;
    }
    d.lift.value = withSpring(target, { ...SETTLE_SPRING, velocity: 0 }, () =>
      scheduleOnRN(commitBot, from, drop),
    );
  };

  const drag = {
    d,
    nativeScroll,
    lift,
    release,
    startFrames,
    finger,
    startFinger,
    carryColor,
    paper,
    reduceMotion,
  };

  return (
    <View className="flex-1 bg-background">
      <GestureDetector gesture={nativeScroll}>
        <Animated.ScrollView
          ref={scrollRef}
          style={{ flex: 1 }}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ paddingBottom: 48 }}
          onLayout={(event) => {
            viewHeight.value = event.nativeEvent.layout.height;
          }}
          onContentSizeChange={(_, height) => {
            contentHeight.value = height;
          }}
          refreshControl={
            <Refresh
              refreshing={props.refreshing}
              onRefresh={props.onRefresh}
            />
          }
        >
          {props.header}
          {rows.length === 0 ? props.empty : null}
          {/* The design's page body: rows 8 in from each side and 4 down, the rule and the line placed within it. */}
          <View
            style={{
              marginHorizontal: GUTTER,
              marginTop: rows.length ? LIST_TOP : 0,
            }}
          >
            {rows.map((row, i) => (
              <ListRow
                key={row.key}
                row={row}
                index={i}
                unit={meta.list[i]?.unit ?? 0}
                list={props}
                drag={drag}
                scheme={scheme}
                tapping={tapping}
                onLayout={(y, h) => {
                  boxes.current[i] = { y, h };
                  boxes.current.length = rows.length;
                  laidOut.value = [...boxes.current];
                }}
              />
            ))}
            {sortable ? <InsertionLine d={d} color={carry} /> : null}
          </View>
          {props.footer ? (
            <View style={{ marginHorizontal: GUTTER }}>{props.footer}</View>
          ) : null}
        </Animated.ScrollView>
      </GestureDetector>
    </View>
  );
}

type Drag = {
  d: DragState;
  nativeScroll: NativeGesture;
  lift: (i: number, carried: boolean, color: string) => void;
  release: (canceled: boolean) => void;
  startFrames: () => void;
  finger: SharedValue<number>;
  startFinger: SharedValue<number>;
  carryColor: SharedValue<string>;
  paper: string;
  reduceMotion: boolean;
};

/** The one line where a held Bot would land: 2 tall, 9 in from each side, in the Bot's colour fading out. */
function InsertionLine({ d, color }: { d: DragState; color: string }) {
  const style = useAnimatedStyle(() => {
    const gap = d.gap.value;
    const slots = d.slots.value;
    if (d.from.value < 0 || d.carried.value || gap < 0 || !slots.length)
      return { opacity: 0, top: 0 };
    const at =
      gap < slots.length
        ? (slots[gap] as RailSlot).y
        : (slots[slots.length - 1] as RailSlot).bottom;
    return { opacity: 0.94, top: at - 1 };
  });
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        {
          position: "absolute",
          left: 9,
          right: 9,
          height: 2,
          borderRadius: 2,
          experimental_backgroundImage: color
            ? `linear-gradient(to right, ${color} 0%, ${color} 20%, ${withAlpha(color, "59")} 100%)`
            : undefined,
        },
        style,
      ]}
    />
  );
}

function ListRow({
  row,
  index,
  unit,
  list,
  drag,
  scheme,
  tapping,
  onLayout,
}: {
  row: OrderRow;
  index: number;
  unit: number;
  list: BotsListProps;
  drag: Drag;
  scheme: "light" | "dark" | null | undefined;
  tapping: () => boolean;
  onLayout: (y: number, h: number) => void;
}) {
  // Only shared values, worklets and plain values go into the worklets below.
  const {
    d,
    lift: liftRow,
    release,
    startFrames,
    finger,
    startFinger,
    carryColor,
    paper,
    reduceMotion,
  } = drag;
  const groupId = row.kind === "heading" ? row.group.id : "";
  const bot = row.kind === "bot" ? list.bots.get(row.botId) : undefined;
  const color = bot ? finishPaint(finishOf(bot)?.finish, scheme).accent : "";
  const carried = row.kind === "heading";
  const grips = list.sortable && (row.kind === "bot" || list.groupsSortable);

  const held = useAnimatedStyle(() => {
    const offset = rowOffset(d, index, unit);
    const lifted =
      d.from.value >= 0 &&
      (d.carried.value ? unit === d.unitFrom.value : index === d.from.value);
    const moving = lifted || reduceMotion || d.from.value < 0;
    return {
      zIndex: lifted ? 10 : 0,
      transform: [
        {
          translateY: moving
            ? offset
            : withTiming(offset, {
                duration: NEIGHBOUR_MS,
                easing: NEIGHBOUR_EASING,
              }),
        },
      ],
    };
  });
  // A held Bot shows only its orb, a little larger, ringed in the page's colour.
  const orbStyle = useAnimatedStyle(() => {
    const lifted = d.from.value === index && !d.carried.value;
    return lifted
      ? {
          transform: [{ scale: 1.04 }],
          borderRadius: 999,
          borderWidth: 2,
          borderColor: paper,
          shadowColor: "#000",
          shadowOpacity: 0.13,
          shadowRadius: 4.5,
          shadowOffset: { width: 0, height: 3 },
        }
      : { transform: [{ scale: 1 }], borderWidth: 0, shadowOpacity: 0 };
  });
  const restStyle = useAnimatedStyle(() => ({
    opacity:
      d.from.value === index && !d.carried.value && !d.settling.value ? 0 : 1,
  }));
  const joinStyle = useAnimatedStyle(() => ({
    backgroundColor:
      groupId && d.join.value === groupId && d.from.value >= 0
        ? withAlpha(carryColor.value, "29")
        : "transparent",
  }));

  const pan = usePanGesture({
    enabled: grips,
    minDistance: LIFT_TOUCH,
    block: drag.nativeScroll,
    onBegin: (event) => {
      "worklet";
      startFinger.value = event.absoluteY;
      finger.value = event.absoluteY;
    },
    onActivate: (event) => {
      "worklet";
      finger.value = event.absoluteY;
      liftRow(index, carried, color);
      scheduleOnRN(startFrames);
    },
    onUpdate: (event) => {
      "worklet";
      finger.value = event.absoluteY;
    },
    onDeactivate: (event) => {
      "worklet";
      release(event.canceled);
    },
    onFinalize: () => {
      "worklet";
      // A touch that lifted a row and was taken away (a call, the app put away) is put back.
      if (d.from.value >= 0 && !d.settling.value) release(true);
    },
  });
  const grip = grips ? (
    <GestureDetector gesture={pan}>
      <Animated.View
        style={row.kind === "bot" ? restStyle : undefined}
        accessible={false}
        importantForAccessibility="no-hide-descendants"
      >
        <GripGlyph />
      </Animated.View>
    </GestureDetector>
  ) : undefined;

  return (
    <Animated.View
      style={[
        held,
        row.kind === "bot" && row.afterGroup
          ? { marginTop: AFTER_GROUP }
          : undefined,
      ]}
      onLayout={(event) => {
        const { y, height } = event.nativeEvent.layout;
        onLayout(y, height);
      }}
    >
      {row.kind === "bot" && row.afterGroup ? (
        <View
          pointerEvents="none"
          className="absolute h-px bg-border"
          style={{ top: -8, left: RULE_INSET, right: RULE_INSET }}
        />
      ) : null}
      {row.kind === "heading" ? (
        <Animated.View style={joinStyle} className="rounded-[3px]">
          <GroupHeading
            name={row.group.name}
            count={row.count}
            folded={row.group.folded}
            first={row.first}
            grip={grip}
            canMoveUp={list.sortable && list.canMoveGroup(row.group.id, -1)}
            canMoveDown={list.sortable && list.canMoveGroup(row.group.id, 1)}
            onToggle={() => tapping() && list.onToggleGroup(row.group)}
            onChoose={(choice) => list.onGroupChoice(row.group, choice)}
          />
        </Animated.View>
      ) : bot ? (
        <BotRow
          bot={bot}
          needsYou={list.needsYou(row.botId)}
          pinned={row.pinned}
          grip={grip}
          onOpen={() => tapping() && list.onOpen(row.botId)}
          onChat={() => tapping() && list.onChat(row.botId)}
          orbStyle={orbStyle}
          restStyle={restStyle}
          menu={list.botMenu?.(row)}
        />
      ) : null}
    </Animated.View>
  );
}
