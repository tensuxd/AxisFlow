import { useEffect, useRef } from "react";
import {
  Box3, BoxGeometry, BufferGeometry, CylinderGeometry, EdgesGeometry, Float32BufferAttribute,
  LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, OrthographicCamera, Scene, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { ru } from "../../locales/ru";

export type Point = [number, number, number];
export interface PlotData {
  rapidSegments: number[];
  cutSegments: number[];
  endMm: Point | null;
}
export interface PlotSetup {
  stock?: Point;
  tool?: [number, number];
}

interface PlotProps {
  data: PlotData;
  setup: PlotSetup;
  view: "iso" | "top";
  reset: number;
}

const rapidColor = "#e8ae5c";
const cutColor = "#64e5ce";

function includePoints(bounds: Box3, coordinates: number[]) {
  const point = new Vector3();
  for (let index = 0; index < coordinates.length; index += 3) {
    bounds.expandByPoint(point.fromArray(coordinates, index));
  }
}

export function Backplot({ data, setup, view, reset }: PlotProps) {
  const host = useRef<HTMLDivElement>(null);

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
      return drawFallback(element, data, setup, center, span, view);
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

    function lines(values: number[], color: string) {
      const points = new Float32Array(values.length);
      for (let index = 0; index < values.length; index += 3) {
        points[index] = values[index] - center.x;
        points[index + 1] = values[index + 1] - center.y;
        points[index + 2] = values[index + 2] - center.z;
      }
      const geometry = new BufferGeometry().setAttribute("position", new Float32BufferAttribute(points, 3));
      scene.add(new LineSegments(geometry, new LineBasicMaterial({ color })));
    }

    lines(data.rapidSegments, rapidColor);
    lines(data.cutSegments, cutColor);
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

    if (data.endMm) {
      const [diameter, height] = setup.tool ?? [span * 0.025, span * 0.075];
      const tool = new Mesh(
        new CylinderGeometry(diameter / 2, diameter / 2, height, 16),
        new MeshBasicMaterial({ color: "#c7d8ea", transparent: true, opacity: 0.6 }),
      );
      tool.rotation.x = Math.PI / 2;
      tool.position.fromArray(data.endMm).sub(center);
      tool.position.z += height / 2;
      scene.add(tool);
    }

    const render = () => renderer.render(scene, camera);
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
  }, [data, setup, view, reset]);

  const segmentCount = (data.rapidSegments.length + data.cutSegments.length) / 6;
  return <div className="backplot-viewport" data-segments={segmentCount} ref={host}>
    {!segmentCount && <span>{ru.cnc.noMotion}</span>}
  </div>;
}

function drawFallback(element: HTMLDivElement, data: PlotData, setup: PlotSetup, center: Vector3, span: number, view: PlotProps["view"]) {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-label", ru.cnc.viewport);
  element.append(canvas);
  const context = canvas.getContext("2d");
  const resize = () => {
    if (!context) return;
    canvas.width = Math.max(1, element.clientWidth);
    canvas.height = Math.max(1, element.clientHeight);
    const scale = Math.min(canvas.width, canvas.height) * 0.73 / span;
    const project = (points: number[], index = 0): [number, number] => {
      const x = points[index] - center.x;
      const y = points[index + 1] - center.y;
      const z = points[index + 2] - center.z;
      return view === "top"
        ? [canvas.width / 2 + x * scale, canvas.height / 2 - y * scale]
        : [canvas.width / 2 + (x - y) * scale * 0.7, canvas.height / 2 - (z + (x + y) * 0.45) * scale];
    };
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
    for (const [values, color] of [[data.rapidSegments, rapidColor], [data.cutSegments, cutColor]] as const) {
      context.beginPath();
      context.strokeStyle = color;
      for (let index = 0; index < values.length; index += 6) {
        context.moveTo(...project(values, index));
        context.lineTo(...project(values, index + 3));
      }
      context.stroke();
    }
    if (data.endMm) {
      context.beginPath();
      context.strokeStyle = "#c7d8ea";
      const [diameter, height] = setup.tool ?? [span * 0.025, span * 0.075];
      const [x, y, z] = data.endMm;
      if (view === "top") {
        context.arc(...project(data.endMm), Math.max(diameter * scale / 2, 2), 0, Math.PI * 2);
      } else {
        context.lineWidth = Math.max(diameter * scale, 2);
        context.moveTo(...project(data.endMm));
        context.lineTo(...project([x, y, z + height]));
      }
      context.stroke();
    }
  };
  const observer = new ResizeObserver(resize);
  observer.observe(element);
  resize();
  return () => { observer.disconnect(); canvas.remove(); };
}
