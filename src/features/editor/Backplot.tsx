import { useEffect, useRef } from "react";
import {
  Box3, BoxGeometry, BufferGeometry, Color, CylinderGeometry, EdgesGeometry, Float32BufferAttribute,
  LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, OrthographicCamera, Raycaster, Scene, Vector2, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { ru } from "../../locales/ru";
import { endpointForLine, lineAtSegment, rapidColor, segmentsForLine, unknownToolColor, type PlotData, type PlotRange, type Point } from "./plotLayout";
export interface PlotSetup {
  stock?: Point;
  tool?: [number, number];
}

interface PlotProps {
  data: PlotData;
  setup: PlotSetup;
  view: "iso" | "top";
  reset: number;
  currentLine?: number;
  onLine: (line: number) => void;
  colors: Map<number | null, string>;
}

function includePoints(bounds: Box3, coordinates: number[]) {
  const point = new Vector3();
  for (let index = 0; index < coordinates.length; index += 3) {
    bounds.expandByPoint(point.fromArray(coordinates, index));
  }
}

export function Backplot({ data, setup, view, reset, currentLine, onLine, colors }: PlotProps) {
  const host = useRef<HTMLDivElement>(null);
  const selected = useRef(currentLine);
  const pickLine = useRef(onLine);
  const refreshSelection = useRef<() => void>(undefined);

  useEffect(() => { pickLine.current = onLine; }, [onLine]);
  useEffect(() => {
    selected.current = currentLine;
    refreshSelection.current?.();
  }, [currentLine]);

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
      return drawFallback(element, data, setup, center, span, view, colors,
        () => selected.current, (line) => pickLine.current(line), (refresh) => { refreshSelection.current = refresh; });
    }
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.domElement.setAttribute("aria-label", ru.cnc.viewport);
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
      color.set(colors.get(range.tool) ?? unknownToolColor);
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
    const axes = Math.max(0.15, span * 0.07);
    lines([0, 0, 0, axes, 0, 0], "#f2797a");
    lines([0, 0, 0, 0, axes, 0], "#98c778");
    lines([0, 0, 0, 0, 0, axes], "#83aafd");

    if (stock) {
      const box = new BoxGeometry(...stock);
      const edges = new EdgesGeometry(box);
      box.dispose();
      const wire = new LineSegments(edges, new LineBasicMaterial({ color: "#7793ad" }));
      wire.position.set(-center.x, -center.y, -stock[2] / 2 - center.z);
      scene.add(wire);
    }

    const [diameter, height] = setup.tool ?? [span * 0.025, span * 0.075];
    const tool = new Mesh(
      new CylinderGeometry(diameter / 2, diameter / 2, height, 16),
      new MeshBasicMaterial({ color: "#c7d8ea", transparent: true, opacity: 0.85, depthTest: false }),
    );
    tool.rotation.x = Math.PI / 2;
    tool.renderOrder = 3;
    scene.add(tool);

    function positionTool(values: number[]) {
      tool.visible = values.length >= 3;
      if (!tool.visible) return;
      tool.position.fromArray(values, values.length - 3).sub(center);
      tool.position.z += height / 2;
    }
    positionTool(endpointForLine(data, selected.current));

    const render = () => renderer.render(scene, camera);
    refreshSelection.current = () => {
      const values = segmentsForLine(data, selected.current);
      highlight.geometry.dispose();
      highlight.geometry = geometryFor(values);
      positionTool(endpointForLine(data, selected.current));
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
      render();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    controls.addEventListener("change", render);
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
  }, [data, setup, view, reset, colors]);

  const segmentCount = (data.rapidSegments.length + data.cutSegments.length) / 6;
  return <div className="backplot-viewport" data-segments={segmentCount} ref={host}>
    {!segmentCount && <span>{ru.cnc.noMotion}</span>}
  </div>;
}

function drawFallback(element: HTMLDivElement, data: PlotData, setup: PlotSetup, center: Vector3, span: number, view: PlotProps["view"], colors: Map<number | null, string>,
  selected: () => number | undefined, pick: (line: number) => void, installRefresh: (refresh?: () => void) => void) {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-label", ru.cnc.viewport);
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
    append(data.rapidSegments, 0, data.rapidSegments.length);
    context.stroke();
    for (const [tool, ranges] of cutByTool) {
      context.beginPath();
      context.strokeStyle = colors.get(tool) ?? unknownToolColor;
      for (const range of ranges) append(data.cutSegments, range.start * 6, (range.start + range.count) * 6);
      context.stroke();
    }
    const highlighted = segmentsForLine(data, selected());
    context.beginPath();
    context.strokeStyle = "#f0f6ff";
    append(highlighted, 0, highlighted.length);
    context.stroke();
    const tip = endpointForLine(data, selected());
    if (tip.length === 3) {
      context.beginPath();
      context.strokeStyle = "#c7d8ea";
      const [diameter, height] = setup.tool ?? [span * 0.025, span * 0.075];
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
    for (const [values, ranges] of [[data.rapidSegments, data.rapidRanges], [data.cutSegments, data.cutRanges]] as const) {
      for (let index = 0; index < values.length; index += 6) {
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
