import { useEffect, useState, type CSSProperties } from "react";
import { Activity, Box, PanelsTopLeft, Settings2, Workflow } from "lucide-react";
import { desktop, type Diagnostics, type Settings } from "../services/desktop";
import { ru } from "../locales/ru";
import { EditorWorkspace } from "../features/editor/EditorWorkspace";
import { openEncodings } from "../features/editor/model";

const sections = [
  { id: "workspace", name: ru.workspace, icon: PanelsTopLeft },
  { id: "settings", name: ru.settings, icon: Settings2 },
  { id: "diagnostics", name: ru.diagnostics, icon: Activity },
] as const;
type Section = (typeof sections)[number]["id"];

const clockFormat = new Intl.DateTimeFormat("ru-RU", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function LocalClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return <time className="workspace-clock" dateTime={now.toISOString()}>{clockFormat.format(now)}</time>;
}

export function Workspace() {
  const [section, setSection] = useState<Section>("workspace");
  const [settings, setSettings] = useState<Settings>();
  const [diagnostics, setDiagnostics] = useState<Diagnostics>();
  const [diagnosticsError, setDiagnosticsError] = useState("");
  const [settingsError, setSettingsError] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);

  function loadSettings() {
    setSettingsError("");
    void desktop.settings().then(setSettings, (error: unknown) => setSettingsError(String(error)));
  }

  function loadDiagnostics() {
    setDiagnosticsError("");
    void desktop.diagnostics().then(setDiagnostics, (error: unknown) => setDiagnosticsError(String(error)));
  }

  useEffect(() => {
    loadSettings();
    loadDiagnostics();
  }, []);

  async function save<K extends Exclude<keyof Settings, "version">>(key: K, value: Settings[K]) {
    if (!settings || saving) return;
    const next = { ...settings, [key]: value };
    setSaving(true);
    setSettingsError("");
    setStatus(ru.saving);
    try {
      await desktop.save(next);
      setSettings(next);
      setStatus(ru.saved);
    } catch (error) {
      setStatus("");
      setSettingsError(String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="shell" data-compact={settings?.compact ?? false}>
      <header className="topbar">
        <div className="brand"><Workflow size={23} aria-hidden="true" /> AxisFlow</div>
        <nav className="tabs" aria-label={ru.navigation}>
          {sections.map(({ id, name, icon: Icon }) => (
            <button key={id} aria-current={section === id ? "page" : undefined} onClick={() => setSection(id)}>
              <Icon size={16} aria-hidden="true" /> {name}
            </button>
          ))}
        </nav>
      </header>
      <div className="body" style={{ "--editor-font-size": `${settings?.editorFontSize ?? 14}px` } as CSSProperties}>
        {section !== "workspace" && settings?.sidebar !== false && (
          <aside className="sidebar" aria-label={ru.planned}>
            <h2>{ru.planned}</h2>
            <div><Box size={16} aria-hidden="true" /> {ru.backplot}</div>
          </aside>
        )}
        <main className={section === "workspace" ? "editor-main" : undefined}>
          <h1 className={section === "workspace" ? "sr-only" : undefined}>{sections.find(({ id }) => id === section)?.name}</h1>
          <EditorWorkspace visible={section === "workspace"} showOutline={settings?.sidebar ?? true} openEncoding={settings?.openEncoding ?? null} />
          {section === "settings" && (
            <section className="panel">
              <p>{ru.theme} · Graphite</p>
              {settings && (
                <fieldset className="options" aria-label={ru.settings} disabled={saving}>
                  <label><input type="checkbox" checked={settings.compact} onChange={(event) => void save("compact", event.target.checked)} /> {ru.compact}</label>
                  <label><input type="checkbox" checked={settings.sidebar} onChange={(event) => void save("sidebar", event.target.checked)} /> {ru.sidebar}</label>
                  <label>{ru.fontSize} <select value={settings.editorFontSize} onChange={(event) => void save("editorFontSize", Number(event.target.value))}>
                    {[12, 13, 14, 15, 16, 18, 20, 22].map((size) => <option key={size} value={size}>{size} px</option>)}
                  </select></label>
                  <label>{ru.editorUi.openEncoding} <select name="openEncoding" value={settings.openEncoding ?? "auto"} onChange={(event) => void save("openEncoding", openEncodings.find((encoding) => encoding === event.target.value) ?? null)}>
                    <option value="auto">{ru.editorUi.auto}</option>
                    {openEncodings.map((encoding) => <option key={encoding} value={encoding}>{ru.editorUi.formats[encoding]}</option>)}
                  </select></label>
                </fieldset>
              )}
              {settingsError && <p role="alert">{settings ? ru.saveError : ru.loadError} · {settingsError}</p>}
              {!settings && (settingsError ? <button onClick={loadSettings}>{ru.retry}</button> : <p>{ru.loading}</p>)}
            </section>
          )}
          {section === "diagnostics" && (
            <section className="panel">
              {diagnostics ? (
                <dl>
                  <dt>{ru.version}</dt><dd>{diagnostics.version}</dd>
                  <dt>{ru.platform}</dt><dd>{diagnostics.os} / {diagnostics.arch}</dd>
                  <dt>{ru.log}</dt><dd>{diagnostics.logPath}</dd>
                </dl>
              ) : diagnosticsError ? (
                <><p role="alert">{ru.diagnosticsError} · {diagnosticsError}</p><button onClick={loadDiagnostics}>{ru.retry}</button></>
              ) : <p>{ru.loading}</p>}
            </section>
          )}
        </main>
      </div>
      <footer>
        <span>{ru.local}</span>
        <span role="status">{status}</span>
        <LocalClock />
      </footer>
    </div>
  );
}
