import { invoke } from "@tauri-apps/api/core";
import type { Text } from "@codemirror/state";
import { Box, ChevronDown, ChevronUp, Drill, Maximize, MoveHorizontal, RefreshCw, RotateCcw, Square, View, Zap } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "../../locales/locale";
import type { Messages } from "../../locales/ru";
import type { MotionColors } from "../../styles/themes";
import type { ProgramToolDimensions } from "./programTools";
import { ToolSettings } from "./ToolSettings";
import type { PlotSetup } from "./Backplot";
import { BackplotPlayback } from "./BackplotPlayback";
import type { WorkspaceLayout } from "./model";
import { emptyOffsets, endpointForLine, layoutPlot, spreadByX, systems, systemsInPlot, toolColors, type DisplayOffsets, type PlotData, type Point } from "./plotLayout";

type Profile = "generic" | "haas" | "fanuc" | "sinumerikIso";

function validationMessage(error: string, copy: Messages["cnc"]) {
  switch (error) {
    case "invalidLengths":
    case "invalidAuxiliary":
    case "invalidOffsets":
    case "invalidDimensions":
    case "invalidVariables":
      return copy[error];
    default:
      return error;
  }
}
interface Summary extends PlotData {
  status: "complete" | "partial" | "stopped" | "cancelled";
  rapid: number;
  linear: number;
  arcs: number;
  diagnostic: { line: number; column: number; code: string; detail: string } | null;
  assumptions: { workSystems: number[]; lengthRegisters: number[]; workSystemOverlap: boolean; cutterCompensation: boolean };
  drawingIncomplete: boolean;
}

function analysisOptions(profile: Profile, automaticPreview: boolean, programmedCoordinates: boolean, lengths: string, auxiliary: string, offsets: string) {
  const toolLengthsMm: Record<string, number> = {};
  for (const entry of (programmedCoordinates ? "" : lengths).trim().split(/\s+/).filter(Boolean)) {
    const match = /^(\d+)=([+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+))$/.exec(entry);
    if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) > 4294967295 || Number(match[1]) === 0) throw new Error("invalidLengths");
    const key = String(Number(match[1]));
    if (Object.hasOwn(toolLengthsMm, key)) throw new Error("invalidLengths");
    const value = Number(match[2].replace(",", "."));
    if (!Number.isFinite(value)) throw new Error("invalidLengths");
    toolLengthsMm[key] = value;
  }
  const auxiliaryMCodes = auxiliary.trim().split(/[\s,]+/).filter(Boolean).map((entry) => {
    if (!/^\d+$/.test(entry) || Number(entry) > 65535 || [17, 97, 98, 99].includes(Number(entry))) throw new Error("invalidAuxiliary");
    return Number(entry);
  });
  const workOffsetsMm: (number[] | null)[] = [automaticPreview ? null : [0, 0, 0], null, null, null, null, null];
  const used = new Set<number>();
  for (const row of offsets.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)) {
    const [system, ...xyz] = row.split(/\s+/);
    const index = Number(system) - 54;
    if (!/^5[4-9]$/.test(system) || xyz.length !== 3 || used.has(index)
      || xyz.some((value) => !/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(value))) throw new Error("invalidOffsets");
    used.add(index);
    const point = xyz.map((value) => Number(value.replace(",", ".")));
    if (!point.every(Number.isFinite)) throw new Error("invalidOffsets");
    workOffsetsMm[index] = point;
  }
  return { profile, automaticPreview, programmedCoordinates, toolLengthsMm, auxiliaryMCodes, workOffsetsMm };
}

const emptySetup: PlotSetup = {};

function dimensions(raw: string, size: number, positive: boolean): number[] | undefined {
  if (!raw.trim()) return undefined;
  const fields = raw.trim().split(/\s+/);
  const values = fields.map((field) => Number(field.replace(",", ".")));
  if (values.length !== size || values.some((value, index) =>
    !/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(fields[index])
      || !Number.isFinite(value) || Math.abs(value) > 1e9 || (positive && value <= 0)
  )) throw new Error("invalidDimensions");
  return values;
}

