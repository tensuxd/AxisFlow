import { useEffect, useRef } from "react";
import {
  Box3, BoxGeometry, BufferGeometry, Color, CylinderGeometry, EdgesGeometry, Float32BufferAttribute,
  LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, OrthographicCamera, Quaternion, Raycaster, Scene, Vector2, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { useLocale } from "../../locales/locale";
import { lastMoveForLine, lineAtSegment, segmentsForLine, type PlaybackTrace, type PlotData, type PlotRange, type Point } from "./plotLayout";
import type { ProgramToolDimensions } from "./programTools";
export interface PlotSetup {
  stock?: Point;
  tool?: [number, number];
}

export interface PlotProps {
  data: PlotData;
  setup: PlotSetup;
  view: "iso" | "top";
  reset: number;
  currentLine?: number;
  onLine: (line: number) => void;
  colors: Map<number | null, string>;
  rapidColor: string;
  cutColor: string;
  toolDimensions: ProgramToolDimensions;
  playback?: { display: Point; trace: PlaybackTrace; tool: number | null };
  showOriginAxes: boolean;
}

const axisColors = ["#f2797a", "#98c778", "#83aafd"];

function orientAxes(svg: SVGSVGElement | null, project: (axis: number) => [number, number]) {
  svg?.querySelectorAll("g").forEach((group, axis) => {
    const [x, y] = project(axis);
    const line = group.querySelector("line")!;
    const label = group.querySelector("text")!;
    line.setAttribute("x2", String(36 + x * 20));
    line.setAttribute("y2", String(36 + y * 20));
    label.setAttribute("x", String(36 + x * 28));
    label.setAttribute("y", String(36 + y * 28));
  });
}

function includePoints(bounds: Box3, coordinates: number[]) {
  const point = new Vector3();
  for (let index = 0; index < coordinates.length; index += 3) {
    bounds.expandByPoint(point.fromArray(coordinates, index));
  }
}

export function Backplot({ data, setup, view, reset, currentLine, onLine, colors, rapidColor, cutColor,
  toolDimensions, playback, showOriginAxes }: PlotProps) {
  const { text: { cnc: copy } } = useLocale();
  const host = useRef<HTMLDivElement>(null);
  const orientation = useRef<SVGSVGElement>(null);
  const selected = useRef(currentLine);
  const pickLine = useRef(onLine);
  const state = useRef({ playback, showOriginAxes, toolDimensions });
  const refreshSelection = useRef<() => void>(undefined);

  useEffect(() => { pickLine.current = onLine; }, [onLine]);
  useEffect(() => {
    selected.current = currentLine;
    state.current = { playback, showOriginAxes, toolDimensions };
    refreshSelection.current?.();
  }, [currentLine, playback, showOriginAxes, toolDimensions]);

  useEffect(() => {
    const element = host.current;
    if (!element || (!data.cutSegments.length && !data.rapidSegments.length)) return;

    const bounds = new Box3();
    includePoints(bounds, data.rapidSegments);
    includePoints(bounds, data.cutSegments);
    const stock = setup.stock;
    if (stock) {
      bounds.expandByPoint(new Vector3(-stock[0] / 2, -stock[1] / 2, -stock[2]));
      bounds.expandByPoint(new Vector3(stock[0] / 2, stock[1] / 2, 0));
    }
    const center = bounds.getCenter(new Vector3());
    const span = Math.max(1, bounds.getSize(new Vector3()).length());

    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      orientAxes(orientation.current, (axis) => view === "top"
        ? [[1, 0], [0, -1], [0, 0]][axis] as [number, number]
        : [[0.7, -0.45], [-0.7, -0.45], [0, -1]][axis] as [number, number]);
      return drawFallback(element, { data, setup, view, colors, rapidColor, cutColor }, center, span,
        () => selected.current, () => state.current, (line) => pickLine.current(line),
        (refresh) => { refreshSelection.current = refresh; });
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.domElement.setAttribute("aria-hidden", "true");
    element.append(renderer.domElement);

    const scene = new Scene();
    const camera = new OrthographicCamera(-span, span, span, -span, 0.01, span * 12);
    camera.up.set(0, 0, 1);
    if (view === "top") camera.position.set(0, -span * 0.00001, span * 2);
    else camera.position.set(span, -span * 1.4, span);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.minZoom = 0.15;
    controls.maxZoom = 30;
    controls.update();

    function geometryFor(values: number[]) {
      const points = new Float32Array(values.length);
      for (let index = 0; index < values.length; index += 3) {
        points[index] = values[index] - center.x;
        points[index + 1] = values[index + 1] - center.y;
        points[index + 2] = values[index + 2] - center.z;
      }
      return new BufferGeometry().setAttribute("position", new Float32BufferAttribute(points, 3));
    }
    function lines(values: number[], color: string) {
      const object = new LineSegments(geometryFor(values), new LineBasicMaterial({ color }));
      scene.add(object);
      return object;
    }

    const rapid = lines(data.rapidSegments, rapidColor);
    const cutGeometry = geometryFor(data.cutSegments);
    const vertexColors = new Float32Array(data.cutSegments.length);
    const color = new Color();
    for (const range of data.cutRanges) {
      color.set(colors.get(range.tool) ?? cutColor);
      for (let vertex = range.start * 2; vertex < (range.start + range.count) * 2; vertex++) {
        color.toArray(vertexColors, vertex * 3);
      }
    }
    cutGeometry.setAttribute("color", new Float32BufferAttribute(vertexColors, 3));
    const cut = new LineSegments(cutGeometry, new LineBasicMaterial({ vertexColors: true }));
    scene.add(cut);
    const highlight = new LineSegments(geometryFor(segmentsForLine(data, selected.current)),
      new LineBasicMaterial({ color: "#f0f6ff", depthTest: false }));
    highlight.renderOrder = 2;
    highlight.frustumCulled = false;
    scene.add(highlight);
    const partial = lines([0, 0, 0, 0, 0, 0], cutColor);
    partial.frustumCulled = false;
    const axes = Math.max(0.15, span * 0.07);
    const originAxes = axisColors.map((color, axis) =>
      lines([0, 0, 0, axis === 0 ? axes : 0, axis === 1 ? axes : 0, axis === 2 ? axes : 0], color));

    if (stock) {
      const box = new BoxGeometry(...stock);
      const edges = new EdgesGeometry(box);
      box.dispose();
      const wire = new LineSegments(edges, new LineBasicMaterial({ color: "#7793ad" }));
      wire.position.set(-center.x, -center.y, -stock[2] / 2 - center.z);
      scene.add(wire);
    }

    const tool = new Mesh(
      new CylinderGeometry(0.5, 0.5, 1, 16),
      new MeshBasicMaterial({ color: "#c7d8ea", transparent: true, opacity: 0.85, depthTest: false }),
    );
    tool.rotation.x = Math.PI / 2;
    tool.renderOrder = 3;
    scene.add(tool);

    function positionTool(values: number[] | undefined, dimensions: [number, number]) {
      tool.visible = Boolean(values);
      if (!values) return;
      const [diameter, height] = dimensions;
      tool.scale.set(diameter, height, diameter);
      tool.position.fromArray(values).sub(center);
      tool.position.z += height / 2;
    }
    const render = () => renderer.render(scene, camera);
    let highlightedLine = selected.current;
    const updateScene = () => {
      const { playback, showOriginAxes, toolDimensions } = state.current;
      const trace = playback?.trace;
      rapid.geometry.setDrawRange(0, trace ? trace.rapidCount * 2 : Infinity);
      cut.geometry.setDrawRange(0, trace ? trace.cutCount * 2 : Infinity);
      highlight.visible = !trace;
      for (const axis of originAxes) axis.visible = showOriginAxes;
      const leg = trace?.partial;
      partial.visible = Boolean(leg);
      if (leg && playback) {
        const attribute = partial.geometry.getAttribute("position");
        const [x, y, z] = leg.from;
        const [px, py, pz] = playback.display;
        attribute.setXYZ(0, x - center.x, y - center.y, z - center.z);
        attribute.setXYZ(1, px - center.x, py - center.y, pz - center.z);
        attribute.needsUpdate = true;
        partial.material.color.set(leg.rapid ? rapidColor : colors.get(leg.tool) ?? cutColor);
      }
      if (!trace && highlightedLine !== selected.current) {
        highlightedLine = selected.current;
        highlight.geometry.dispose();
        highlight.geometry = geometryFor(segmentsForLine(data, highlightedLine));
      }
      const move = playback ? undefined : lastMoveForLine(data, selected.current);
      positionTool(playback?.display ?? move?.endpoint, dimensionsFor(toolDimensions, playback?.tool ?? move?.tool, setup, span));
    };
    refreshSelection.current = () => {
      updateScene();
      render();
    };
    updateScene();
    const inverse = new Quaternion();
    const direction = new Vector3();
    const renderView = () => {
      inverse.copy(camera.quaternion).invert();
      orientAxes(orientation.current, (axis) => {
        direction.set(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0).applyQuaternion(inverse);
        return [direction.x, -direction.y];
      });
      render();
    };
    const raycaster = new Raycaster();
    let pointerDown: Vector2 | undefined;
    const startPick = (event: PointerEvent) => {
      pointerDown = event.button === 0 ? new Vector2(event.clientX, event.clientY) : undefined;
    };
    const endPick = (event: PointerEvent) => {
      const start = pointerDown;
      pointerDown = undefined;
      if (!start || event.button !== 0 || start.distanceTo(new Vector2(event.clientX, event.clientY)) > 4) return;
      const bounds = renderer.domElement.getBoundingClientRect();
      raycaster.params.Line!.threshold = (camera.right - camera.left) * 5 / (bounds.width * camera.zoom);
      raycaster.setFromCamera(new Vector2(
        (event.clientX - bounds.left) / bounds.width * 2 - 1,
        1 - (event.clientY - bounds.top) / bounds.height * 2,
      ), camera);
      const hit = raycaster.intersectObjects([rapid, cut], false)[0];
      if (hit?.index === undefined) return;
      const line = lineAtSegment(hit.object === rapid ? data.rapidRanges : data.cutRanges, Math.floor(hit.index / 2));
      if (line !== undefined) pickLine.current(line);
    };
    renderer.domElement.addEventListener("pointerdown", startPick);
    renderer.domElement.addEventListener("pointerup", endPick);
    const resize = () => {
      const width = Math.max(1, element.clientWidth);
      const height = Math.max(1, element.clientHeight);
      const half = span * 0.58;
      const aspect = width / height;
      camera.left = -half * Math.max(1, aspect);
      camera.right = -camera.left;
      camera.top = half * Math.max(1, 1 / aspect);
      camera.bottom = -camera.top;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
      renderView();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    controls.addEventListener("change", renderView);
    resize();

    return () => {
      observer.disconnect();
      refreshSelection.current = undefined;
      renderer.domElement.removeEventListener("pointerdown", startPick);
      renderer.domElement.removeEventListener("pointerup", endPick);
      controls.dispose();
      for (const child of scene.children) {
        if (child instanceof LineSegments || child instanceof Mesh) {
          child.geometry.dispose();
          child.material.dispose();
        }
      }
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [data, setup, view, reset, colors, rapidColor, cutColor]);

  const segmentCount = (data.rapidSegments.length + data.cutSegments.length) / 6;
  const trace = playback?.trace;
  return <div className="backplot-viewport" role="group" aria-label={copy.viewport} data-segments={segmentCount}
    data-traced-segments={trace ? trace.rapidCount + trace.cutCount : undefined}
    data-origin-axes={showOriginAxes} ref={host}>
    {!segmentCount && <span>{copy.noMotion}</span>}
    {segmentCount > 0 && <svg className="backplot-orientation" ref={orientation} viewBox="0 0 72 72"
      role="img" aria-label={copy.orientationAxes}>
      <circle cx="36" cy="36" r="34" className="orientation-background" />
      {axisColors.map((color, index) => <g key={color} fill={color}>
        <line x1="36" y1="36" stroke={color} strokeWidth="2" />
        <text textAnchor="middle" dominantBaseline="central">{"XYZ"[index]}</text>
      </g>)}
    </svg>}
  </div>;
}

function dimensionsFor(dimensions: ProgramToolDimensions, tool: number | null | undefined, setup: PlotSetup, span: number): [number, number] {
  const configured = tool == null ? undefined : dimensions[tool];
  return [configured?.diameterMm ?? setup.tool?.[0] ?? span * 0.025,
    configured?.stickoutMm ?? setup.tool?.[1] ?? span * 0.075];
}

function drawFallback(element: HTMLDivElement,
  { data, setup, view, colors, rapidColor, cutColor }: Pick<PlotProps, "data" | "setup" | "view" | "colors" | "rapidColor" | "cutColor">,
  center: Vector3, span: number, selected: () => number | undefined,
  getState: () => Pick<PlotProps, "playback" | "showOriginAxes" | "toolDimensions">,
  pick: (line: number) => void, installRefresh: (refresh?: () => void) => void) {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  element.append(canvas);
  const context = canvas.getContext("2d");
  if (!context) return () => canvas.remove();
  const drawing = context;
  const cutByTool = new Map<number | null, PlotRange[]>();
  for (const range of data.cutRanges) {
    const bucket = cutByTool.get(range.tool);
    if (bucket) bucket.push(range);
    else cutByTool.set(range.tool, [range]);
  }
  const project = (points: number[], index = 0): [number, number] => {
    const scale = Math.min(canvas.width, canvas.height) * 0.73 / span;
      const x = points[index] - center.x;
      const y = points[index + 1] - center.y;
      const z = points[index + 2] - center.z;
      return view === "top"
        ? [canvas.width / 2 + x * scale, canvas.height / 2 - y * scale]
        : [canvas.width / 2 + (x - y) * scale * 0.7, canvas.height / 2 - (z + (x + y) * 0.45) * scale];
  };
  const resize = () => {
    const { playback, showOriginAxes, toolDimensions } = getState();
    const trace = playback?.trace;
    canvas.width = Math.max(1, element.clientWidth);
    canvas.height = Math.max(1, element.clientHeight);
    const scale = Math.min(canvas.width, canvas.height) * 0.73 / span;
    if (setup.stock) {
      const [x, y, depth] = setup.stock;
      const corners = [
        [-x / 2, -y / 2], [x / 2, -y / 2], [x / 2, y / 2], [-x / 2, y / 2],
      ];
      context.beginPath();
      context.strokeStyle = "#7793ad";
      for (const z of [0, -depth]) {
        corners.forEach((point, index) => {
          const next = corners[(index + 1) % corners.length];
          context.moveTo(...project([...point, z]));
          context.lineTo(...project([...next, z]));
        });
      }
      for (const point of corners) {
        context.moveTo(...project([...point, 0]));
        context.lineTo(...project([...point, -depth]));
      }
      context.stroke();
    }
    function append(values: number[], start: number, end: number) {
      for (let index = start; index < end; index += 6) {
        drawing.moveTo(...project(values, index));
        drawing.lineTo(...project(values, index + 3));
      }
    }
    context.beginPath();
    context.strokeStyle = rapidColor;
    append(data.rapidSegments, 0, trace ? trace.rapidCount * 6 : data.rapidSegments.length);
    context.stroke();
    for (const [tool, ranges] of cutByTool) {
      context.beginPath();
      context.strokeStyle = colors.get(tool) ?? cutColor;
      for (const range of ranges) append(data.cutSegments, range.start * 6,
        Math.min(range.start + range.count, trace?.cutCount ?? Infinity) * 6);
      context.stroke();
    }
    if (trace?.partial && playback) {
      const { from, rapid, tool } = trace.partial;
      context.beginPath();
      context.strokeStyle = rapid ? rapidColor : colors.get(tool) ?? cutColor;
      append([...from, ...playback.display], 0, 6);
      context.stroke();
    }
    if (!trace) {
      const highlighted = segmentsForLine(data, selected());
      context.beginPath();
      context.strokeStyle = "#f0f6ff";
      append(highlighted, 0, highlighted.length);
      context.stroke();
    }
    if (showOriginAxes) axisColors.forEach((color, axis) => {
      const endpoint = [0, 0, 0];
      endpoint[axis] = Math.max(0.15, span * 0.07);
      context.beginPath();
      context.strokeStyle = color;
      append([0, 0, 0, ...endpoint], 0, 6);
      context.stroke();
    });
    const move = playback ? undefined : lastMoveForLine(data, selected());
    const tip = playback?.display ?? move?.endpoint;
    if (tip) {
      context.beginPath();
      context.strokeStyle = "#c7d8ea";
      const [diameter, height] = dimensionsFor(toolDimensions, playback?.tool ?? move?.tool, setup, span);
      const [x, y, z] = tip;
      if (view === "top") {
        context.arc(...project(tip), Math.max(diameter * scale / 2, 2), 0, Math.PI * 2);
      } else {
        context.lineWidth = Math.max(diameter * scale, 2);
        context.moveTo(...project(tip));
        context.lineTo(...project([x, y, z + height]));
      }
      context.stroke();
    }
  };
  const hitTest = (event: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * canvas.width / rect.width;
    const y = (event.clientY - rect.top) * canvas.height / rect.height;
    let closest = 25;
    let selectedLine: number | undefined;
    const trace = getState().playback?.trace;
    for (const [values, ranges, count] of [[data.rapidSegments, data.rapidRanges, trace?.rapidCount],
      [data.cutSegments, data.cutRanges, trace?.cutCount]] as const) {
      for (let index = 0, end = count === undefined ? values.length : count * 6; index < end; index += 6) {
        const [ax, ay] = project(values, index);
        const [bx, by] = project(values, index + 3);
        const dx = bx - ax;
        const dy = by - ay;
        const ratio = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
        const distance = (x - ax - ratio * dx) ** 2 + (y - ay - ratio * dy) ** 2;
        if (distance < closest) {
          closest = distance;
          selectedLine = lineAtSegment(ranges, index / 6);
        }
      }
    }
    if (selectedLine !== undefined) pick(selectedLine);
  };
  canvas.addEventListener("click", hitTest);
  installRefresh(resize);
  const observer = new ResizeObserver(resize);
  observer.observe(element);
  resize();
  return () => { observer.disconnect(); installRefresh(); canvas.remove(); };
}
