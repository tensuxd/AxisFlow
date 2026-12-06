import { Color, SRGBColorSpace } from "three";

export type Point = [number, number, number];
export type DisplayOffsets = (Point | null)[];
export const systems = [54, 55, 56, 57, 58, 59] as const;

export interface PlotRange {
  start: number;
  count: number;
  line: number;
  tool: number | null;
  order: number;
  workSystem: number | null;
  startSystem: number | null;
}

export interface PlotData {
  rapidSegments: number[];
  cutSegments: number[];
  rapidRanges: PlotRange[];
  cutRanges: PlotRange[];
  endMm: Point | null;
  endSystem: number | null;
}

const origin: Point = [0, 0, 0];
export const emptyOffsets: DisplayOffsets = systems.map(() => null);

interface PlaybackSegment {
  values: number[];
  index: number;
  end: number;
  offset: Point;
  tool: number | null;
  rapid: boolean;
  otherCount: number;
}

export interface PlaybackTrace {
  rapidCount: number;
  cutCount: number;
  partial?: { from: Point; rapid: boolean; tool: number | null };
}

interface PlaybackFrame {
  line: number;
  segments: PlaybackSegment[];
  length: number;
}

export function playbackFrames(data: PlotData, offsets: DisplayOffsets): PlaybackFrame[] {
  const ordered = [
    ...data.rapidRanges.map((range) => ({ range, values: data.rapidSegments })),
    ...data.cutRanges.map((range) => ({ range, values: data.cutSegments })),
  ].sort((a, b) => a.range.order - b.range.order);
  const frames: PlaybackFrame[] = [];
  let rapidCount = 0;
  let cutCount = 0;
  for (const { range, values } of ordered) {
    if (range.count === 0) continue;
    let frame = frames.at(-1);
    if (!frame || frame.line !== range.line) {
      frame = { line: range.line, length: 0, segments: [] };
      frames.push(frame);
    }
    const offset = offsetFor(offsets, range.workSystem);
    const rapid = values === data.rapidSegments;
    for (let segment = range.start; segment < range.start + range.count; segment++) {
      const index = segment * 6;
      frame.length += Math.hypot(
        values[index + 3] - values[index],
        values[index + 4] - values[index + 1],
        values[index + 5] - values[index + 2],
      );
      frame.segments.push({
        values, index, end: frame.length, offset, tool: range.tool,
        rapid, otherCount: rapid ? cutCount : rapidCount,
      });
      if (rapid) rapidCount++;
      else cutCount++;
    }
  }
  return frames;
}

export function playbackPose(frames: PlaybackFrame[], position: number) {
  const frameIndex = Math.max(0, Math.ceil(position) - 1);
  const frame = frames[frameIndex];
  if (!frame) return undefined;
  const progress = position - frameIndex;
  const distance = frame.length * progress;
  let low = 0;
  let high = frame.segments.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (frame.segments[middle].end < distance) low = middle + 1;
    else high = middle;
  }
  if (progress === 1) low = frame.segments.length - 1;
  const { values, index, end, offset, tool, rapid, otherCount } = frame.segments[low];
  const start = frame.segments[low - 1]?.end ?? 0;
  const ratio = progress === 1 ? 1 : end > start ? (distance - start) / (end - start) : 0;
  const display: Point = [0, 1, 2].map((axis) =>
    values[index + axis] + (values[index + axis + 3] - values[index + axis]) * ratio,
  ) as Point;
  const point: Point = [display[0] - offset[0], display[1] - offset[1], display[2] - offset[2]];
  const count = index / 6 + Number(ratio === 1);
  const trace: PlaybackTrace = {
    rapidCount: rapid ? count : otherCount,
    cutCount: rapid ? otherCount : count,
  };
  if (ratio > 0 && ratio < 1) {
    trace.partial = { from: [values[index], values[index + 1], values[index + 2]], rapid, tool };
  }
  return { line: frame.line, tool, display, point, trace };
}

export function toolColors(data: PlotData, base: string): Map<number | null, string> {
  const tools = new Set(data.cutRanges.map(({ tool }) => tool ?? null));
  const colors = new Map<number | null, string>();
  const sorted = Array.from(tools).filter((tool): tool is number => tool !== null).sort((a, b) => a - b);
  const color = new Color(base);
  const { h, s, l } = color.getHSL({ h: 0, s: 0, l: 0 }, SRGBColorSpace);
  if (tools.has(null)) colors.set(null, base);
  sorted.forEach((tool, index) => {
    const offset = index + Number(tools.has(null));
    colors.set(tool, offset === 0 ? base : `#${color
      .setHSL((h + offset * 0.381966) % 1, Math.max(0.48, s), Math.max(0.48, Math.min(l, 0.78)), SRGBColorSpace)
      .getHexString()}`);
  });
  return colors;
}

