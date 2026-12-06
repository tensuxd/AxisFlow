import assert from "node:assert/strict";
import test from "node:test";
import { Text } from "@codemirror/state";
import { emptyOffsets, endpointForLine, layoutPlot, lineAtSegment, playbackFrames, playbackPose, segmentsForLine, spreadByX, toolColors } from "../src/features/editor/plotLayout.ts";
import { programTools, toolDimension } from "../src/features/editor/programTools.ts";
import { themeMotionColors } from "../src/styles/themes.ts";

test("reads tool names from a program header, change blocks and a plain tool list", () => {
  const program = Text.of([
    "(T01 N1 FREZA 63.0)",
    "N5 T1 M6 (SECOND DESCRIPTION)",
    "N30T2M06 (63 mm face mill)",
    "T3 FREZA 12",
    "; T4 DRILL 8",
    "G0 X0 (SKIP T99)",
    "T5",
    "T6.5",
  ]);
  assert.deepEqual(programTools(program), [
    { position: 1, name: "FREZA 63.0" },
    { position: 2, name: "63 mm face mill" },
    { position: 3, name: "FREZA 12" },
    { position: 4, name: "DRILL 8" },
    { position: 5, name: "" },
  ]);
  assert.equal(toolDimension("63,5"), 63.5);
  assert.equal(toolDimension(" "), undefined);
  assert.ok(Number.isNaN(toolDimension("-3")));
});

test("playback uses motion order and steps through a whole source frame across a rapid and cut", () => {
  const data = {
    rapidSegments: [10, 5, 0, 10, 5, 2],
    rapidRanges: [{ start: 0, count: 1, line: 6, order: 1, tool: 2, workSystem: 54, startSystem: 54 }],
    cutSegments: [0, 0, 0, 4, 0, 0, 10, 5, 2, 10, 5, 0],
    cutRanges: [
      { start: 0, count: 1, line: 3, order: 0, tool: 1, workSystem: 54, startSystem: 54 },
      { start: 1, count: 1, line: 6, order: 2, tool: 2, workSystem: 54, startSystem: 54 },
    ],
    endMm: [10, 5, 0], endSystem: 54,
  };
  const offsets = [[100, 0, 0]];
  const frames = playbackFrames(layoutPlot(data, offsets, true), offsets);
  assert.deepEqual(frames.map(({ line }) => line), [3, 6]);
  assert.deepEqual(playbackPose(frames, 0)?.trace, { rapidCount: 0, cutCount: 0 });
  assert.deepEqual(playbackPose(frames, 1)?.point, [4, 0, 0]);
  assert.deepEqual(playbackPose(frames, 1.25), {
    line: 6, tool: 2, point: [10, 5, 1], display: [110, 5, 1],
    trace: { rapidCount: 0, cutCount: 1, partial: { from: [110, 5, 0], rapid: true, tool: 2 } },
  });
  assert.deepEqual(playbackPose(frames, 1.75)?.trace, {
    rapidCount: 1, cutCount: 1, partial: { from: [110, 5, 2], rapid: false, tool: 2 },
  });
  assert.deepEqual(playbackPose(frames, 2)?.trace, { rapidCount: 1, cutCount: 2 });
  assert.deepEqual(playbackPose(frames, 2)?.point, [10, 5, 0]);
  const cutsOnly = playbackFrames(layoutPlot(data, offsets, false), offsets);
  assert.deepEqual(playbackPose(cutsOnly, 1.25)?.point, [10, 5, 1.5]);
  assert.equal(playbackPose([], 0), undefined);
});

const program = {
  rapidSegments: [10, 0, 0, 2, 0, 0, 2, 0, 0, 2, 0, 3],
  rapidRanges: [
    { start: 0, count: 1, line: 2, workSystem: 55, startSystem: 54 },
    { start: 1, count: 1, line: 3, workSystem: 55, startSystem: 55 },
  ],
  cutSegments: [0, 0, 0, 10, 0, 0, 2, 0, 3, 2, 4, 3, 2, 4, 3, 3, 4, 3],
  cutRanges: [
    { start: 0, count: 1, line: 1, workSystem: 54, startSystem: 54 },
    { start: 1, count: 1, line: 4, workSystem: 55, startSystem: 55 },
    { start: 2, count: 1, line: 5, workSystem: 56, startSystem: 55 },
  ],
  endMm: [3, 4, 3],
  endSystem: 56,
};

test("zero display offsets leave every segment at its original position", () => {
  const result = layoutPlot(program, emptyOffsets, true);
  assert.equal(result.rapidSegments, program.rapidSegments);
  assert.equal(result.cutSegments, program.cutSegments);
  assert.equal(result.hiddenTransitions, 0);
});

test("display offsets preserve cut geometry, avoid rapid bridges and keep source lines", () => {
  const original = structuredClone(program);
  const offsets = [null, [100, 10, 0], [-100, 0, 2], null, null, null];
  const view = layoutPlot(program, offsets, true);

  assert.deepEqual(view.cutSegments, [0, 0, 0, 10, 0, 0, 102, 10, 3, 102, 14, 3, -98, 4, 5, -97, 4, 5]);
  assert.deepEqual(view.rapidSegments, [102, 10, 0, 102, 10, 3]);
  assert.equal(view.hiddenTransitions, 1);
  assert.equal(lineAtSegment(view.rapidRanges, 0), 3);
  assert.equal(lineAtSegment(view.cutRanges, 2), 5);
  assert.equal(lineAtSegment(view.cutRanges, 3), undefined);
  assert.deepEqual(segmentsForLine(view, 4), [102, 10, 3, 102, 14, 3]);
  assert.deepEqual(view.endMm, [-97, 4, 5]);
  assert.deepEqual(program, original);

  const withoutRapids = layoutPlot(program, offsets, false);
  assert.deepEqual(withoutRapids.rapidSegments, []);
  assert.deepEqual(withoutRapids.cutSegments, view.cutSegments);
});

test("one click spreads the used systems in opposite directions around the first", () => {
  const offsets = spreadByX(program);
  assert.deepEqual(offsets, [null, [100, 0, 0], [-100, 0, 0], null, null, null]);
});

test("frame endpoint follows retract after drilling even with split motion batches", () => {
  const data = {
    ...program,
    rapidRanges: [{ start: 0, count: 1, line: 7, order: 5 }],
    cutRanges: [{ start: 0, count: 1, line: 7, order: 4 }],
  };
  assert.deepEqual(endpointForLine(data, 7), [2, 0, 0]);
  assert.deepEqual(endpointForLine(data, 8), []);
});

test("tool colors are distinct and independent of movement order", () => {
  const cutRanges = program.cutRanges.map((range, index) => ({ ...range, tool: [10, 2, 10][index] }));
  const base = themeMotionColors("abyss").cut;
  const colors = toolColors({ ...program, cutRanges }, base);
  assert.deepEqual(Array.from(colors.keys()), [2, 10]);
  assert.notEqual(colors.get(2), colors.get(10));
  assert.deepEqual(colors, toolColors({ ...program, cutRanges: [...cutRanges].reverse() }, base));
  assert.notDeepEqual(colors, toolColors({ ...program, cutRanges }, themeMotionColors("monokai").cut));
});
