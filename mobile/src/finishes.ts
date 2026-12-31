// Written by `bun run tokens:generate` from tokens/src/finishes.ts. Don't edit it: change the finishes there.

/**
 * The 16 Bot finishes: 12 colours (Marble among them) and 4 metals, each with light and dark paints.
 *
 * THE DESIGN'S OWN VALUES, EXACTLY. Ported unchanged from the design's finish table (16 entries, in
 * colour-wheel order, then the materials). `tokens/tests/finishes.test.ts` holds every pair to WCAG
 * 2.2 unrounded, and `bun run tokens:generate` writes the stylesheet every app draws them from.
 *
 * THE STORED NAME IS THE KEY, NEVER THE LABEL. `red` is shown as "Coral", `mint` as "Jade". A Bot's
 * saved finish is this key; a key this table doesn't know is kept as it is and drawn as the finish its
 * seed gives (`finishFor`), never overwritten.
 *
 * Per theme:
 * - `sphere`: the orb's paint: `from`, `to`, `hot`, `glow`, `rim`, and `light`, the opacity of
 *   the white light layer.
 * - `accent`: the Bot's fill. `badge`: its identifying colour (the unread dot, the caret, focus glow).
 * - `arrow`: the ink on an action fill. `textFill`: the action fill (Send, Allow once).
 * - `selected`: the selected row. `message`: the sent bubble. `onSelected`: a deeper mark on a
 *   selected warm row, where the badge would be too light.
 * - `stroke`, `edge`: the outline that keeps Marble (light) and Onyx (dark) from vanishing.
 * - `power`: a metal's lighting strength.
 * - `composer`: the message box's idle, ready and quick-reply fills, inks and edges, with the
 *   contrast the design measured for each at rest.
 */

export type FinishName =
  | "ruby"
  | "red"
  | "orange"
  | "yellow"
  | "citron"
  | "mint"
  | "teal"
  | "sky"
  | "cobalt"
  | "lilac"
  | "pink"
  | "white"
  | "silver"
  | "gold"
  | "bronze"
  | "black";

export type FinishComposer = {
  idleFill: string;
  idleInk: string;
  readyFill: string;
  readyInk: string;
  choiceFill: string;
  choiceInk: string;
  choiceEdge: string;
  minContrast: { idle: number; ready: number; choice: number; edge: number };
};

export type FinishPaint = {
  sphere: {
    from: string;
    to: string;
    hot: string;
    glow: string;
    rim: string;
    light: number;
  };
  accent: string;
  badge: string;
  arrow: string;
  selected: string;
  message: string;
  textFill: string;
  onSelected?: string;
  stroke?: string;
  edge?: string;
  power?: number;
  composer: FinishComposer;
};

export type Finish = {
  name: FinishName;
  label: string;
  /** Degrees the orb's light is turned. */
  tilt: number;
  /** A material (Marble and the metals), drawn with a lighting layer, not a colour. */
  finish?: true;
  light: FinishPaint;
  dark: FinishPaint;
};

