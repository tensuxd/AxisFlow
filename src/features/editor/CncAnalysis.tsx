import { invoke } from "@tauri-apps/api/core";
import type { Text } from "@codemirror/state";
import { useEffect, useRef, useState } from "react";
import { ru } from "../../locales/ru";

type Profile = "haas" | "fanuc" | "sinumerikIso";
interface Summary {
  status: "complete" | "stopped" | "cancelled";
  rapid: number;
  linear: number;
  arcs: number;
  endMm: [number, number, number] | null;
  diagnostic: { line: number; column: number; code: string; detail: string } | null;
  assumptions: { workSystems: number[]; lengthRegisters: number[] };
}

const copy = ru.cnc;
const coordinate = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 4, useGrouping: false });

function analysisOptions(profile: Profile, automaticPreview: boolean, programmedCoordinates: boolean, lengths: string, auxiliary: string, offsets: string) {
  const toolLengthsMm: Record<string, number> = {};
  for (const entry of (programmedCoordinates ? "" : lengths).trim().split(/\s+/).filter(Boolean)) {
    const match = /^(\d+)=([+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+))$/.exec(entry);
    if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) > 4294967295 || Number(match[1]) === 0) throw new Error(copy.invalidLengths);
    const key = String(Number(match[1]));
    if (Object.hasOwn(toolLengthsMm, key)) throw new Error(copy.invalidLengths);
    const value = Number(match[2].replace(",", "."));
    if (!Number.isFinite(value)) throw new Error(copy.invalidLengths);
    toolLengthsMm[key] = value;
  }
  const auxiliaryMCodes = auxiliary.trim().split(/[\s,]+/).filter(Boolean).map((entry) => {
    if (!/^\d+$/.test(entry) || Number(entry) > 65535 || [17, 97, 98, 99].includes(Number(entry))) throw new Error(copy.invalidAuxiliary);
    return Number(entry);
  });
  const workOffsetsMm: (number[] | null)[] = [automaticPreview ? null : [0, 0, 0], null, null, null, null, null];
  const used = new Set<number>();
  for (const row of offsets.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)) {
    const [system, ...xyz] = row.split(/\s+/);
    const index = Number(system) - 54;
    if (!/^5[4-9]$/.test(system) || xyz.length !== 3 || used.has(index)
      || xyz.some((value) => !/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(value))) throw new Error(copy.invalidOffsets);
    used.add(index);
    const point = xyz.map((value) => Number(value.replace(",", ".")));
    if (!point.every(Number.isFinite)) throw new Error(copy.invalidOffsets);
    workOffsetsMm[index] = point;
  }
  return { profile, automaticPreview, programmedCoordinates, toolLengthsMm, auxiliaryMCodes, workOffsetsMm };
}

export function CncAnalysis({ doc, jump }: { doc: Text; jump: (line: number) => void }) {
  const [profile, setProfile] = useState<Profile>("haas");
  const [result, setResult] = useState<{ doc: Text; profile: Profile; summary: Summary }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [programmed, setProgrammed] = useState(false);
  const [automatic, setAutomatic] = useState(true);
  const [lengths, setLengths] = useState("");
  const [auxiliary, setAuxiliary] = useState("");
  const [offsets, setOffsets] = useState("");
  const running = useRef(false);
  const summary = result?.doc === doc && result.profile === profile ? result.summary : undefined;
  const issue = summary?.diagnostic;

  useEffect(() => () => {
    if (running.current) void invoke("cancel_cnc_analysis").catch(() => undefined);
  }, []);

  async function analyze() {
    if (running.current) return;
    setBusy(true);
    running.current = true;
    setResult(undefined);
    setError("");
    try {
      const options = analysisOptions(profile, automatic, programmed, lengths, auxiliary, offsets);
      const summary = await invoke<Summary>("analyze_cnc", { source: doc.toString(), options });
      setResult({ doc, profile, summary });
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function cancel() {
    try {
      await invoke("cancel_cnc_analysis");
    } catch (error) {
      setError(String(error));
    }
  }

  return (
    <section className="cnc-analysis" aria-label={copy.panel}>
      <div className="editor-actions">
        <label>{copy.controller}<select value={profile} disabled={busy} onChange={(event) => {
          setProfile(event.target.value as Profile);
          setResult(undefined);
        }}>
          <option value="haas">Haas</option>
          <option value="fanuc">Fanuc</option>
          <option value="sinumerikIso">SINUMERIK ISO Milling</option>
        </select></label>
        <button type="button" onClick={() => void analyze()} disabled={busy}>{copy.run}</button>
        {busy && <button type="button" onClick={() => void cancel()}>{copy.cancel}</button>}
        <label><input type="checkbox" checked={programmed} disabled={busy} onChange={(event) => { setProgrammed(event.target.checked); setResult(undefined); }} />{copy.programmed}</label>
        <span className="cnc-assumptions">{copy.assumptions}</span>
      </div>
      <details className="cnc-options">
        <summary>{copy.machineData}</summary>
        <div className="editor-actions">
          <label><input name="automaticPreview" type="checkbox" checked={automatic} disabled={busy} onChange={(event) => { setAutomatic(event.target.checked); setResult(undefined); }} />{copy.automaticPreview}</label>
          <label>{copy.lengths}<input value={lengths} disabled={busy || programmed} placeholder="1=125.4 2=89" onChange={(event) => { setLengths(event.target.value); setResult(undefined); }} /></label>
          <label>{copy.auxiliary}<input value={auxiliary} disabled={busy} placeholder="31, 33" onChange={(event) => { setAuxiliary(event.target.value); setResult(undefined); }} /></label>
          <label>{copy.offsets}<textarea rows={2} value={offsets} disabled={busy} placeholder={"55 100 0 16.4\n56 200 0 16.4"} onChange={(event) => { setOffsets(event.target.value); setResult(undefined); }} /></label>
        </div>
      </details>
      {error && <p className="editor-error" role="alert">{copy.failed} · {error}</p>}
      {(busy || summary) && (
        <div className="cnc-result" role="status">
          {busy && <span>{copy.running}</span>}
          {summary && (
            <>
              <strong>{copy.status[summary.status]}</strong>
              {programmed && <span>{copy.programmedResult}</span>}
              {auxiliary.trim() && <span>{copy.customResult}</span>}
              <span>G0 · {summary.rapid} / G1 · {summary.linear} / G2–G3 · {summary.arcs}</span>
              {summary.endMm && <span>{copy.end} · {summary.endMm.map((value, axis) => "XYZ"[axis] + " " + coordinate.format(value)).join("  ")} {copy.mm}</span>}
              {(summary.assumptions.workSystems.length > 0 || summary.assumptions.lengthRegisters.length > 0) && (
                <span className="cnc-assumed-offsets">
                  {copy.assumedOffsets} {[...summary.assumptions.workSystems.map((number) => `G${number}`), ...summary.assumptions.lengthRegisters.map((number) => `H${number}`)].join(", ")}
                </span>
              )}
              {issue && (
                <button className="cnc-issue" type="button" onClick={() => jump(issue.line)}>
                  {ru.editorUi.line} {issue.line} · {copy.diagnostics[issue.code] ?? copy.failed}
                  {issue.detail && " · " + issue.detail}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
