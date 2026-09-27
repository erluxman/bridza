// icons.jsx — the app's icon language, replacing the emoji glyphs.
//   <Icon name="inbox" />       a 24-grid line icon in currentColor, for buttons and menus
//   <GlassIcon name="plan" />   a thick glass tile with a frosted glyph on it (the Cleaner look):
//                               a darker extrusion under a lit face, a rim catching light from
//                               the top, an inner shadow at the bottom and a specular streak.
//                               `mono` is the resting sidebar version: frosted white that picks
//                               up the surface colour behind it.
import { useId } from "react";

// Stroke paths on a 24×24 grid (round caps/joins, 1.75 stroke). Each entry is
// a list of SVG child elements, so an icon can mix paths, circles and rects.
const P = {
  inbox: [["path", { d: "M3.5 13.5 6 5.5A2 2 0 0 1 7.9 4h8.2A2 2 0 0 1 18 5.5l2.5 8" }], ["path", { d: "M3.5 13.5V18a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-4.5h-5l-1.5 2.5h-4L8.5 13.5z" }]],
  plan: [["circle", { cx: 5.5, cy: 6, r: 2.25 }], ["circle", { cx: 18.5, cy: 6, r: 2.25 }], ["circle", { cx: 12, cy: 18, r: 2.25 }], ["path", { d: "M7.5 7.2 10.8 16M16.5 7.2 13.2 16M7.8 6h8.4" }]],
  settings: [["circle", { cx: 12, cy: 12, r: 3 }], ["path", { d: "M12 2.8v2.4M12 18.8v2.4M4.2 7.5l2.1 1.2M17.7 15.3l2.1 1.2M4.2 16.5l2.1-1.2M17.7 8.7l2.1-1.2" }], ["path", { d: "M12 5.2a6.8 6.8 0 1 0 0 13.6 6.8 6.8 0 0 0 0-13.6z" }]],
  pipeline: [["rect", { x: 3.5, y: 4, width: 17, height: 5, rx: 2 }], ["rect", { x: 3.5, y: 15, width: 17, height: 5, rx: 2 }], ["path", { d: "M12 9v6" }]],
  plus: [["path", { d: "M12 5v14M5 12h14" }]],
  close: [["path", { d: "M6 6l12 12M18 6 6 18" }]],
  "chevron-left": [["path", { d: "M14.5 6 8.5 12l6 6" }]],
  "chevron-right": [["path", { d: "M9.5 6l6 6-6 6" }]],
  "chevron-down": [["path", { d: "M6 9.5l6 6 6-6" }]],
  archive: [["rect", { x: 3.5, y: 4, width: 17, height: 4.5, rx: 1.5 }], ["path", { d: "M5 8.5V18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5M10 12.5h4" }]],
  unarchive: [["rect", { x: 3.5, y: 4, width: 17, height: 4.5, rx: 1.5 }], ["path", { d: "M5 8.5V18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5M12 17.5v-6M9.5 14 12 11.5 14.5 14" }]],
  trash: [["path", { d: "M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.9 11.2A2 2 0 0 0 9.4 20h5.2a2 2 0 0 0 2-1.8L17.5 7M10.5 11v5M13.5 11v5" }]],
  search: [["circle", { cx: 10.5, cy: 10.5, r: 6 }], ["path", { d: "M15 15l5 5" }]],
  chat: [["path", { d: "M20 11.5a7.5 7.5 0 0 1-11.1 6.6L4 19.5l1.4-4.4A7.5 7.5 0 1 1 20 11.5z" }]],
  terminal: [["rect", { x: 3, y: 4.5, width: 18, height: 15, rx: 2.5 }], ["path", { d: "M7 9.5l3 2.5-3 2.5M12.5 15H17" }]],
  bolt: [["path", { d: "M13 3 5 13.5h6L10 21l8-10.5h-6z" }]],
  check: [["path", { d: "M5 12.5l4.5 4.5L19 7.5" }]],
  alert: [["path", { d: "M12 4 2.8 19.5h18.4z" }], ["path", { d: "M12 10v4M12 16.8v.1" }]],
  refresh: [["path", { d: "M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4" }]],
  branch: [["circle", { cx: 7, cy: 5.5, r: 2 }], ["circle", { cx: 7, cy: 18.5, r: 2 }], ["circle", { cx: 17, cy: 8.5, r: 2 }], ["path", { d: "M7 7.5v9M17 10.5c0 4-10 2.5-10 6" }]],
  tag: [["path", { d: "M3.5 12.3V4.5a1 1 0 0 1 1-1h7.8l8.2 8.2a1.5 1.5 0 0 1 0 2.1l-6.2 6.2a1.5 1.5 0 0 1-2.1 0z" }], ["circle", { cx: 8, cy: 8, r: 1.4 }]],
  edit: [["path", { d: "M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z" }]],
  folder: [["path", { d: "M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" }]],
  play: [["path", { d: "M8 5.5v13l10.5-6.5z" }]],
  stop: [["rect", { x: 6, y: 6, width: 12, height: 12, rx: 2.5 }]],
  sparkle: [["path", { d: "M12 3.5l1.9 5.4 5.6 1.9-5.6 1.9L12 18.1l-1.9-5.4-5.6-1.9 5.6-1.9zM18.5 16l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" }]],
  board: [["rect", { x: 3.5, y: 4, width: 5, height: 16, rx: 1.5 }], ["rect", { x: 9.5, y: 4, width: 5, height: 11, rx: 1.5 }], ["rect", { x: 15.5, y: 4, width: 5, height: 7, rx: 1.5 }]],
  flow: [["rect", { x: 3.5, y: 3.5, width: 7, height: 5, rx: 1.5 }], ["rect", { x: 13.5, y: 15.5, width: 7, height: 5, rx: 1.5 }], ["path", { d: "M7 8.5v3.5a2 2 0 0 0 2 2h8v1.5" }]],
  running: [["path", { d: "M20 12a8 8 0 1 1-8-8" }]],
  logout: [["path", { d: "M14 4.5h3.5a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H14M10 16l-4-4 4-4M6 12h9.5" }]],
  palette: [["path", { d: "M12 3.5a8.5 8.5 0 0 0 0 17c1.2 0 1.8-.8 1.8-1.7 0-1.2-1-1.5-1-2.6 0-1 .8-1.7 1.8-1.7h2A3.9 3.9 0 0 0 20.5 11 7.8 7.8 0 0 0 12 3.5z" }], ["circle", { cx: 7.8, cy: 11, r: 1.1 }], ["circle", { cx: 10.5, cy: 7.3, r: 1.1 }], ["circle", { cx: 15, cy: 7.8, r: 1.1 }]],
};

