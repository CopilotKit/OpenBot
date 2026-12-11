/**
 * The pictures generated-image-browser.fixture.tsx draws and generated-image-browser.test.tsx serves,
 * shared so the page and the server agree on each one's address, name and size.
 */
export const PICTURES = {
  chart: {
    id: "0c6a3f2e-9b14-4d8e-a1f7-3e5b2c9d8a01",
    name: "q3-revenue.png",
    width: 1200,
    height: 800,
    sizeBytes: 182_311,
  },
  logo: {
    id: "5b0e6f1c-1a2b-4c3d-8e9f-0a1b2c3d4e5f",
    name: "retro-teal-offsite-logo.png",
    width: 1024,
    height: 1024,
    sizeBytes: 1_482_113,
  },
  banner: {
    id: "8d2f4a6b-3c5e-4f70-9a1b-2c3d4e5f6a7b",
    name: "offsite-event-banner.png",
    width: 1536,
    height: 1024,
    sizeBytes: 2_104_557,
  },
  /** A Bot's picture in a group: the group's reply carries the file, and no size. */
  poster: {
    id: "6a1f0c2e-3d4b-4e5f-8a9b-0c1d2e3f4a5b",
    name: "retro-teal-offsite-poster.png",
    width: 1024,
    height: 1536,
    sizeBytes: 1_677_721,
  },
} as const;

/**
 * Pictures of every size and shape the card must fit, for `?only=sizes`: tiny ones (a ChatGPT import
 * carried a 64 × 64 one, drawn at its own pixels in the corner of an empty grey square), very wide and
 * very tall ones, and a huge one. `sized: false` is a picture whose size the answer doesn't give,
 * read from the picture once it loads.
 */
export const SIZES = {
  tiny: {
    id: "1f0e2d3c-4b5a-4697-8877-665544332211",
    name: "allotment-sign.png",
    width: 64,
    height: 64,
    sized: true,
  },
  tinyUnsized: {
    id: "2e1d3c4b-5a69-4788-9766-554433221100",
    name: "sunflower-badge.png",
    width: 48,
    height: 32,
    sized: false,
  },
  tinyWide: {
    id: "3d2c4b5a-6978-4899-8655-443322110099",
    name: "plot-14-strip.png",
    width: 120,
    height: 24,
    sized: true,
  },
  tinyTall: {
    id: "4c3b5a69-7887-4900-9544-332211009988",
    name: "plot-14-post.png",
    width: 24,
    height: 120,
    sized: true,
  },
  wide: {
    id: "5b4a6978-8796-4a11-8433-221100998877",
    name: "allotment-panorama.png",
    width: 1600,
    height: 400,
    sized: true,
  },
  tall: {
    id: "6a597887-96a5-4b22-9322-110099887766",
    name: "bean-pole.png",
    width: 400,
    height: 1600,
    sized: true,
  },
  portrait: {
    id: "79688796-a5b4-4c33-8211-009988776655",
    name: "seed-packet.png",
    width: 832,
    height: 1248,
    sized: true,
  },
  huge: {
    id: "8877a5b4-c3d2-4d44-9100-998877665544",
    name: "allotment-map.png",
    width: 3000,
    height: 2000,
    sized: true,
  },
} as const;