function macroOptions(raw: string): Record<string, number> {
  const variables: Record<string, number> = {};
  for (const entry of raw.trim().split(/\s+/).filter(Boolean)) {
    const match = /^#?(\d+)=([+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+))$/.exec(entry);
    if (!match) throw new Error("invalidVariables");
    const key = Number(match[1]);
    const value = Number(match[2].replace(",", "."));
    if (key === 0 || key > 4294967295 || !Number.isFinite(value) || Object.hasOwn(variables, key)) throw new Error("invalidVariables");
    variables[key] = value;
  }
  return variables;
}

export function CncAnalysis({ doc, jump, currentLine, offsets: displayOffsets, onOffsetsChange, layout, onLayoutChange, motionColors,
  toolDimensions, onToolDimensionsChange }: {
  doc: Text;
  jump: (line: number, focus?: boolean) => void;
  currentLine?: number;
  offsets: DisplayOffsets;
  onOffsetsChange: (offsets: DisplayOffsets) => void;
  layout: WorkspaceLayout;
  onLayoutChange: (patch: Partial<WorkspaceLayout>) => void;
  motionColors: MotionColors;
  toolDimensions: ProgramToolDimensions;
  onToolDimensionsChange: (value: ProgramToolDimensions) => void;
}) {
  const { text, locale } = useLocale();
  const copy = text.cnc;
  const coordinate = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 4, useGrouping: false }), [locale]);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [mode, setMode] = useState<"quick" | "advanced">("quick");
  const [profile, setProfile] = useState<Profile>("generic");
  const [result, setResult] = useState<{ doc: Text; summary: Summary; setup: PlotSetup }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [programmed, setProgrammed] = useState(false);
  const [automatic, setAutomatic] = useState(true);
  const [lengths, setLengths] = useState("");
  const [auxiliary, setAuxiliary] = useState("");
  const [offsets, setOffsets] = useState("");
  const [stock, setStock] = useState("");
  const [tool, setTool] = useState("");
  const [start, setStart] = useState("");
  const [variables, setVariables] = useState("");
  const [view, setView] = useState<"iso" | "top">("iso");
  const [reset, setReset] = useState(0);
  const [retry, setRetry] = useState(0);
  const { showRapid, showOriginAxes, diagnosticsOpen, displayOffsetsOpen, machineDataOpen } = layout;
  const [offsetRevision, setOffsetRevision] = useState(0);
  const [offsetError, setOffsetError] = useState(false);
  const request = useRef(0);
  const current = result?.doc === doc ? result : undefined;
  const summary = current?.summary;
  const issue = summary?.diagnostic;
  const plot = useMemo(() => summary && layoutPlot(summary, displayOffsets, showRapid), [summary, displayOffsets, showRapid]);
  const colors = useMemo(() => summary ? toolColors(summary, motionColors.cut) : new Map<number | null, string>(), [summary, motionColors.cut]);
  const usedSystems = useMemo(() => summary ? systemsInPlot(summary) : [], [summary]);
  const lineIsVisible = plot && [plot.cutRanges, plot.rapidRanges].some((ranges) => ranges.some((range) => range.line === currentLine));
  const lineWasCalculated = summary && [summary.cutRanges, summary.rapidRanges].some((ranges) => ranges.some((range) => range.line === currentLine));
  const frameEndpoint = summary && lineIsVisible ? endpointForLine(summary, currentLine) : [];
  const notices = [
    plot?.hiddenTransitions ? copy.hiddenTransitions : "",
    mode === "advanced" && programmed && summary ? copy.programmedResult : "",
    mode === "advanced" && auxiliary.trim() && summary ? copy.customResult : "",
    summary?.assumptions.workSystemOverlap ? copy.overlap : "",
    summary?.assumptions.cutterCompensation ? copy.cutterWarning : "",
    summary?.drawingIncomplete ? copy.drawingIncomplete : "",
  ].filter(Boolean);
  const assumed = summary ? [
    ...summary.assumptions.workSystems.map((number) => `G${number}`),
    ...summary.assumptions.lengthRegisters.map((number) => `H${number}`),
  ] : [];
  if (assumed.length) notices.push(`${copy.assumedOffsets} ${assumed.join(", ")}`);

  function changeDisplayOffset(system: number, axis: number, input: HTMLInputElement) {
    const raw = input.value.trim();
    const value = Number(raw.replace(",", "."));
    if ((raw && !/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(raw)) || !Number.isFinite(value) || Math.abs(value) > 1e9) {
      input.value = String(displayOffsets[system - 54]?.[axis] ?? 0);
      setOffsetError(true);
      return;
    }
    setOffsetError(false);
    input.value = String(value);
    if (value === (displayOffsets[system - 54]?.[axis] ?? 0)) return;
    onOffsetsChange(displayOffsets.map((offset, index) => {
      if (index !== system - 54) return offset;
      const next: Point = offset ? [...offset] : [0, 0, 0];
      next[axis] = value;
      return next.some((coordinate) => coordinate !== 0) ? next : null;
    }));
  }

  function replaceDisplayOffsets(offsets: DisplayOffsets) {
    setOffsetError(false);
    setOffsetRevision((revision) => revision + 1);
    onOffsetsChange(offsets);
  }

  useEffect(() => {
    if (mode !== "quick") return;
    const sequence = ++request.current;
    setError("");
    setBusy(doc.length > 0);
    if (!doc.length) return;
    const timer = window.setTimeout(() => {
      void invoke<Summary>("analyze_cnc", {
        source: doc.toString(),
        options: { profile, quickBackplot: true, workOffsetsMm: Array(6).fill(null) },
      }).then((summary) => {
        if (sequence === request.current) setResult({ doc, summary, setup: emptySetup });
      }, (error: unknown) => {
        if (sequence === request.current) setError(String(error));
      }).finally(() => {
        if (sequence === request.current) setBusy(false);
      });
    }, 220);
    return () => {
      window.clearTimeout(timer);
      if (sequence === request.current) request.current++;
    };
  }, [doc, mode, profile, retry]);

  useEffect(() => () => { request.current++; }, []);

  function invalidate() {
    request.current++;
    setResult(undefined);
    setError("");
    setBusy(false);
  }

  async function analyze() {
    if (mode === "quick") { setRetry((value) => value + 1); return; }
    const sequence = ++request.current;
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      const options = {
        ...analysisOptions(profile, automatic, programmed, lengths, auxiliary, offsets),
        startMm: dimensions(start, 3, false) ?? [0, 0, 0],
        macroVariables: macroOptions(variables),
      };
      const setup = { stock: dimensions(stock, 3, true) as Point | undefined, tool: dimensions(tool, 2, true) as PlotSetup["tool"] };
      const summary = await invoke<Summary>("analyze_cnc", { source: doc.toString(), options });
      if (sequence === request.current) setResult({ doc, summary, setup });
    } catch (error) {
      if (sequence === request.current) setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (sequence === request.current) setBusy(false);
    }
  }

  async function cancel() {
    invalidate();
    try {
      await invoke("cancel_cnc_analysis");
    } catch (error) {
      setError(String(error));
    }
  }

  return (
    <section id="backplot-pane" className="cnc-analysis" aria-label={copy.panel}>
      <div className="editor-actions backplot-toolbar">
        <select aria-label={copy.mode} value={mode} onChange={(event) => {
          invalidate();
          setMode(event.target.value === "advanced" ? "advanced" : "quick");
        }}>
          <option value="quick">Quick Backplot</option>
          <option value="advanced">Advanced Backplot</option>
        </select>
        <button type="button" onClick={() => void analyze()} disabled={busy || !doc.length}><RefreshCw size={16} aria-hidden="true" />{copy.run}</button>
        <button type="button" aria-pressed={view === "iso"} onClick={() => setView("iso")}><Box size={16} aria-hidden="true" />{copy.iso}</button>
        <button type="button" aria-pressed={view === "top"} onClick={() => setView("top")}><View size={16} aria-hidden="true" />{copy.top}</button>
        <button type="button" onClick={() => setReset((value) => value + 1)}><Maximize size={16} aria-hidden="true" />{copy.fit}</button>
        <button type="button" aria-pressed={showRapid} onClick={() => onLayoutChange({ showRapid: !showRapid })}><Zap size={16} aria-hidden="true" />G0</button>
        <button type="button" aria-haspopup="dialog" onClick={() => setToolsOpen(true)}><Drill size={16} aria-hidden="true" />{text.toolSettings.title}</button>
        <label className="plot-origin-setting"><input type="checkbox" checked={showOriginAxes}
          onChange={(event) => onLayoutChange({ showOriginAxes: event.target.checked })} />{copy.originAxes}</label>
        {busy && mode === "advanced" && <button type="button" onClick={() => void cancel()}><Square size={16} aria-hidden="true" />{copy.cancel}</button>}
      </div>
      <details className="plot-offsets" open={displayOffsetsOpen} onToggle={(event) => onLayoutChange({ displayOffsetsOpen: event.currentTarget.open })}>
        <summary>{copy.displayOffsets}</summary>
        <p>{copy.displayOffsetsHint}</p>
        <div className="plot-offset-grid">
          <span>{copy.workSystem}</span>
          {["X", "Y", "Z"].map((axis) => <span key={axis}>{axis} {copy.mm}</span>)}
          {systems.map((system) => (
            <div className="plot-offset-row" key={system} data-used={usedSystems.includes(system)}>
              <strong>G{system}</strong>
              {["X", "Y", "Z"].map((axis, index) => (
                <input key={axis + offsetRevision} aria-label={`G${system} ${axis}`} inputMode="decimal"
                  defaultValue={displayOffsets[system - 54]?.[index] ?? 0}
                  onBlur={(event) => changeDisplayOffset(system, index, event.currentTarget)}
                  onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
              ))}
            </div>
          ))}
        </div>
        {offsetError && <p role="alert">{copy.invalidDisplayOffset}</p>}
        <div className="plot-offset-actions">
          <button type="button" disabled={!summary || usedSystems.length < 2} onClick={() => summary && replaceDisplayOffsets(spreadByX(summary))}><MoveHorizontal size={16} aria-hidden="true" />{copy.spreadX}</button>
          <button type="button" onClick={() => replaceDisplayOffsets(emptyOffsets)}><RotateCcw size={16} aria-hidden="true" />{copy.resetDisplayOffsets}</button>
        </div>
      </details>
      {mode === "advanced" && <details className="cnc-options" open={machineDataOpen} onToggle={(event) => onLayoutChange({ machineDataOpen: event.currentTarget.open })}>
        <summary>{copy.machineData}</summary>
        <div className="editor-actions">
          <label>{copy.controller}<select value={profile} disabled={busy} onChange={(event) => {
            setProfile(event.target.value as Profile); invalidate();
          }}>
            <option value="generic">{copy.generic}</option>
            <option value="haas">Haas</option>
            <option value="fanuc">Fanuc</option>
            <option value="sinumerikIso">SINUMERIK ISO Milling</option>
          </select></label>
          <label><input name="automaticPreview" type="checkbox" checked={automatic} disabled={busy} onChange={(event) => { setAutomatic(event.target.checked); invalidate(); }} />{copy.automaticPreview}</label>
          <label><input name="programmedCoordinates" type="checkbox" checked={programmed} disabled={busy} onChange={(event) => { setProgrammed(event.target.checked); invalidate(); }} />{copy.programmed}</label>
          <label>{copy.lengths}<input name="lengths" value={lengths} disabled={busy || programmed} placeholder="1=125.4 2=89" onChange={(event) => { setLengths(event.target.value); invalidate(); }} /></label>
          <label>{copy.auxiliary}<input value={auxiliary} disabled={busy} placeholder="31, 33" onChange={(event) => { setAuxiliary(event.target.value); invalidate(); }} /></label>
          <label>{copy.offsets}<textarea rows={2} value={offsets} disabled={busy} placeholder={"55 100 0 16.4\n56 200 0 16.4"} onChange={(event) => { setOffsets(event.target.value); invalidate(); }} /></label>
          <label>{copy.start}<input value={start} disabled={busy} placeholder="0 0 0" onChange={(event) => { setStart(event.target.value); invalidate(); }} /></label>
          <label>{copy.stock}<input value={stock} disabled={busy} placeholder="100 80 20" onChange={(event) => { setStock(event.target.value); invalidate(); }} /></label>
          <label>{copy.tool}<input value={tool} disabled={busy} placeholder="10 50" onChange={(event) => { setTool(event.target.value); invalidate(); }} /></label>
          <label>{copy.variables}<input value={variables} disabled={busy} placeholder="#100=25 #101=5" onChange={(event) => { setVariables(event.target.value); invalidate(); }} /></label>
        </div>
      </details>}
      <div className="backplot-content">
        {current && plot ? <BackplotPlayback data={plot} setup={current.setup} view={view} reset={reset}
          currentLine={currentLine} onLine={jump} colors={colors} offsets={displayOffsets} showOriginAxes={showOriginAxes}
          rapidColor={motionColors.rapid} cutColor={motionColors.cut} toolDimensions={toolDimensions} />
          : <div className="backplot-viewport"><span>{busy ? copy.running : doc.length ? copy.run : copy.noMotion}</span></div>}
      </div>
      {(summary || error) && (
        <div className="backplot-readout">
          <button className="backplot-readout-toggle" type="button" aria-expanded={diagnosticsOpen}
            aria-controls="backplot-readout" aria-label={diagnosticsOpen ? copy.hideDiagnostics : copy.showDiagnostics}
            onClick={() => onLayoutChange({ diagnosticsOpen: !diagnosticsOpen })}>
            {diagnosticsOpen ? <ChevronUp size={23} strokeWidth={3} aria-hidden="true" />
              : <ChevronDown size={23} strokeWidth={3} aria-hidden="true" />}
          </button>
          <div id="backplot-readout" hidden={!diagnosticsOpen}>
            {summary && (
              <div className="cnc-result" role="status">
                <strong>{copy.status[summary.status]}</strong>
                  {currentLine !== undefined && <span className="backplot-frame">
                  {text.editorUi.line} {currentLine} · {lineIsVisible ? copy.framePosition
                    : lineWasCalculated ? copy.frameFiltered
                    : summary.status === "stopped" && issue && currentLine >= issue.line ? copy.frameNotCalculated : copy.frameNoMotion}
                  {frameEndpoint.length === 3 && ` · ${frameEndpoint.map((value, axis) => "XYZ"[axis] + " " + coordinate.format(value)).join("  ")} ${copy.mm}`}
                </span>}
                <div className="plot-key">
                  {showRapid && summary.rapid > 0 && <span><i aria-hidden="true" style={{ backgroundColor: motionColors.rapid }} />{copy.legend}</span>}
                  {Array.from(colors, ([tool, color]) => (
                    <span key={tool ?? "unknown"}><i aria-hidden="true" style={{ backgroundColor: color }} />
                      {tool === null ? copy.unknownTool : `T${tool}`}
                    </span>
                  ))}
                </div>
                <span>G0 · {summary.rapid} / G1 · {summary.linear} / G2–G3 · {summary.arcs}</span>
                {summary.endMm && <span>{copy.end} · {summary.endMm.map((value, axis) => "XYZ"[axis] + " " + coordinate.format(value)).join("  ")} {copy.mm}</span>}
              </div>
            )}
            {(notices.length > 0 || issue || error) && (
              <div className="cnc-diagnostics">
                <div id="backplot-diagnostics">
                  {notices.map((notice) => <p className="cnc-assumed-offsets" key={notice}>{notice}</p>)}
                  {issue && <button className="cnc-issue" type="button" onClick={() => jump(issue.line)}>
                    {text.editorUi.line} {issue.line} · {Object.hasOwn(copy.diagnostics, issue.code)
                      ? copy.diagnostics[issue.code as keyof typeof copy.diagnostics] : copy.failed}
                    {issue.detail && " · " + issue.detail}
                  </button>}
                  {error && <p className="editor-error" role="alert">{copy.failed} · {validationMessage(error, copy)}</p>}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {toolsOpen && <ToolSettings doc={doc} dimensions={toolDimensions} onSave={onToolDimensionsChange} onClose={() => setToolsOpen(false)} />}
    </section>
  );
}
