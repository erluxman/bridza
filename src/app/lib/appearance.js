// lib/appearance.js — the app's look, persisted in localStorage and applied as
// data-* attributes on <html>, which the stylesheets key off:
//   data-look    "cleaner" (default: gradient surface, frosted glass cards) | "classic"
//   data-surface the cleaner surface colour (violet, green, pink, orange, blue, teal)
//   data-motion  "off" freezes the drifting lights behind the surface
import { lsGet, lsSet } from "./format.js";

const K = { look: "bridza.look", surface: "bridza.surface", motion: "bridza.motion" };
export const LOOKS = [
  { id: "cleaner", label: "Cleaner", hint: "Gradient surface, frosted glass cards, glass icons" },
  { id: "classic", label: "Classic", hint: "The flat dark look" },
];
// swatch = the surface's middle stop, shown in the picker
export const SURFACES = [
  { id: "violet", label: "Violet", swatch: "#3a0c86", glow: "#c02cc0" },
  { id: "blue", label: "Blue", swatch: "#163fa8", glow: "#3a88ea" },
  { id: "teal", label: "Teal", swatch: "#0e6a62", glow: "#30bda4" },
  { id: "green", label: "Green", swatch: "#1d7426", glow: "#34b04a" },
  { id: "pink", label: "Pink", swatch: "#9a0e6c", glow: "#ee3fa8" },
  { id: "orange", label: "Orange", swatch: "#b24e14", glow: "#f49244" },
];
export const APPEARANCE_DEFAULTS = { look: "cleaner", surface: "violet", motion: true };

const pick = (v, list, d) => (list.some((x) => x.id === v) ? v : d);

export function getAppearance() {
  return {
    look: pick(lsGet(K.look, APPEARANCE_DEFAULTS.look), LOOKS, APPEARANCE_DEFAULTS.look),
    surface: pick(lsGet(K.surface, APPEARANCE_DEFAULTS.surface), SURFACES, APPEARANCE_DEFAULTS.surface),
    motion: lsGet(K.motion, "1") !== "0",
  };
}

export function applyAppearance(a = getAppearance()) {
  if (typeof document === "undefined") return;
  const el = document.documentElement;
  el.dataset.look = a.look;
  el.dataset.surface = a.surface;
  el.dataset.motion = a.motion ? "on" : "off";
}

export function setAppearance(a) {
  lsSet(K.look, a.look);
  lsSet(K.surface, a.surface);
  lsSet(K.motion, a.motion ? "1" : "0");
  applyAppearance(getAppearance());
}
