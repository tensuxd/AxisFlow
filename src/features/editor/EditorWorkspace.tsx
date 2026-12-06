import { basicSetup } from "codemirror";
import { Compartment, EditorState, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { gotoLine, openSearchPanel } from "@codemirror/search";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Box, ChevronLeft, ChevronRight, Crosshair, FileDown, FilePlus, FolderOpen, ListTree, Save, Search, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useLocale } from "../../locales/locale";
import type { Messages } from "../../locales/ru";
import type { MotionColors } from "../../styles/themes";
import type { ProgramToolDimensions } from "./programTools";
import { gcode, gcodeColors, programOutline } from "./gcode";
import { CncAnalysis } from "./CncAnalysis";
import { emptyOffsets, type DisplayOffsets } from "./plotLayout";
import { defaultLayout, files, type DocumentData, type Draft, type Encoding, type Endings, type Format, type OpenEncoding, type WorkspaceLayout } from "./model";

const editorLocale = new Compartment();
const encodings: Encoding[] = ["utf8", "utf8Bom", "windows1251", "windows1252"];
const endings: Endings[] = ["lf", "crLf", "cr"];
const defaultFormat: Format = { encoding: "utf8", endings: "crLf" };
const tabLimit = 20;

interface Tab {
  id: string;
  title: string;
  format: Format;
  state: EditorState;
  baseline?: Text;
  plotOffsetsMm: DisplayOffsets;
  toolDimensions: ProgramToolDimensions;
}

const dirty = (tab: Tab) => !tab.baseline || !tab.baseline.eq(tab.state.doc);

function snapshot(tab: Tab): Draft {
  return {
    id: tab.id, title: tab.title, format: tab.format, text: tab.state.doc.toString(),
    dirty: dirty(tab), cursor: tab.state.selection.main.head,
    plotOffsetsMm: tab.plotOffsetsMm,
    toolDimensions: tab.toolDimensions,
  };
}

function editorLabels(copy: Messages["editorUi"]) {
  return [EditorState.phrases.of(copy.codeMirrorPhrases), EditorView.contentAttributes.of({ "aria-label": copy.code })];
}

function makeTab(copy: Messages["editorUi"], file: DocumentData, changed: boolean, draft?: Draft): Tab {
  const cursor = draft?.cursor ?? 0;
  const state = EditorState.create({
    doc: file.text,
    selection: { anchor: Math.max(0, Math.min(file.text.length, cursor)) },
    extensions: [
      basicSetup, gcode, gcodeColors,
      EditorView.theme({}, { dark: true }),
      editorLocale.of(editorLabels(copy)),
    ],
  });
  return {
    id: file.id, title: file.title, format: file.format, state, baseline: changed ? undefined : state.doc,
    plotOffsetsMm: draft?.plotOffsetsMm ?? emptyOffsets, toolDimensions: draft?.toolDimensions ?? {},
  };
}

