import type { Point, Wall } from "@app/schema";
import { pickAnyWallEndpoint } from "./connectivity";

export function snapGridOffset(
  offset: number,
  grid: number,
  bypass: boolean,
): number {
  return bypass ? offset : Math.round(offset / grid) * grid;
}

export function snapWallPlacement(
  point: Point,
  walls: Wall[],
  grid: number,
  scale: number,
  bypass: boolean,
): Point {
  const endpointReach = 8 / scale;
  // Keep nearby grid points selectable while the grid is active.
  const tolerance = bypass ? endpointReach : Math.min(endpointReach, grid / 2);
  const pick = pickAnyWallEndpoint(walls, point, tolerance);
  if (pick.kind === "hit") {
    const { wallId, end } = pick.ref;
    return walls.find((wall) => wall.id === wallId)![end];
  }
  return bypass ? point : snapToGrid(point, grid);
}

export function snapToGrid(p: Point, grid: number): Point {
  return { x: Math.round(p.x / grid) * grid, y: Math.round(p.y / grid) * grid };
}

export function applyInverseViewTransform(
  clientX: number,
  clientY: number,
  svg: SVGSVGElement,
  panX: number,
  panY: number,
  scale: number,
): { x: number; y: number } {
  const rect = svg.getBoundingClientRect();
  const x = (clientX - rect.left - panX) / scale;
  const y = (clientY - rect.top - panY) / scale;
  return { x, y };
}
