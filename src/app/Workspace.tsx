import { useEffect, useLayoutEffect, useMemo, useState, type CSSProperties } from "react";
import { Activity, PanelsTopLeft, Settings2, Workflow } from "lucide-react";
import { desktop, type Diagnostics, type Settings } from "../services/desktop";
import { LanguageContext, languages, messages, numberLocales, useLocale, type Language } from "../locales/locale";
import { themeMotionColors, themes, type MotionColors, type Theme } from "../styles/themes";
import { EditorWorkspace } from "../features/editor/EditorWorkspace";
import { openEncodings } from "../features/editor/model";

const sections = [
  { id: "workspace", icon: PanelsTopLeft },
  { id: "settings", icon: Settings2 },
  { id: "diagnostics", icon: Activity },
] as const;
type Section = (typeof sections)[number]["id"];

const clockOptions: Intl.DateTimeFormatOptions = {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
};

function LocalClock() {
  const { locale } = useLocale();
  const clockFormat = useMemo(() => new Intl.DateTimeFormat(locale, clockOptions), [locale]);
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
  const [status, setStatus] = useState<"saving" | "saved">();
  const [saving, setSaving] = useState(false);
  const language = settings?.language ?? "ru";
  const theme = settings?.theme ?? "graphite";
  const motionColors = useMemo(() => settings?.motionColors ?? themeMotionColors(theme), [settings?.motionColors, theme]);
  const copy = messages[language];
  useLayoutEffect(() => {
    document.documentElement.lang = numberLocales[language];
    document.documentElement.dataset.theme = theme;
  }, [language, theme]);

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
    if (next.theme !== settings.theme) next.motionColors = null;
    setSaving(true);
    setSettingsError("");
    setStatus("saving");
    try {
      await desktop.save(next);
      setSettings(next);
      setStatus("saved");
    } catch (error) {
      setStatus(undefined);
      setSettingsError(String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <LanguageContext.Provider value={language}>
    <div className="shell" data-compact={settings?.compact ?? false}>
      <header className="topbar">
        <div className="brand"><Workflow size={23} aria-hidden="true" /> AxisFlow</div>
        <nav className="tabs" aria-label={copy.navigation}>
          {sections.map(({ id, icon: Icon }) => (
            <button key={id} aria-current={section === id ? "page" : undefined} onClick={() => setSection(id)}>
              <Icon size={16} aria-hidden="true" /> {copy[id]}
            </button>
          ))}
        </nav>
      </header>
      <div className="body" style={{
        "--editor-font-size": `${settings?.editorFontSize ?? 14}px`,
        "--g-command": motionColors.g, "--m-command": motionColors.m,
      } as CSSProperties}>
        <main className={section === "workspace" ? "editor-main" : undefined}>
          <h1 className={section === "workspace" ? "sr-only" : undefined}>{copy[section]}</h1>
          <EditorWorkspace visible={section === "workspace"} showOutline={settings?.sidebar ?? true}
            openEncoding={settings?.openEncoding ?? null} motionColors={motionColors} />
          {section === "settings" && (
            <section className="panel settings-panel">
              {settings && (
                <fieldset className="options" aria-label={copy.settings} disabled={saving}>
                  <label><input type="checkbox" checked={settings.compact} onChange={(event) => void save("compact", event.target.checked)} /> {copy.compact}</label>
                  <label><input type="checkbox" checked={settings.sidebar} onChange={(event) => void save("sidebar", event.target.checked)} /> {copy.sidebar}</label>
                  <label>{copy.fontSize} <select value={settings.editorFontSize} onChange={(event) => void save("editorFontSize", Number(event.target.value))}>
                    {[12, 13, 14, 15, 16, 18, 20, 22].map((size) => <option key={size} value={size}>{size} px</option>)}
                  </select></label>
                  <label>{copy.editorUi.openEncoding} <select name="openEncoding" value={settings.openEncoding ?? "auto"} onChange={(event) => void save("openEncoding", openEncodings.find((encoding) => encoding === event.target.value) ?? null)}>
                    <option value="auto">{copy.editorUi.auto}</option>
                    {openEncodings.map((encoding) => <option key={encoding} value={encoding}>{copy.editorUi.formats[encoding]}</option>)}
                  </select></label>
                  <label>{copy.theme} <select name="theme" value={theme} onChange={(event) => void save("theme", event.target.value as Theme)}>
                    {Object.entries(themes).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                  </select></label>
                  <label>{copy.language} <select name="language" value={language} onChange={(event) => void save("language", event.target.value as Language)}>
                    {Object.entries(languages).map(([id, label]) => <option key={id} value={id} lang={id}>{label}</option>)}
                  </select></label>
                </fieldset>
              )}
              {settings && <form key={`${theme}:${Object.values(motionColors).join(":")}`} className="motion-color-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  const values = new FormData(event.currentTarget);
                  const colors: MotionColors = {
                    g: String(values.get("g")), m: String(values.get("m")),
                    rapid: String(values.get("rapid")), cut: String(values.get("cut")),
                  };
                  void save("motionColors", colors);
                }}>
                <fieldset disabled={saving}>
                  <legend>{copy.motionColors.title}</legend>
                  <div className="motion-color-fields">
                    {(["g", "m", "rapid", "cut"] as const).map((key) =>
                      <label key={key}>{copy.motionColors[key]} <input type="color" name={key} defaultValue={motionColors[key]} /></label>)}
                  </div>
                  <div className="motion-color-actions">
                    <button type="submit">{copy.motionColors.apply}</button>
                    <button type="reset" onClick={() => void save("motionColors", null)}>{copy.motionColors.reset}</button>
                  </div>
                </fieldset>
              </form>}
              {settingsError && <p role="alert">{settings ? copy.saveError : copy.loadError} · {settingsError}</p>}
              {!settings && (settingsError ? <button onClick={loadSettings}>{copy.retry}</button> : <p>{copy.loading}</p>)}
            </section>
          )}
          {section === "diagnostics" && (
            <section className="panel">
              {diagnostics ? (
                <dl>
                  <dt>{copy.version}</dt><dd>{diagnostics.version}</dd>
                  <dt>{copy.platform}</dt><dd>{diagnostics.os} / {diagnostics.arch}</dd>
                  <dt>{copy.log}</dt><dd>{diagnostics.logPath}</dd>
                </dl>
              ) : diagnosticsError ? (
                <><p role="alert">{copy.diagnosticsError} · {diagnosticsError}</p><button onClick={loadDiagnostics}>{copy.retry}</button></>
              ) : <p>{copy.loading}</p>}
            </section>
          )}
        </main>
      </div>
      <footer>
        <span>{copy.local}</span>
        <span role="status">{status && copy[status]}</span>
        <LocalClock />
      </footer>
    </div>
    </LanguageContext.Provider>
  );
}