export const ICON_NAMES = Object.keys(P);

function glyph(name) {
  return (P[name] || P.sparkle).map(([T, a], i) => <T key={i} {...a} />);
}

export function Icon({ name, size = 16, stroke = 1.75, className = "", title, style }) {
  return (
    <svg className={"ico " + className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden={title ? undefined : true} role={title ? "img" : undefined} style={style}>
      {title && <title>{title}</title>}
      {glyph(name)}
    </svg>
  );
}

// ── glass tiles ───────────────────────────────────────────────────────────────

// light / base / dark / rim — the same four stops as the Cleaner's glass palette
export const TONES = {
  pink: ["#ff8ad8", "#e23aa8", "#8e1470", "#ffc2ec"],
  green: ["#7cf07c", "#22a83a", "#0b5a1c", "#b8ffb0"],
  magenta: ["#ff7fc4", "#d62a8a", "#7a0c4c", "#ffc0e2"],
  orange: ["#ffb070", "#d9661e", "#6e2a0a", "#ffd2a8"],
  blue: ["#7fd8ff", "#2566e0", "#0b2a8a", "#9ff0ff"],
  teal: ["#9ff5e4", "#2fb8a2", "#0d5e58", "#c8fff4"],
  violet: ["#c9a2ff", "#7a3ae2", "#34107e", "#e4d0ff"],
  mono: ["rgba(255,255,255,.95)", "rgba(255,255,255,.62)", "rgba(255,255,255,.28)", "#ffffff"],
};

// Body outlines on a 64-grid, each ~54 wide so tiles line up in a list.
const SHAPES = {
  squircle: "M20 5h24c8.3 0 15 6.7 15 15v24c0 8.3-6.7 15-15 15H20C11.7 59 5 52.3 5 44V20C5 11.7 11.7 5 20 5z",
  hex: "M27.5 4.4a9 9 0 0 1 9 0l17.9 10.3a9 9 0 0 1 4.5 7.8v20.7a9 9 0 0 1-4.5 7.8L36.5 61.3a9 9 0 0 1-9 0L9.6 51a9 9 0 0 1-4.5-7.8V22.5a9 9 0 0 1 4.5-7.8z",
  oct: "M24.3 5h15.4a8 8 0 0 1 5.7 2.3l10.9 10.9A8 8 0 0 1 58.6 24v15.4a8 8 0 0 1-2.3 5.7L45.4 56a8 8 0 0 1-5.7 2.3H24.3a8 8 0 0 1-5.7-2.3L7.7 45.1a8 8 0 0 1-2.3-5.7V24a8 8 0 0 1 2.3-5.7L18.6 7.3A8 8 0 0 1 24.3 5z",
  shield: "M14 8h36a7 7 0 0 1 6.9 8.1l-3.3 21.4a10 10 0 0 1-3.9 6.5L36.3 57a7 7 0 0 1-8.6 0L14.3 44a10 10 0 0 1-3.9-6.5L7.1 16.1A7 7 0 0 1 14 8z",
  circle: "M32 5a27 27 0 1 1 0 54 27 27 0 0 1 0-54z",
};

export function GlassIcon({ name, tone = "blue", shape = "squircle", size = 28, mono = false, className = "", title }) {
  const uid = useId().replace(/:/g, "");
  const [light, base, dark, rim] = TONES[mono ? "mono" : tone] || TONES.blue;
  const d = SHAPES[shape] || SHAPES.squircle;
  const id = (k) => `gi-${uid}-${k}`;
  const depth = 4;
  return (
    <svg className={"glass-ico " + (mono ? "mono " : "") + className} width={size} height={size} viewBox="0 -2 64 72"
      aria-hidden={title ? undefined : true} role={title ? "img" : undefined}>
      {title && <title>{title}</title>}
      <defs>
        <linearGradient id={id("side")} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={base} /><stop offset="1" stopColor={dark} /></linearGradient>
        <linearGradient id={id("face")} x1="0.3" y1="0" x2="0.7" y2="1">
          <stop offset="0" stopColor={light} /><stop offset=".55" stopColor={base} /><stop offset="1" stopColor={dark} stopOpacity=".9" />
        </linearGradient>
        <radialGradient id={id("pool")} cx=".4" cy=".18" r=".6"><stop offset="0" stopColor="#fff" stopOpacity=".45" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></radialGradient>
        <linearGradient id={id("rim")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={rim} stopOpacity=".95" /><stop offset=".55" stopColor={rim} stopOpacity=".15" /><stop offset="1" stopColor={rim} stopOpacity=".5" />
        </linearGradient>
        <linearGradient id={id("spec")} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".6" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
        <clipPath id={id("clip")}><path d={d} /></clipPath>
        <filter id={id("soft")} x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.2" /></filter>
        <filter id={id("drop")} x="-30%" y="-30%" width="160%" height="170%"><feDropShadow dx="0" dy="3" stdDeviation="3" floodColor={mono ? "#000" : dark} floodOpacity={mono ? ".25" : ".55"} /></filter>
        <filter id={id("gshadow")} x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="1.2" stdDeviation="1" floodColor={mono ? "#000" : dark} floodOpacity=".45" /></filter>
      </defs>
      <g filter={`url(#${id("drop")})`}>
        {/* extrusion: the slab's side, darker, peeking out below the face */}
        <path d={d} transform={`translate(0 ${depth})`} fill={`url(#${id("side")})`} />
        {/* face, lit from the top left */}
        <path d={d} fill={`url(#${id("face")})`} opacity={mono ? 0.9 : 0.82} />
        <path d={d} fill={`url(#${id("pool")})`} />
        {/* inner shadow along the bottom edge gives the face its thickness */}
        <g clipPath={`url(#${id("clip")})`}>
          <path d={d} fill="none" stroke={dark} strokeOpacity=".75" strokeWidth="6" transform="translate(0 -1.5)" filter={`url(#${id("soft")})`} />
          {/* specular streak across the top */}
          <ellipse cx="27" cy="11" rx="15" ry="3.4" fill={`url(#${id("spec")})`} filter={`url(#${id("soft")})`} />
        </g>
        <path d={d} fill="none" stroke={`url(#${id("rim")})`} strokeWidth="1.3" />
        {/* the frosted-white glyph sitting on the glass */}
        <g transform="translate(17 17.5) scale(1.25)" fill="none" stroke={mono ? "rgba(70,70,90,.72)" : "#fff"} strokeWidth="2.1"
          strokeLinecap="round" strokeLinejoin="round" filter={`url(#${id("gshadow")})`}>
          {glyph(name)}
        </g>
      </g>
    </svg>
  );
}