export function EditorWorkspace({ visible, showOutline, openEncoding, motionColors }: {
  visible: boolean; showOutline: boolean; openEncoding: OpenEncoding | null; motionColors: MotionColors;
}) {
  const { text } = useLocale();
  const copy = text.editorUi;
  const tabs = useRef(new Map<string, Tab>());
  const active = useRef<string | null>(null);
  const view = useRef<EditorView | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const unsynced = useRef(false);
  const writableSession = useRef(false);
  const writing = useRef<Promise<void>>(Promise.resolve());
  const [activeId, setActiveId] = useState<string | null>(null);
  const [revision, redraw] = useState(0);
  const [ready, setReady] = useState(false);
  const [restored, setRestored] = useState(false);
  const [busy, setBusy] = useState(false);
  const [layout, setLayout] = useState(defaultLayout);
  const layoutRef = useRef(defaultLayout);
  const { outlineCollapsed, backplotOpen: analysisOpen, editorShare } = layout;
  const paneDrag = useRef<{ startX: number; share: number; width: number }>(undefined);
  const [saveOptions, setSaveOptions] = useState<Format>();
  const [closeId, setCloseId] = useState<string>();
  const [error, setError] = useState("");
  const [sessionError, setSessionError] = useState<"sessionReadError" | "sessionWriteError" | "sessionCloseError">();
  const [closeBlocked, setCloseBlocked] = useState(false);
  const [status, setStatus] = useState<"saved">();
  const [outline, setOutline] = useState<ReturnType<typeof programOutline>>({ items: [], truncated: false });
  const current = activeId ? tabs.current.get(activeId) : undefined;

  function resizePanes(share: number) {
    updateLayout({ editorShare: Math.max(18, Math.min(82, share)) });
  }

  function updateLayout(patch: Partial<WorkspaceLayout>) {
    if (Object.entries(patch).every(([key, value]) => layoutRef.current[key as keyof WorkspaceLayout] === value)) return;
    const next = { ...layoutRef.current, ...patch };
    layoutRef.current = next;
    setLayout(next);
    scheduleSessionSave();
  }

  function report(error: unknown) {
    setError(String(error));
  }

  function flushSession() {
    clearTimeout(timer.current);
    writing.current = writing.current.catch(() => undefined).then(async () => {
      if (!unsynced.current) return;
      if (!writableSession.current) throw new Error(copy.sessionReadError);
      unsynced.current = false;
      const session = { activeId: active.current, drafts: Array.from(tabs.current.values(), snapshot), workspaceLayout: layoutRef.current };
      try {
        await files.persist(session);
        setSessionError(undefined);
      } catch (error) {
        unsynced.current = true;
        setSessionError("sessionWriteError");
        throw error;
      }
    });
    return writing.current;
  }

  function markChanged() {
    redraw((value) => value + 1);
    scheduleSessionSave();
  }

  function scheduleSessionSave() {
    unsynced.current = true;
    clearTimeout(timer.current);
    if (!restored) return;
    timer.current = setTimeout(() => void flushSession().catch(() => undefined), 350);
  }

  function activate(id: string | null) {
    active.current = id;
    setActiveId(id);
    markChanged();
  }

  useEffect(() => {
    void files.restore().then((session) => {
      if (session) {
        const savedLayout = { ...defaultLayout, ...session.workspaceLayout };
        savedLayout.editorShare = Math.max(18, Math.min(82, savedLayout.editorShare));
        layoutRef.current = savedLayout;
        setLayout(savedLayout);
        for (const draft of session.drafts) tabs.current.set(draft.id, makeTab(copy, draft, draft.dirty, draft));
        const id = session.activeId && tabs.current.has(session.activeId)
          ? session.activeId : tabs.current.keys().next().value ?? null;
        active.current = id;
        setActiveId(id);
      }
      writableSession.current = true;
      setRestored(true);
    }, () => setSessionError("sessionReadError")).finally(() => setReady(true));
    return () => clearTimeout(timer.current);
  }, []);

  useEffect(() => {
    const subscription = getCurrentWindow().onCloseRequested(async (event) => {
      if (busyRef.current) {
        event.preventDefault();
        return;
      }
      try {
        await flushSession();
      } catch {
        event.preventDefault();
        setCloseBlocked(true);
      }
    });
    void subscription.catch(() => setSessionError("sessionCloseError"));
    return () => { void subscription.then((unlisten) => unlisten(), () => undefined); };
  }, []);

  useLayoutEffect(() => {
    if (!ready) return;
    for (const tab of tabs.current.values()) {
      const transaction = tab.state.update({ effects: editorLocale.reconfigure(editorLabels(copy)) });
      if (view.current?.state === tab.state) view.current.dispatch(transaction);
      else tab.state = transaction.state;
    }
  }, [copy, ready]);

  useLayoutEffect(() => {
    if (!activeId || !host.current) return;
    const tab = tabs.current.get(activeId);
    if (!tab) return;
    const editor = new EditorView({
      state: tab.state,
      parent: host.current,
      dispatchTransactions(transactions, editorView) {
        editorView.update(transactions);
        tab.state = editorView.state;
        if (transactions.some((transaction) => transaction.docChanged || transaction.selection)) markChanged();
      },
    });
    view.current = editor;
    editor.focus();
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, [activeId, restored]);

  useEffect(() => {
    if (visible) view.current?.requestMeasure();
  }, [visible]);

  useEffect(() => {
    if (!current || !showOutline || outlineCollapsed) {
      setOutline({ items: [], truncated: false });
      return;
    }
    const timeout = setTimeout(() => setOutline(programOutline(current.state.doc)), 160);
    return () => clearTimeout(timeout);
  }, [current, revision, showOutline, outlineCollapsed]);

  async function run(operation: () => Promise<void>) {
    if (!ready || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setStatus(undefined);
    try {
      await operation();
    } catch (error) {
      report(error);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function newTab() {
    if (!ready || busyRef.current) return;
    if (tabs.current.size >= tabLimit) { report("tabLimit"); return; }
    const id = crypto.randomUUID();
    const used = new Set(Array.from(tabs.current.values(), (tab) => tab.title));
    let title: string = copy.newName;
    for (let index = 2; used.has(title); index++) {
      title = copy.newName.replace(".nc", ` ${index}.nc`);
    }
    tabs.current.set(id, makeTab(copy, { id, title, format: defaultFormat, text: "" }, true));
    activate(id);
  }

  function openTab() {
    void run(async () => {
      if (tabs.current.size >= tabLimit) throw "tabLimit";
      const file = await files.open(crypto.randomUUID(), openEncoding);
      if (!file) return;
      if (!tabs.current.has(file.id)) tabs.current.set(file.id, makeTab(copy, file, false));
      activate(file.id);
    });
  }

  function saveTab(as = false, format?: Format) {
    if (!current) return;
    void run(async () => {
      const draft = snapshot(current);
      const savedDoc = current.state.doc;
      const file = await files.save({ ...draft, format: format ?? draft.format }, as);
      if (!file) return;
      current.title = file.title;
      current.format = file.format;
      current.baseline = savedDoc;
      setSaveOptions(undefined);
      setStatus("saved");
      markChanged();
    });
  }

  function closeTab(id: string, confirmed = false) {
    const tab = tabs.current.get(id);
    if (!tab || busyRef.current) return;
    if (!confirmed && dirty(tab)) { setCloseId(id); return; }
    void run(async () => {
      await files.close(id);
      const ids = Array.from(tabs.current.keys());
      const index = ids.indexOf(id);
      tabs.current.delete(id);
      if (active.current === id) activate(ids[index + 1] ?? ids[index - 1] ?? null);
      else markChanged();
      setCloseId(undefined);
    });
  }

  useEffect(() => {
    if (!visible) return;
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || closeId || saveOptions) return;
      switch (event.key.toLowerCase()) {
        case "n": event.preventDefault(); newTab(); break;
        case "o": event.preventDefault(); openTab(); break;
        case "s":
          event.preventDefault();
          if (event.shiftKey) {
            if (current) setSaveOptions({ ...current.format, endings: current.format.endings === "mixed" ? "crLf" : current.format.endings });
          } else saveTab();
          break;
        default: break;
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });

  function jump(line: number, focus = true) {
    const editor = view.current;
    if (!editor || line > editor.state.doc.lines) return;
    const { from } = editor.state.doc.line(line);
    editor.dispatch({ selection: { anchor: from }, scrollIntoView: true });
    if (focus) editor.focus();
  }

  const cursorLine = current?.state.doc.lineAt(current.state.selection.main.head);
  return (
    <section className="editor-workspace" aria-label={text.editor} hidden={!visible}>
      <div className="editor-actions">
        <button disabled={!ready || busy || Boolean(saveOptions || closeId)} onClick={newTab}><FilePlus size={16} aria-hidden="true" />{copy.new}</button>
        <button disabled={!ready || busy || Boolean(saveOptions || closeId)} onClick={openTab}><FolderOpen size={16} aria-hidden="true" />{copy.open}</button>
        <button disabled={!current || busy || Boolean(saveOptions || closeId)} onClick={() => saveTab()}><Save size={16} aria-hidden="true" />{copy.save}</button>
        <button disabled={!current || busy || Boolean(saveOptions || closeId)} onClick={() => current && setSaveOptions({ ...current.format, endings: current.format.endings === "mixed" ? "crLf" : current.format.endings })}><FileDown size={16} aria-hidden="true" />{copy.saveAs}</button>
        <button disabled={!current} onClick={() => view.current && openSearchPanel(view.current)}><Search size={16} aria-hidden="true" />{copy.search}</button>
        <button disabled={!current} onClick={() => view.current && gotoLine(view.current)}><Crosshair size={16} aria-hidden="true" />{copy.goTo}</button>
        <button type="button" disabled={!current} aria-expanded={analysisOpen && Boolean(current)} onClick={() => updateLayout({ backplotOpen: !analysisOpen })}><Box size={16} aria-hidden="true" />{text.cnc.panel}</button>
      </div>
      {error && <p className="editor-error" role="alert">{Object.hasOwn(copy.errors, error) ? copy.errors[error as keyof typeof copy.errors] : error}</p>}
      {sessionError && <p className="editor-error" role="alert">{copy[sessionError]}</p>}
      {closeBlocked && (
        <div className="editor-actions editor-prompt">
          <button onClick={() => void getCurrentWindow().destroy().catch(report)}>{copy.exitWithoutDrafts}</button>
          <button onClick={() => setCloseBlocked(false)}>{copy.cancel}</button>
        </div>
      )}
      {saveOptions && (
        <div className="editor-actions editor-prompt" role="group" aria-label={copy.saveAs}>
          <label>{copy.encoding}<select value={saveOptions.encoding} onChange={(event) => setSaveOptions({ ...saveOptions, encoding: event.target.value as Encoding })}>
            {encodings.map((encoding) => <option key={encoding} value={encoding}>{copy.formats[encoding]}</option>)}
          </select></label>
          <label>{copy.endings}<select value={saveOptions.endings} onChange={(event) => setSaveOptions({ ...saveOptions, endings: event.target.value as Endings })}>
            {endings.map((ending) => <option key={ending} value={ending}>{copy.formats[ending]}</option>)}
          </select></label>
          <button disabled={busy} onClick={() => saveTab(true, saveOptions)}>{copy.choosePath}</button>
          <button disabled={busy} onClick={() => setSaveOptions(undefined)}>{copy.cancel}</button>
        </div>
      )}
      {closeId && (
        <div className="editor-actions editor-prompt" role="group" aria-label={copy.unsaved}>
          <span>{copy.unsaved} · {tabs.current.get(closeId)?.title}</span>
          <button disabled={busy} onClick={() => closeTab(closeId, true)}>{copy.discard}</button>
          <button disabled={busy} onClick={() => setCloseId(undefined)}>{copy.cancel}</button>
        </div>
      )}
      {tabs.current.size > 0 && (
        <div className="document-tabs" aria-label={copy.documents}>
          {Array.from(tabs.current.values(), (tab) => (
            <div key={tab.id} className="document-tab" data-active={tab.id === activeId}>
              <button disabled={busy || Boolean(saveOptions || closeId)} aria-current={tab.id === activeId ? "page" : undefined} onClick={() => activate(tab.id)}>
                {tab.title}{dirty(tab) && <span title={copy.unsaved} aria-label={copy.unsaved}>●</span>}
              </button>
              <button disabled={busy || Boolean(saveOptions || closeId)} aria-label={copy.close + " " + tab.title} onClick={() => closeTab(tab.id)}><X size={14} /></button>
            </div>
          ))}
        </div>
      )}
      {current ? (
        <div className={analysisOpen ? "editor-split with-backplot" : "editor-split"}
          style={analysisOpen ? { "--editor-share": editorShare, "--backplot-share": 100 - editorShare } as CSSProperties : undefined}>
          <div className="code-host" id="source-editor-pane" ref={host} />
          {analysisOpen && (
            <div className="pane-resizer" role="separator" tabIndex={0} aria-orientation="vertical"
              aria-label={copy.resizePanes} aria-controls="source-editor-pane backplot-pane"
              aria-valuemin={18} aria-valuemax={82} aria-valuenow={Math.round(editorShare)}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                const editorWidth = host.current?.getBoundingClientRect().width ?? 0;
                const width = editorWidth + (event.currentTarget.nextElementSibling?.getBoundingClientRect().width ?? 0);
                if (!width) return;
                paneDrag.current = { startX: event.clientX, share: editorWidth * 100 / width, width };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                const drag = paneDrag.current;
                if (drag && event.currentTarget.hasPointerCapture(event.pointerId)) {
                  resizePanes(drag.share + (event.clientX - drag.startX) * 100 / drag.width);
                }
              }}
              onLostPointerCapture={() => { paneDrag.current = undefined; }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                resizePanes(editorShare + (event.key === "ArrowLeft" ? -4 : 4));
              }} />
          )}
          {analysisOpen && <CncAnalysis key={current.id} doc={current.state.doc} jump={jump} currentLine={cursorLine?.number}
            layout={layout} onLayoutChange={updateLayout} motionColors={motionColors}
            toolDimensions={current.toolDimensions} onToolDimensionsChange={(dimensions) => {
              current.toolDimensions = dimensions;
              markChanged();
            }}
            offsets={current.plotOffsetsMm} onOffsetsChange={(offsets) => {
              current.plotOffsetsMm = offsets;
              markChanged();
            }} />}
          {showOutline && (
            <aside className="outline" data-collapsed={outlineCollapsed} aria-label={copy.outline}>
              <div className="outline-header">
                <h2>{!outlineCollapsed && <ListTree size={16} aria-hidden="true" />}{copy.outline}</h2>
                <button className="outline-toggle" type="button" aria-expanded={!outlineCollapsed}
                  aria-controls="program-outline-content"
                  aria-label={outlineCollapsed ? copy.expandOutline : copy.collapseOutline}
                  title={outlineCollapsed ? copy.expandOutline : copy.collapseOutline}
                  onClick={() => updateLayout({ outlineCollapsed: !outlineCollapsed })}>
                  {outlineCollapsed ? <ChevronLeft size={18} aria-hidden="true" /> : <ChevronRight size={18} aria-hidden="true" />}
                </button>
              </div>
              <div id="program-outline-content" hidden={outlineCollapsed}>
                <p>{copy.outlineNote}</p>
                {outline.items.map(({ line, kind, code, comment }, index) => (
                  <button key={index} className="outline-item" onClick={() => jump(line)} title={comment}>
                    <span className={kind === "block" ? "gcode-block-number" : undefined}>{code}</span><small>{line}</small>{comment && <span>{comment}</span>}
                  </button>
                ))}
                {outline.truncated && <p>{copy.outlineLimit}</p>}
              </div>
            </aside>
          )}
        </div>
      ) : <div className="editor-empty">{ready ? copy.empty : text.loading}</div>}
      <div className="editor-status" role="status">
        {current && cursorLine && <span>{copy.line} {cursorLine.number}, {copy.column} {current.state.selection.main.head - cursorLine.from + 1} · {copy.formats[current.format.encoding]} · {copy.formats[current.format.endings]}</span>}
        <span>{busy ? text.loading : status && copy[status]}</span>
      </div>
    </section>
  );
}
