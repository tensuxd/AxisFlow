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
export const rapidColor = "#e8ae5c";
export const unknownToolColor = "#aebbc9";
const toolPalette = ["#64e5ce", "#9aafff", "#ff8fb8", "#b6dd75", "#c5a2ff", "#74caec", "#ffa087", "#e6a9dc"];

export function toolColors(data: PlotData): Map<number | null, string> {
  const tools = new Set(data.cutRanges.map(({ tool }) => tool ?? null));
  const colors = new Map<number | null, string>();
  const sorted = Array.from(tools).filter((tool): tool is number => tool !== null).sort((a, b) => a - b);
  sorted.forEach((tool, index) => {
    colors.set(tool, toolPalette[index] ?? `hsl(${Math.round(index * 137.508) % 360}, 70%, 73%)`);
  });
  if (tools.has(null)) colors.set(null, unknownToolColor);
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

export function endpointForLine(data: PlotData, line: number | undefined): number[] {
  if (line === undefined) return [];
  let latest = -1;
  let endpoint: number[] = [];
  for (const [ranges, vertices] of [[data.rapidRanges, data.rapidSegments], [data.cutRanges, data.cutSegments]] as const) {
    for (const range of ranges) {
      if (range.line !== line || range.order <= latest) continue;
      latest = range.order;
      const end = (range.start + range.count) * 6;
      endpoint = vertices.slice(end - 3, end);
    }
  }
  return endpoint;
}
