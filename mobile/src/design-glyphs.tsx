import type { IconProps } from "@tabler/icons-react-native";
import { forwardRef } from "react";
import Svg, { Path } from "react-native-svg";
import type { TablerIcon } from "./icons";

/**
 * The few glyphs the new design draws that Tabler has no match for, drawn from the design's own paths at its 24 grid,
 * with the same props as a Tabler icon so `Icon` draws them like any other. Reach them through src/icons.ts.
 */

/**
 * The design's round speech bubble with two lines (its "Message01"): the Subthreads mark at the end of each Bot's row
 * in the Bots tab. Tabler's message-circle has no lines and its message is square.
 */
export const IconMessageRound: TablerIcon = forwardRef<Svg, IconProps>(
  function IconMessageRound(
    { size = 24, color = "currentColor", strokeWidth = 1.5, ...props },
    ref,
  ) {
    const line = {
      stroke: color,
      strokeWidth,
      strokeLinecap: "round" as const,
      strokeLinejoin: "round" as const,
      fill: "none",
    };
    return (
      <Svg ref={ref} width={size} height={size} viewBox="0 0 24 24" {...props}>
        <Path
          {...line}
          d="M21.9598 12.9919C21.6856 17.2342 18.3536 20.6134 14.1706 20.8915C13.4574 20.9389 12.7285 21.001 12 21.001C10.4054 21.001 8.95127 20.8637 7.44544 20.2902C7.44544 20.2902 5.56108 21.7589 3.69962 21.4587C3.31009 21.3959 3.11532 21.3644 3.00091 21.1343C2.8865 20.9042 3.00788 20.6756 3.25063 20.2185C3.65964 19.4483 3.92248 18.6737 3.80076 17.8306C3.73703 17.3892 3.50433 16.9974 3.27644 16.6136L3.26529 16.5948C2.62637 15.5188 2.12462 14.2975 2.04024 12.9919C1.98659 12.1617 1.98659 11.3019 2.04024 10.4717C2.31441 6.22935 5.64639 2.85011 9.8294 2.57205C11.2536 2.47738 12.7435 2.47719 14.1706 2.57205C18.3536 2.85011 21.6856 6.22935 21.9598 10.4717C22.0134 11.3019 22.0134 12.1617 21.9598 12.9919Z"
        />
        <Path {...line} d="M8.75 14.501H15.25M8.75 9.50098H12.25" />
      </Svg>
    );
  },
);
