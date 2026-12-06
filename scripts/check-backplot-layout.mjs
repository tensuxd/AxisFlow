import assert from "node:assert/strict";
import test from "node:test";
import { emptyOffsets, endpointForLine, layoutPlot, lineAtSegment, segmentsForLine, spreadByX, toolColors } from "../src/features/editor/plotLayout.ts";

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
  const colors = toolColors({ ...program, cutRanges });
  assert.deepEqual(Array.from(colors.keys()), [2, 10]);
  assert.notEqual(colors.get(2), colors.get(10));
  assert.deepEqual(colors, toolColors({ ...program, cutRanges: [...cutRanges].reverse() }));
});