export const FINISHES: readonly Finish[] = [
  {
    name: "ruby",
    label: "Ruby",
    tilt: 4,
    light: {
      sphere: {
        from: "#CC114E",
        to: "#640434",
        hot: "#FE4B48",
        glow: "#C80679",
        rim: "#F4E9EB",
        light: 0.69,
      },
      accent: "#A3074B",
      badge: "#A3074B",
      arrow: "#ffffff",
      selected: "#FEC5D0",
      message: "#FEDDE3",
      textFill: "#A3074B",
      composer: {
        idleFill: "#F2DCE6",
        idleInk: "#7C264F",
        readyFill: "#A3074B",
        readyInk: "#FFFFFF",
        choiceFill: "#EFD5E0",
        choiceInk: "#480D2A",
        choiceEdge: "#9D5869",
        minContrast: {
          idle: 7.189,
          ready: 7.809,
          choice: 11.17,
          edge: 4.988,
        },
      },
    },
    dark: {
      sphere: {
        from: "#D21C53",
        to: "#6A0938",
        hot: "#FB5B55",
        glow: "#CF167F",
        rim: "#FAF5F6",
        light: 0.875,
      },
      accent: "#FC3B80",
      badge: "#FC3B80",
      arrow: "#171719",
      selected: "#592935",
      message: "#46242C",
      textFill: "#FC3B80",
      composer: {
        idleFill: "#4D2A36",
        idleInk: "#E080A5",
        readyFill: "#FC3B80",
        readyInk: "#171719",
        choiceFill: "#572B3B",
        choiceInk: "#F4C6D8",
        choiceEdge: "#BF6A7F",
        minContrast: {
          idle: 4.588,
          ready: 5.18,
          choice: 7.672,
          edge: 4.232,
        },
      },
    },
  },
  {
    name: "red",
    label: "Coral",
    tilt: -5,
    light: {
      sphere: {
        from: "#FD494D",
        to: "#FA0A08",
        hot: "#FE8C6F",
        glow: "#FE751A",
        rim: "#F4E9E9",
        light: 0.69,
      },
      accent: "#EA0E33",
      badge: "#EA0E33",
      arrow: "#ffffff",
      selected: "#FEC7C3",
      message: "#FEDEDC",
      textFill: "#EA0E33",
      composer: {
        idleFill: "#FCDDE2",
        idleInk: "#A32A42",
        readyFill: "#EA0E33",
        readyInk: "#FFFFFF",
        choiceFill: "#FBD6DC",
        choiceInk: "#631021",
        choiceEdge: "#AB504E",
        minContrast: {
          idle: 5.588,
          ready: 4.556,
          choice: 9.685,
          edge: 5.081,
        },
      },
    },
    dark: {
      sphere: {
        from: "#FB5C5B",
        to: "#FB3024",
        hot: "#FC957B",
        glow: "#FC823D",
        rim: "#FAF5F5",
        light: 0.875,
      },
      accent: "#FC7876",
      badge: "#FC7876",
      arrow: "#171719",
      selected: "#5B2928",
      message: "#472523",
      textFill: "#FC7876",
      composer: {
        idleFill: "#4D3534",
        idleInk: "#E09EA0",
        readyFill: "#FC7876",
        readyInk: "#171719",
        choiceFill: "#573938",
        choiceInk: "#F4D5D6",
        choiceEdge: "#B27572",
        minContrast: {
          idle: 5.105,
          ready: 6.894,
          choice: 7.489,
          edge: 4.269,
        },
      },
    },
  },
  {
    name: "orange",
    label: "Tangerine",
    tilt: 2,
    light: {
      sphere: {
        from: "#FEA00E",
        to: "#EF8108",
        hot: "#FEB05C",
        glow: "#FEB520",
        rim: "#F4EAE4",
        light: 0.69,
      },
      accent: "#C56509",
      badge: "#C56509",
      arrow: "#ffffff",
      selected: "#FECAA9",
      message: "#FEE0CD",
      textFill: "#BA5B00",
      onSelected: "#BA5B00",
      composer: {
        idleFill: "#F7E9DD",
        idleInk: "#8F5A2B",
        readyFill: "#BA5B00",
        readyInk: "#FFFFFF",
        choiceFill: "#F5E5D5",
        choiceInk: "#553111",
        choiceEdge: "#936444",
        minContrast: {
          idle: 4.817,
          ready: 4.581,
          choice: 9.299,
          edge: 4.915,
        },
      },
    },
    dark: {
      sphere: {
        from: "#FDAA44",
        to: "#F5871B",
        hot: "#FCB770",
        glow: "#FDBE51",
        rim: "#FAF5F3",
        light: 0.875,
      },
      accent: "#FD964C",
      badge: "#FD964C",
      arrow: "#171719",
      selected: "#572F10",
      message: "#442815",
      textFill: "#FD964C",
      composer: {
        idleFill: "#4D3A2D",
        idleInk: "#E0AD8B",
        readyFill: "#FD964C",
        readyInk: "#171719",
        choiceFill: "#57402F",
        choiceInk: "#F5DCCC",
        choiceEdge: "#AB7C5D",
        minContrast: {
          idle: 5.371,
          ready: 8.221,
          choice: 7.337,
          edge: 4.305,
        },
      },
    },
  },
  {
    name: "yellow",
    label: "Sun",
    tilt: -4,
    light: {
      sphere: {
        from: "#F8DF10",
        to: "#FAB80D",
        hot: "#FFD433",
        glow: "#FCE511",
        rim: "#F3ECD6",
        light: 0.69,
      },
      accent: "#9B7C09",
      badge: "#9B7C09",
      arrow: "#ffffff",
      selected: "#EDD48F",
      message: "#F5E6BD",
      textFill: "#917200",
      onSelected: "#917200",
      composer: {
        idleFill: "#F1EDDD",
        idleInk: "#77662B",
        readyFill: "#917200",
        readyInk: "#FFFFFF",
        choiceFill: "#EEE9D5",
        choiceInk: "#453A11",
        choiceEdge: "#7E6F46",
        minContrast: {
          idle: 4.812,
          ready: 4.554,
          choice: 9.244,
          edge: 4.817,
        },
      },
    },
    dark: {
      sphere: {
        from: "#FEE52C",
        to: "#FDBF36",
        hot: "#FEDA61",
        glow: "#FEEB58",
        rim: "#FAF6ED",
        light: 0.875,
      },
      accent: "#F7C821",
      badge: "#F7C821",
      arrow: "#171719",
      selected: "#483904",
      message: "#3A2F0C",
      textFill: "#F7C821",
      composer: {
        idleFill: "#4C4325",
        idleInk: "#DDC675",
        readyFill: "#F7C821",
        readyInk: "#171719",
        choiceFill: "#564B25",
        choiceInk: "#F3E8C1",
        choiceEdge: "#9A864C",
        minContrast: {
          idle: 5.807,
          ready: 11.286,
          choice: 7.05,
          edge: 4.356,
        },
      },
    },
  },
  {
    name: "citron",
    label: "Citron",
    tilt: 5,
    light: {
      sphere: {
        from: "#C4F41B",
        to: "#7FCE0B",
        hot: "#F5F925",
        glow: "#B0E00E",
        rim: "#E3F4C3",
        light: 0.69,
      },
      accent: "#668308",
      badge: "#668308",
      arrow: "#ffffff",
      selected: "#C9E19E",
      message: "#DFEEC5",
      textFill: "#637F00",
      composer: {
        idleFill: "#EAEEDC",
        idleInk: "#5A6A2A",
        readyFill: "#637F00",
        readyInk: "#FFFFFF",
        choiceFill: "#E5EAD5",
        choiceInk: "#313C11",
        choiceEdge: "#687749",
        minContrast: {
          idle: 5.032,
          ready: 4.599,
          choice: 9.558,
          edge: 4.726,
        },
      },
    },
    dark: {
      sphere: {
        from: "#CAF92F",
        to: "#85D420",
        hot: "#F9FE37",
        glow: "#B6E625",
        rim: "#F3FAE7",
        light: 0.875,
      },
      accent: "#B4E422",
      badge: "#B4E422",
      arrow: "#171719",
      selected: "#334110",
      message: "#2A3415",
      textFill: "#B4E422",
      composer: {
        idleFill: "#404825",
        idleInk: "#BCD476",
        readyFill: "#B4E422",
        readyInk: "#171719",
        choiceFill: "#475225",
        choiceInk: "#E3EFC2",
        choiceEdge: "#7B924D",
        minContrast: {
          idle: 5.902,
          ready: 11.987,
          choice: 6.952,
          edge: 4.507,
        },
      },
    },
  },
  {
    name: "mint",
    label: "Jade",
    tilt: 7,
    light: {
      sphere: {
        from: "#20E748",
        to: "#13C042",
        hot: "#2DE98C",
        glow: "#A6E417",
        rim: "#DBF4E1",
        light: 0.69,
      },
      accent: "#0A8D4B",
      badge: "#0A8D4B",
      arrow: "#ffffff",
      selected: "#A7E8BA",
      message: "#CCF2D6",
      textFill: "#008847",
      onSelected: "#008847",
      composer: {
        idleFill: "#DDEFE6",
        idleInk: "#28704F",
        readyFill: "#008847",
        readyInk: "#FFFFFF",
        choiceFill: "#D5ECE0",
        choiceInk: "#0E402A",
        choiceEdge: "#4E7D5C",
        minContrast: {
          idle: 4.989,
          ready: 4.553,
          choice: 9.467,
          edge: 4.611,
        },
      },
    },
    dark: {
      sphere: {
        from: "#31ED51",
        to: "#24C649",
        hot: "#3BEE91",
        glow: "#ACEA2B",
        rim: "#EFFAF2",
        light: 0.875,
      },
      accent: "#21D978",
      badge: "#21D978",
      arrow: "#171719",
      selected: "#164528",
      message: "#193723",
      textFill: "#21D978",
      composer: {
        idleFill: "#254635",
        idleInk: "#73CFA1",
        readyFill: "#21D978",
        readyInk: "#171719",
        choiceFill: "#254F39",
        choiceInk: "#C0ECD6",
        choiceEdge: "#59986D",
        minContrast: {
          idle: 5.567,
          ready: 9.6,
          choice: 7.185,
          edge: 4.591,
        },
      },
    },
  },
  {
    name: "teal",
    label: "Lagoon",
    tilt: 4,
    light: {
      sphere: {
        from: "#19DDBB",
        to: "#13B2B4",
        hot: "#1ADEBA",
        glow: "#20DAB1",
        rim: "#D4F4F1",
        light: 0.69,
      },
      accent: "#0A8983",
      badge: "#0A8983",
      arrow: "#ffffff",
      selected: "#8AEAE3",
      message: "#BDF4EF",
      textFill: "#00847F",
      onSelected: "#00847F",
      composer: {
        idleFill: "#DDEEEE",
        idleInk: "#286E6E",
        readyFill: "#00847F",
        readyInk: "#FFFFFF",
        choiceFill: "#D5EBEA",
        choiceInk: "#0E3F3F",
        choiceEdge: "#4D7A76",
        minContrast: {
          idle: 4.946,
          ready: 4.558,
          choice: 9.382,
          edge: 4.668,
        },
      },
    },
    dark: {
      sphere: {
        from: "#2DE2C0",
        to: "#23B8B9",
        hot: "#2DE3BF",
        glow: "#31E0B7",
        rim: "#ECFAF8",
        light: 0.875,
      },
      accent: "#22D5CD",
      badge: "#22D5CD",
      arrow: "#171719",
      selected: "#054441",
      message: "#033835",
      textFill: "#22D5CD",
      composer: {
        idleFill: "#254644",
        idleInk: "#73CDCB",
        readyFill: "#22D5CD",
        readyInk: "#171719",
        choiceFill: "#254E4C",
        choiceInk: "#C0EBEB",
        choiceEdge: "#589490",
        minContrast: {
          idle: 5.556,
          ready: 9.776,
          choice: 7.183,
          edge: 4.52,
        },
      },
    },
  },
  {
    name: "sky",
    label: "Azure",
    tilt: -4,
    light: {
      sphere: {
        from: "#12ADF6",
        to: "#0688EC",
        hot: "#29E4FC",
        glow: "#406EFB",
        rim: "#E7EDF4",
        light: 0.69,
      },
      accent: "#0978D6",
      badge: "#0978D6",
      arrow: "#ffffff",
      selected: "#BADAFE",
      message: "#D7E9FE",
      textFill: "#0777D5",
      composer: {
        idleFill: "#DDECF9",
        idleInk: "#27649C",
        readyFill: "#0777D5",
        readyInk: "#FFFFFF",
        choiceFill: "#D5E8F8",
        choiceInk: "#0D385F",
        choiceEdge: "#4A73A1",
        minContrast: {
          idle: 5.146,
          ready: 4.557,
          choice: 9.569,
          edge: 4.787,
        },
      },
    },
    dark: {
      sphere: {
        from: "#25B3FB",
        to: "#168DF2",
        hot: "#56E6FC",
        glow: "#4977F8",
        rim: "#F4F7FA",
        light: 0.875,
      },
      accent: "#69AFFC",
      badge: "#69AFFC",
      arrow: "#171719",
      selected: "#1B3C5F",
      message: "#1B3149",
      textFill: "#69AFFC",
      composer: {
        idleFill: "#323F4D",
        idleInk: "#96BAE3",
        readyFill: "#69AFFC",
        readyInk: "#171719",
        choiceFill: "#354657",
        choiceInk: "#D1E2F6",
        choiceEdge: "#6C8BAE",
        minContrast: {
          idle: 5.338,
          ready: 7.79,
          choice: 7.353,
          edge: 4.407,
        },
      },
    },
  },
  {
    name: "cobalt",
    label: "Cobalt",
    tilt: 7,
    light: {
      sphere: {
        from: "#2339F9",
        to: "#1C07A9",
        hot: "#159AEF",
        glow: "#0661E4",
        rim: "#E9ECF4",
        light: 0.69,
      },
      accent: "#332FFC",
      badge: "#332FFC",
      arrow: "#ffffff",
      selected: "#C7D5FE",
      message: "#DEE6FE",
      textFill: "#332FFC",
      composer: {
        idleFill: "#E2E2FF",
        idleInk: "#3E3CB0",
        readyFill: "#332FFC",
        readyInk: "#FFFFFF",
        choiceFill: "#DCDCFE",
        choiceInk: "#1D1C6D",
        choiceEdge: "#5068C3",
        minContrast: {
          idle: 6.681,
          ready: 7.111,
          choice: 10.917,
          edge: 4.912,
        },
      },
    },
    dark: {
      sphere: {
        from: "#2948F5",
        to: "#1F11B1",
        hot: "#219FF3",
        glow: "#1067EA",
        rim: "#F5F6FA",
        light: 0.875,
      },
      accent: "#6D8BFB",
      badge: "#6D8BFB",
      arrow: "#171719",
      selected: "#2C3860",
      message: "#262E4A",
      textFill: "#6D8BFB",
      composer: {
        idleFill: "#33384C",
        idleInk: "#98A8E2",
        readyFill: "#6D8BFB",
        readyInk: "#171719",
        choiceFill: "#363D57",
        choiceInk: "#D2D9F6",
        choiceEdge: "#7485B9",
        minContrast: {
          idle: 4.989,
          ready: 5.743,
          choice: 7.643,
          edge: 4.381,
        },
      },
    },
  },
  {
    name: "lilac",
    label: "Violet",
    tilt: -6,
    light: {
      sphere: {
        from: "#BE75FC",
        to: "#765FFD",
        hot: "#E3AEFC",
        glow: "#A17FFA",
        rim: "#ECEBF4",
        light: 0.69,
      },
      accent: "#8524FC",
      badge: "#8524FC",
      arrow: "#ffffff",
      selected: "#D9CEFE",
      message: "#E8E2FE",
      textFill: "#8524FC",
      composer: {
        idleFill: "#EEE0FF",
        idleInk: "#6B36B0",
        readyFill: "#8524FC",
        readyInk: "#FFFFFF",
        choiceFill: "#EADAFE",
        choiceInk: "#3C186D",
        choiceEdge: "#775CB9",
        minContrast: {
          idle: 6.023,
          ready: 5.745,
          choice: 10.338,
          edge: 5.044,
        },
      },
    },
    dark: {
      sphere: {
        from: "#C180FA",
        to: "#7B69F9",
        hot: "#E5B5FB",
        glow: "#A588F8",
        rim: "#F6F6FA",
        light: 0.875,
      },
      accent: "#B094FC",
      badge: "#B094FC",
      arrow: "#171719",
      selected: "#3D325C",
      message: "#322A47",
      textFill: "#B094FC",
      composer: {
        idleFill: "#3F3A4D",
        idleInk: "#BAACE3",
        readyFill: "#B094FC",
        readyInk: "#171719",
        choiceFill: "#463F57",
        choiceInk: "#E2DBF6",
        choiceEdge: "#8A7FAF",
        minContrast: {
          idle: 5.249,
          ready: 7.236,
          choice: 7.443,
          edge: 4.285,
        },
      },
    },
  },
  {
    name: "pink",
    label: "Orchid",
    tilt: -7,
    light: {
      sphere: {
        from: "#F96CCB",
        to: "#F82096",
        hot: "#FC9FBE",
        glow: "#FD37D9",
        rim: "#F4E9EE",
        light: 0.69,
      },
      accent: "#D40C95",
      badge: "#D40C95",
      arrow: "#ffffff",
      selected: "#FEC2E0",
      message: "#FEDCED",
      textFill: "#D40C95",
      composer: {
        idleFill: "#F9DDF0",
        idleInk: "#972978",
        readyFill: "#D40C95",
        readyInk: "#FFFFFF",
        choiceFill: "#F8D6ED",
        choiceInk: "#5A0F46",
        choiceEdge: "#A24F7E",
        minContrast: {
          idle: 5.726,
          ready: 4.9,
          choice: 9.948,
          edge: 5.102,
        },
      },
    },
    dark: {
      sphere: {
        from: "#F87BCD",
        to: "#F83C9B",
        hot: "#FBA8C2",
        glow: "#FA53D8",
        rim: "#FAF5F7",
        light: 0.875,
      },
      accent: "#FC71C2",
      badge: "#FC71C2",
      arrow: "#171719",
      selected: "#552942",
      message: "#432535",
      textFill: "#FC71C2",
      composer: {
        idleFill: "#4D3442",
        idleInk: "#E09AC6",
        readyFill: "#FC71C2",
        readyInk: "#171719",
        choiceFill: "#57374A",
        choiceInk: "#F4D3E8",
        choiceEdge: "#B07193",
        minContrast: {
          idle: 5.095,
          ready: 7.059,
          choice: 7.476,
          edge: 4.223,
        },
      },
    },
  },
  {
    name: "white",
    label: "Marble",
    tilt: 4,
    finish: true,
    light: {
      sphere: {
        from: "#FDFDFD",
        to: "#CCCDD8",
        hot: "#FDFDFD",
        rim: "#D5D4DC",
        glow: "#FDFBF6",
        light: 0.8299200000000001,
      },
      accent: "#FFFFFF",
      badge: "#70717C",
      stroke: "#70717C",
      edge: "#C4C6CC",
      arrow: "#101116",
      selected: "#FFFFFF",
      message: "#FFFFFF",
      power: 0.9,
      textFill: "#FFFFFF",
      composer: {
        idleFill: "#EBEBED",
        idleInk: "#60606A",
        readyFill: "#FFFFFF",
        readyInk: "#101116",
        choiceFill: "#E7E7E9",
        choiceInk: "#34353D",
        choiceEdge: "#756E70",
        minContrast: {
          idle: 5.221,
          ready: 18.854,
          choice: 9.871,
          edge: 4.816,
        },
      },
    },
    dark: {
      sphere: {
        from: "#FDFDFD",
        to: "#CCCDD8",
        hot: "#FDFDFD",
        rim: "#D5D4DC",
        glow: "#FDFBF6",
        light: 0.8664,
      },
      accent: "#F8F8FA",
      badge: "#F8F8FA",
      stroke: "transparent",
      edge: "transparent",
      arrow: "#171719",
      selected: "#444447",
      message: "#343436",
      power: 0.9,
      textFill: "#F8F8FA",
      composer: {
        idleFill: "#4C4C4C",
        idleInk: "#DEDEE2",
        readyFill: "#F8F8FA",
        readyInk: "#171719",
        choiceFill: "#565657",
        choiceInk: "#F3F3F5",
        choiceEdge: "#888787",
        minContrast: {
          idle: 6.401,
          ready: 16.878,
          choice: 6.616,
          edge: 4.271,
        },
      },
    },
  },
  {
    name: "silver",
    label: "Silver",
    tilt: -6,
    finish: true,
    light: {
      sphere: {
        from: "#D4DAE1",
        to: "#556070",
        hot: "#EDEFF6",
        rim: "#DCE1E6",
        glow: "#A3ABBA",
        light: 0.62928,
      },
      accent: "#576A7F",
      badge: "#576A7F",
      stroke: "transparent",
      edge: "transparent",
      arrow: "#ffffff",
      selected: "#C0CEDE",
      message: "#DAE3EE",
      power: 0.9,
      textFill: "#576A7F",
      composer: {
        idleFill: "#E7EAED",
        idleInk: "#525C6C",
        readyFill: "#576A7F",
        readyInk: "#FFFFFF",
        choiceFill: "#E2E6E9",
        choiceInk: "#2B333E",
        choiceEdge: "#68717C",
        minContrast: {
          idle: 5.598,
          ready: 5.565,
          choice: 10.165,
          edge: 4.817,
        },
      },
    },
    dark: {
      sphere: {
        from: "#D4DAE1",
        to: "#556070",
        hot: "#EDEFF6",
        rim: "#DCE1E6",
        glow: "#A3ABBA",
        light: 0.67488,
      },
      accent: "#BBCCDF",
      badge: "#BBCCDF",
      stroke: "transparent",
      edge: "transparent",
      arrow: "#171719",
      selected: "#363F48",
      message: "#2A3036",
      power: 0.9,
      textFill: "#BBCCDF",
      composer: {
        idleFill: "#414447",
        idleInk: "#BFC8D4",
        readyFill: "#BBCCDF",
        readyInk: "#171719",
        choiceFill: "#484C51",
        choiceInk: "#E5E9EF",
        choiceEdge: "#818991",
        minContrast: {
          idle: 5.8,
          ready: 10.925,
          choice: 7.097,
          edge: 4.388,
        },
      },
    },
  },
  {
    name: "gold",
    label: "Gold",
    tilt: 5,
    finish: true,
    light: {
      sphere: {
        from: "#FAD771",
        to: "#9E5C07",
        hot: "#FAEDAA",
        rim: "#F5D98C",
        glow: "#FABE32",
        light: 0.65664,
      },
      accent: "#966508",
      badge: "#966508",
      stroke: "transparent",
      edge: "transparent",
      arrow: "#ffffff",
      selected: "#E4C7A0",
      message: "#F0E0CA",
      power: 0.9,
      textFill: "#966508",
      composer: {
        idleFill: "#F0E9DC",
        idleInk: "#755A2A",
        readyFill: "#966508",
        readyInk: "#FFFFFF",
        choiceFill: "#EDE5D5",
        choiceInk: "#433111",
        choiceEdge: "#846C4A",
        minContrast: {
          idle: 5.348,
          ready: 5.046,
          choice: 9.946,
          edge: 4.815,
        },
      },
    },
    dark: {
      sphere: {
        from: "#FAD771",
        to: "#9E5C07",
        hot: "#FAEDAA",
        rim: "#F5D98C",
        glow: "#FABE32",
        light: 0.7113600000000001,
      },
      accent: "#EBC062",
      badge: "#EBC062",
      stroke: "transparent",
      edge: "transparent",
      arrow: "#171719",
      selected: "#493C1F",
      message: "#372E1C",
      power: 0.9,
      textFill: "#EBC062",
      composer: {
        idleFill: "#494231",
        idleInk: "#D8C296",
        readyFill: "#EBC062",
        readyInk: "#171719",
        choiceFill: "#534934",
        choiceInk: "#F0E6D1",
        choiceEdge: "#98855E",
        minContrast: {
          idle: 5.732,
          ready: 10.442,
          choice: 7.148,
          edge: 4.325,
        },
      },
    },
  },
  {
    name: "bronze",
    label: "Bronze",
    tilt: -4,
    finish: true,
    light: {
      sphere: {
        from: "#E79A62",
        to: "#5D2B18",
        hot: "#F7C595",
        rim: "#E1B08B",
        glow: "#B36632",
        light: 0.51984,
      },
      accent: "#95502A",
      badge: "#95502A",
      stroke: "transparent",
      edge: "transparent",
      arrow: "#ffffff",
      selected: "#EFC1AA",
      message: "#F6DCCF",
      power: 0.9,
      textFill: "#95502A",
      composer: {
        idleFill: "#F0E7E1",
        idleInk: "#744E3D",
        readyFill: "#95502A",
        readyInk: "#FFFFFF",
        choiceFill: "#EDE1DB",
        choiceInk: "#43291E",
        choiceEdge: "#8B6755",
        minContrast: {
          idle: 5.939,
          ready: 6.071,
          choice: 10.412,
          edge: 4.883,
        },
      },
    },
    dark: {
      sphere: {
        from: "#E79A62",
        to: "#5D2B18",
        hot: "#F7C595",
        rim: "#E1B08B",
        glow: "#B36632",
        light: 0.5928,
      },
      accent: "#E69A6A",
      badge: "#E69A6A",
      stroke: "transparent",
      edge: "transparent",
      arrow: "#171719",
      selected: "#523625",
      message: "#3C2B20",
      power: 0.9,
      textFill: "#E69A6A",
      composer: {
        idleFill: "#493B32",
        idleInk: "#D5AF9A",
        readyFill: "#E69A6A",
        readyInk: "#171719",
        choiceFill: "#524136",
        choiceInk: "#EFDDD3",
        choiceEdge: "#A27F6A",
        minContrast: {
          idle: 5.334,
          ready: 7.839,
          choice: 7.358,
          edge: 4.318,
        },
      },
    },
  },
  {
    name: "black",
    label: "Onyx",
    tilt: 0,
    finish: true,
    light: {
      sphere: {
        from: "#111217",
        to: "#020305",
        hot: "#1F2025",
        rim: "#5B5F68",
        glow: "#121318",
        light: 0.12768000000000002,
      },
      accent: "#111114",
      badge: "#111114",
      stroke: "transparent",
      edge: "transparent",
      arrow: "#ffffff",
      selected: "#CDCECF",
      message: "#E5E5E6",
      power: 0.9,
      textFill: "#111114",
      composer: {
        idleFill: "#DEDEDE",
        idleInk: "#2C2C31",
        readyFill: "#111114",
        readyInk: "#FFFFFF",
        choiceFill: "#D7D7D7",
        choiceInk: "#101115",
        choiceEdge: "#726F70",
        minContrast: {
          idle: 10.325,
          ready: 18.849,
          choice: 13.109,
          edge: 4.734,
        },
      },
    },
    dark: {
      sphere: {
        from: "#111217",
        to: "#020305",
        hot: "#1F2025",
        rim: "#5B5F68",
        glow: "#121318",
        light: 0.15504,
      },
      accent: "#08090C",
      badge: "#A3A5AF",
      stroke: "#A3A5AF",
      edge: "#414248",
      arrow: "#f2f2f4",
      selected: "#08090C",
      message: "#0B0C0F",
      power: 0.9,
      textFill: "#08090C",
      composer: {
        idleFill: "#3D3D3F",
        idleInk: "#B4B4BD",
        readyFill: "#08090C",
        readyInk: "#F2F2F4",
        choiceFill: "#434346",
        choiceInk: "#DFE0E3",
        choiceEdge: "#8B8687",
        minContrast: {
          idle: 5.266,
          ready: 17.808,
          choice: 7.469,
          edge: 4.384,
        },
      },
    },
  },
];

export const FINISH_NAMES = FINISHES.map((finish) => finish.name);

/** The finish stored under this name, or undefined for a name this table doesn't know. */
export function finishNamed(
  name: string | null | undefined,
): Finish | undefined {
  return FINISHES.find((finish) => finish.name === name);
}
