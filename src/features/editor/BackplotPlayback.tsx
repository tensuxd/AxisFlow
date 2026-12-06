import { Pause, Play, RotateCcw, SkipBack, SkipForward } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "../../locales/locale";
import { Backplot, type PlotProps } from "./Backplot";
import { playbackFrames, playbackPose, type DisplayOffsets } from "./plotLayout";

const speeds = [0.25, 0.5, 1, 2, 4];
const framesPerSecond = 5;

export function BackplotPlayback({ offsets, onLine, ...plot }: Omit<PlotProps, "onLine"> & {
  offsets: DisplayOffsets;
  onLine: (line: number, focus?: boolean) => void;
}) {
  const { text, locale } = useLocale();
  const copy = text.cnc;
  const coordinate = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 3, useGrouping: false }), [locale]);
  const { data, currentLine } = plot;
  const frames = useMemo(() => playbackFrames(data, offsets), [data, offsets]);
  const [position, setPosition] = useState<number>();
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const positionRef = useRef<number>(undefined);
  const activeLine = useRef<number>(undefined);
  const editor = useRef({ currentLine, onLine });
  useLayoutEffect(() => { editor.current = { currentLine, onLine }; }, [currentLine, onLine]);

  const clear = useCallback(() => {
    setPlaying(false);
    setPosition(undefined);
    positionRef.current = undefined;
    activeLine.current = undefined;
  }, []);
  useLayoutEffect(clear, [frames, clear]);
  useLayoutEffect(() => {
    if (activeLine.current !== currentLine) clear();
  }, [currentLine, clear]);

  const seek = useCallback((next: number) => {
    const bounded = Math.min(frames.length, Math.max(0, next));
    const pose = playbackPose(frames, bounded);
    if (!pose) return;
    positionRef.current = bounded;
    setPosition(bounded);
    if (pose.line !== activeLine.current) {
      activeLine.current = pose.line;
      if (pose.line !== editor.current.currentLine) editor.current.onLine(pose.line, false);
    }
  }, [frames]);

  useEffect(() => {
    if (!playing) return;
    let timer: number;
    let previous: number | undefined;
    function tick(now: number) {
      const elapsed = previous === undefined ? 0 : Math.min(now - previous, 100);
      previous = now;
      const next = (positionRef.current ?? 0) + elapsed * framesPerSecond * speed / 1000;
      seek(next);
      if (next >= frames.length) setPlaying(false);
      else timer = requestAnimationFrame(tick);
    }
    timer = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(timer);
  }, [frames, playing, seek, speed]);

  const selectedIndex = position === undefined ? frames.findIndex(({ line }) => line === currentLine) : -1;
  const cursor = position ?? Math.max(0, selectedIndex + 1);
  const pose = playbackPose(frames, cursor);
  const showPose = position !== undefined || selectedIndex >= 0;
  const step = (direction: -1 | 1) => {
    setPlaying(false);
    seek(direction < 0 ? Math.ceil(cursor) - 1 : Math.floor(cursor) + 1);
  };

  return <>
    <Backplot {...plot} playback={position === undefined ? undefined : pose} onLine={(line) => {
      clear();
      onLine(line);
    }} />
    {pose && <div className="backplot-playback" role="group" aria-label={copy.playback}>
      <button type="button" disabled={cursor === 0} aria-label={copy.previousFrame} title={copy.previousFrame} onClick={() => step(-1)}>
        <SkipBack size={16} aria-hidden="true" />
      </button>
      <button type="button" aria-label={playing ? copy.pausePlayback : copy.playPlayback}
        title={playing ? copy.pausePlayback : copy.playPlayback} onClick={() => {
          if (playing) setPlaying(false);
          else {
            seek(cursor === frames.length ? 0 : position ?? Math.max(0, selectedIndex));
            setPlaying(true);
          }
        }}>
        {playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
      </button>
      <button type="button" disabled={cursor === frames.length} aria-label={copy.nextFrame} title={copy.nextFrame} onClick={() => step(1)}>
        <SkipForward size={16} aria-hidden="true" />
      </button>
      <button type="button" disabled={position === undefined} aria-label={copy.fullPath} title={copy.fullPath} onClick={clear}>
        <RotateCcw size={16} aria-hidden="true" />
      </button>
      <input type="range" aria-label={copy.timeline} aria-valuetext={`${text.editorUi.line} ${pose.line}`}
        min={0} max={frames.length} step="any" value={cursor}
        onChange={(event) => { setPlaying(false); seek(event.target.valueAsNumber); }} />
      <select aria-label={copy.playbackSpeed} title={copy.playbackSpeed} value={speed}
        onChange={(event) => setSpeed(Number(event.target.value))}>
        {speeds.map((rate) => <option key={rate} value={rate}>{coordinate.format(rate)}×</option>)}
      </select>
      <span className="playback-position">{showPose ?
        <>
        {text.editorUi.line} {pose.line} · {pose.tool === null ? copy.unknownTool : `T${pose.tool}`} · {pose.point.map((value, axis) =>
          `${"XYZ"[axis]} ${coordinate.format(value)}`).join("  ")} {copy.mm}
        </> : `XYZ — ${copy.mm}`}</span>
    </div>}
  </>;
}
