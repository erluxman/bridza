import { useState } from "react";
import { Modal, Field } from "../ui.jsx";
import { getTermSettings, setTermSettings, TERM_DEFAULTS } from "../lib/settings.js";
import { getAppearance, setAppearance, applyAppearance, LOOKS, SURFACES } from "../lib/appearance.js";
import { Icon } from "../icons.jsx";

const FONTS = [
  "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  "Menlo, monospace",
  "'SF Mono', ui-monospace, monospace",
  "'JetBrains Mono', monospace",
  "'Fira Code', monospace",
  "'Cascadia Code', monospace",
  "Consolas, monospace",
];

export function TerminalPanel({ value = getTermSettings(), onChange }) {
  const fontFamily = value.fontFamily ?? TERM_DEFAULTS.fontFamily;
  const fontSize = value.fontSize ?? TERM_DEFAULTS.fontSize;
  const ligatures = value.ligatures ?? TERM_DEFAULTS.ligatures;

  const known = FONTS.includes(fontFamily);
  const [custom, setCustom] = useState(!known);

  const update = (patch) => {
    onChange({ fontFamily, fontSize, ligatures, ...patch });
  };

  return (
    <div>
      <Field label="Font family">
        <select className="input" value={custom ? "__custom__" : fontFamily}
          onChange={(e) => { if (e.target.value === "__custom__") { setCustom(true); } else { setCustom(false); update({ fontFamily: e.target.value }); } }}>
          {FONTS.map((f) => <option key={f} value={f}>{f.split(",")[0].replace(/'/g, "")}</option>)}
          <option value="__custom__">Custom…</option>
        </select>
      </Field>
      {custom && (
        <Field label="Custom font CSS (font-family value)">
          <input className="input" value={fontFamily} placeholder="'My Mono', monospace" onChange={(e) => update({ fontFamily: e.target.value })} />
        </Field>
      )}
      <Field label="Font size (px)">
        <input className="input" type="number" min="8" max="32" step="0.5" value={fontSize} onChange={(e) => update({ fontSize: e.target.value })} />
      </Field>
      <Field label="Ligatures">
        <label className="row" style={{ gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={ligatures} onChange={(e) => update({ ligatures: e.target.checked })} />
          <span className="muted">Render programming ligatures (needs a ligature font like Fira Code / JetBrains Mono). Applies on next terminal open.</span>
        </label>
      </Field>
    </div>
  );
}

// The look applies live while the dialog is open (so you see it), and Cancel
// puts the saved one back.
export function AppearancePanel({ value = getAppearance(), onChange }) {
  const update = (patch) => onChange({ ...value, ...patch });
  const cleaner = value.look === "cleaner";
  return (
    <div>
      <Field label="Look">
        <div className="look-picks">
          {LOOKS.map((l) => (
            <button key={l.id} type="button" className={"look-pick" + (value.look === l.id ? " on" : "")} aria-pressed={value.look === l.id} onClick={() => update({ look: l.id })}>
              <span className={"look-prev " + l.id} />
              <b>{l.label}</b>
              <span className="look-hint">{l.hint}</span>
            </button>
          ))}
        </div>
      </Field>
      <Field label="Surface colour">
        <div className="surface-row">
          {SURFACES.map((c) => (
            <button key={c.id} type="button" title={c.label} aria-label={c.label} aria-pressed={value.surface === c.id} disabled={!cleaner}
              className={"surface-dot" + (value.surface === c.id ? " on" : "")}
              style={{ background: `radial-gradient(circle at 70% 25%, ${c.glow}, ${c.swatch} 70%)` }}
              onClick={() => update({ surface: c.id })} />
          ))}
        </div>
      </Field>
      <Field label="Motion">
        <label className="row" style={{ gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={value.motion} disabled={!cleaner} onChange={(e) => update({ motion: e.target.checked })} />
          <span className="muted">Let the lights behind the surface drift slowly.</span>
        </label>
      </Field>
    </div>
  );
}

export const CATEGORIES = [
  { id: "terminal", label: "Terminal", icon: "terminal", Panel: TerminalPanel },
  { id: "appearance", label: "Appearance", icon: "palette", Panel: AppearancePanel,
    load: getAppearance, preview: applyAppearance, revert: () => applyAppearance(), save: setAppearance },
];

export function SettingsModal({ onClose, categories = CATEGORIES }) {
  const [active, setActive] = useState(categories[0]?.id);
  const [drafts, setDrafts] = useState(() => {
    const d = {};
    categories.forEach((cat) => {
      if (cat.id === "terminal") {
        d[cat.id] = getTermSettings();
      } else if (cat.load) {
        d[cat.id] = cat.load();
      } else {
        d[cat.id] = cat.initialValue || {};
      }
    });
    return d;
  });

  const activeCategory = categories.find((c) => c.id === active) || categories[0];
  const ActivePanel = activeCategory?.Panel;

  const save = () => {
    if (drafts.terminal) {
      const t = drafts.terminal;
      setTermSettings({
        fontFamily: t.fontFamily,
        fontSize: Math.max(8, Math.min(32, Number(t.fontSize) || TERM_DEFAULTS.fontSize)),
        ligatures: t.ligatures,
      });
    }
    categories.forEach((cat) => { if (cat.save && drafts[cat.id]) cat.save(drafts[cat.id]); });
    onClose();
  };
  const cancel = () => {
    categories.forEach((cat) => cat.revert && cat.revert());
    onClose();
  };

  return (
    <Modal title="Settings" onClose={cancel} onConfirm={save} confirm="Save" wide>
      <div className="settings-body">
        <div className="settings-cats">
          {categories.map((cat) => (
            <button
              key={cat.id}
              aria-current={cat.id === active ? "page" : undefined}
              onClick={() => setActive(cat.id)}
            >
              {cat.icon && <Icon name={cat.icon} size={15} />}{cat.label}
            </button>
          ))}
        </div>
        <div className="settings-pane">
          {ActivePanel && (
            <ActivePanel
              value={drafts[activeCategory.id]}
              onChange={(next) =>
                setDrafts((prev) => {
                  const v = typeof next === "function" ? next(prev[activeCategory.id]) : next;
                  if (activeCategory.preview) activeCategory.preview(v);
                  return { ...prev, [activeCategory.id]: v };
                })
              }
            />
          )}
        </div>
      </div>
    </Modal>
  );
}