function offsetFor(offsets: DisplayOffsets, system: number | null): Point {
  return system === null ? origin : offsets[system - 54] ?? origin;
}

export function layoutPlot(data: PlotData, offsets: DisplayOffsets, showRapid: boolean) {
  let hiddenTransitions = 0;
  function batch(vertices: number[], ranges: PlotRange[], rapid = false) {
    if (!offsets.some((offset) => offset?.some((value) => value !== 0))) {
      return { vertices, ranges };
    }
    const shifted: number[] = [];
    const visible: PlotRange[] = [];
    for (const range of ranges) {
      const target = offsetFor(offsets, range.workSystem);
      const start = offsetFor(offsets, range.startSystem);
      // Leave a visible break between separated work systems on rapid transfers.
      // A cutting move still belongs to its active system as a whole.
      if (rapid && start.some((value, axis) => value !== target[axis])) {
        hiddenTransitions += 1;
        continue;
      }
      visible.push({ ...range, start: shifted.length / 6 });
      const end = (range.start + range.count) * 6;
      for (let index = range.start * 6; index < end; index++) {
        shifted.push(vertices[index] + target[index % 3]);
      }
    }
    return { vertices: shifted, ranges: visible };
  }

  const rapid = showRapid ? batch(data.rapidSegments, data.rapidRanges, true) : { vertices: [], ranges: [] };
  const cut = batch(data.cutSegments, data.cutRanges);
  const endOffset = offsetFor(offsets, data.endSystem);
  const endMm: Point | null = data.endMm ? [
    data.endMm[0] + endOffset[0], data.endMm[1] + endOffset[1], data.endMm[2] + endOffset[2],
  ] : null;
  return {
    rapidSegments: rapid.vertices, rapidRanges: rapid.ranges,
    cutSegments: cut.vertices, cutRanges: cut.ranges,
    endMm, endSystem: data.endSystem, hiddenTransitions,
  };
}

export function systemsInPlot(data: PlotData): number[] {
  const used = new Set<number>();
  for (const ranges of [data.rapidRanges, data.cutRanges]) {
    for (const { workSystem } of ranges) if (workSystem !== null) used.add(workSystem);
  }
  return systems.filter((system) => used.has(system));
}

export function spreadByX(data: PlotData): DisplayOffsets {
  const used = systemsInPlot(data);
  if (used.length < 2) return emptyOffsets;
  let min = Infinity;
  let max = -Infinity;
  for (const values of [data.cutSegments, data.rapidSegments]) {
    for (let index = 0; index < values.length; index += 3) {
      min = Math.min(min, values[index]);
      max = Math.max(max, values[index]);
    }
  }
  const width = max - min;
  const spacing = Math.min(100_000_000, Math.max(100, Math.ceil((width * 1.15 + 10) / 10) * 10));
  return systems.map((system) => {
    const index = used.indexOf(system);
    if (index < 1) return null;
    const direction = index % 2 === 1 ? 1 : -1;
    return [direction * Math.ceil(index / 2) * spacing, 0, 0];
  });
}

export function lineAtSegment(ranges: PlotRange[], segment: number): number | undefined {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const range = ranges[mid];
    if (segment < range.start) high = mid - 1;
    else if (segment >= range.start + range.count) low = mid + 1;
    else return range.line;
  }
}

export function segmentsForLine(data: PlotData, line: number | undefined): number[] {
  if (line === undefined) return [];
  const vertices: number[] = [];
  for (const [ranges, values] of [[data.rapidRanges, data.rapidSegments], [data.cutRanges, data.cutSegments]] as const) {
    for (const range of ranges) {
      if (range.line !== line) continue;
      const end = (range.start + range.count) * 6;
      for (let index = range.start * 6; index < end; index++) vertices.push(values[index]);
    }
  }
  return vertices;
}

export function lastMoveForLine(data: PlotData, line: number | undefined) {
  if (line === undefined) return undefined;
  let latest = -1;
  let move: { endpoint: number[]; tool: number | null } | undefined;
  for (const [ranges, vertices] of [[data.rapidRanges, data.rapidSegments], [data.cutRanges, data.cutSegments]] as const) {
    for (const range of ranges) {
      if (range.line !== line || range.order <= latest) continue;
      latest = range.order;
      const end = (range.start + range.count) * 6;
      move = { endpoint: vertices.slice(end - 3, end), tool: range.tool };
    }
  }
  return move;
}

export function endpointForLine(data: PlotData, line: number | undefined): number[] {
  return lastMoveForLine(data, line)?.endpoint ?? [];
}
