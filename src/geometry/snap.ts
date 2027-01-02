import type { Point, Wall } from "@app/schema";
import { pickAnyWallEndpoint, type WallEndpointRef } from "./connectivity";
import { getWallLength, MIN_WALL_LENGTH } from "./wall";

const WALL_ENDPOINT_REACH_PX = 8;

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
  const endpointReach = WALL_ENDPOINT_REACH_PX / scale;
  // Keep nearby grid points selectable while the grid is active.
  const tolerance = bypass ? endpointReach : Math.min(endpointReach, grid / 2);
  return (
    wallEndpointWithin(point, walls, tolerance) ??
    (bypass ? point : snapToGrid(point, grid))
  );
}

function wallEndpointWithin(
  point: Point,
  walls: Wall[],
  tolerance: number,
  isEligible?: (point: Point) => boolean,
) {
  const pick = pickAnyWallEndpoint(
    walls,
    point,
    tolerance,
    undefined,
    isEligible,
  );
  if (pick.kind === "hit") {
    const { wallId, end } = pick.ref;
    return walls.find((wall) => wall.id === wallId)![end];
  }
}

export function snapMovedWallEndpoints(
  point: Point,
  walls: Wall[],
  moving: readonly WallEndpointRef[],
  scale: number,
): Point {
  const movingEnds = new Map(moving.map(({ wallId, end }) => [wallId, end]));
  // Another wall may share the far end of a wall being dragged.
  const farEnds = walls
    .filter(({ id }) => movingEnds.has(id))
    .map((wall) => (movingEnds.get(wall.id) === "a" ? wall.b : wall.a));
  return (
    wallEndpointWithin(
      point,
      walls.filter(({ id }) => !movingEnds.has(id)),
      WALL_ENDPOINT_REACH_PX / scale,
      (candidate) =>
        farEnds.every(
          (farEnd) =>
            getWallLength({ a: candidate, b: farEnd }) >= MIN_WALL_LENGTH,
        ),
    ) ?? point
  );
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
