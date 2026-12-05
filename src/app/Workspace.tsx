import { useEffect, useState } from "react";
import { Activity, Box, FileCode2, PanelsTopLeft, Settings2, Workflow } from "lucide-react";
import { desktop, type Diagnostics, type Settings } from "../services/desktop";
import { ru } from "../locales/ru";

const sections = [
  { id: "workspace", name: ru.workspace, icon: PanelsTopLeft },
  { id: "settings", name: ru.settings, icon: Settings2 },
  { id: "diagnostics", name: ru.diagnostics, icon: Activity },
] as const;
type Section = (typeof sections)[number]["id"];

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

  async function save(key: "compact" | "sidebar", value: boolean) {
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
      <div className="body">
        {settings?.sidebar !== false && (
          <aside className="sidebar" aria-label={ru.planned}>
            <h2>{ru.planned}</h2>
            <div><FileCode2 size={16} aria-hidden="true" /> {ru.editor}</div>
            <div><Box size={16} aria-hidden="true" /> {ru.backplot}</div>
          </aside>
        )}
        <main>
          <h1>{sections.find(({ id }) => id === section)?.name}</h1>
          {section === "workspace" && (
            <div className="grid gap-4 md:grid-cols-2">
              <article className="panel"><FileCode2 aria-hidden="true" /><h2>{ru.editor}</h2><p>{ru.editorPlan}</p><small>{ru.planned}</small></article>
              <article className="panel"><Box aria-hidden="true" /><h2>{ru.backplot}</h2><p>{ru.plotPlan}</p><small>{ru.planned}</small></article>
            </div>
          )}
          {section === "settings" && (
            <section className="panel">
              <p>{ru.theme} · Graphite</p>
              {settings && (
                <fieldset className="options" aria-label={ru.settings} disabled={saving}>
                  <label><input type="checkbox" checked={settings.compact} onChange={(event) => void save("compact", event.target.checked)} /> {ru.compact}</label>
                  <label><input type="checkbox" checked={settings.sidebar} onChange={(event) => void save("sidebar", event.target.checked)} /> {ru.sidebar}</label>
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
      <footer><span>{ru.local}</span><span role="status">{status}</span></footer>
    </div>
  );
}
