import {
  type DoorItem,
  type Item,
  isDoor,
  isOpeningType,
  type Point,
  type Wall,
  type WallAttachment,
  type WallMountedObject,
  type WindowItem,
} from "@app/schema";
import { pointsEqual } from "./connectivity";
import type { WallGeometry, WallQuad } from "./junction";
import { OPENING_PAINT_PADDING } from "./opening";
import {
  getPointOnWall,
  getWallAngle,
  getWallDirection,
  getWallLength,
  projectPointToWall,
} from "./wall";

/** A rotated rectangle: the opening cut into the wall for an item. */
export interface OpeningRect {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Rotation in degrees, applied around (cx, cy) — matches SVG `rotate()`. */
  angleDeg: number;
  cx: number;
  cy: number;
}

export interface WindowGeometry {
  rect: OpeningRect;
  /** Midline drawn across the opening, in the wall's (pre-rotation) frame. */
  midline: { x1: number; y1: number; x2: number; y2: number };
}

export interface DoorGeometry {
  rect: OpeningRect;
  hinge: { x: number; y: number };
  tipClosed: { x: number; y: number };
  tipOpen: { x: number; y: number };
  /** SVG elliptical-arc sweep flag for the swing arc. */
  sweepFlag: 0 | 1;
  /** Arc radius — equal to the opening length. */
  radius: number;
}

export const DOOR_HINGE_RADIUS = 3;

type OpeningShape = Pick<Item, "type" | "wallAttach" | "thickness">;

function paintedWallSpan(wall: Wall, [aLeft, bLeft, bRight, aRight]: WallQuad) {
  const starts = [aLeft, aRight].map((p) => projectPointToWall(p, wall).offset);
  const ends = [bLeft, bRight].map((p) => projectPointToWall(p, wall).offset);
  const start = Math.max(...starts);
  const end = Math.min(...ends);
  // A short, skewed wall may have no span that covers both faces.
  return start < end
    ? { start, end }
    : { start: Math.min(...starts), end: Math.max(...ends) };
}

export function getOpeningRect(
  item: OpeningShape,
  wall: Wall,
  {
    offset,
    length,
  }: Pick<WallAttachment, "offset" | "length"> = item.wallAttach,
): OpeningRect {
  const thickness =
    item.type === "passage"
      ? wall.thickness + OPENING_PAINT_PADDING
      : item.thickness;
  const angle = getWallAngle(wall);
  const c = getPointOnWall(wall, offset + length / 2);
  return {
    x: c.x - length / 2,
    y: c.y - thickness / 2,
    width: length,
    height: thickness,
    angleDeg: (angle * 180) / Math.PI,
    cx: c.x,
    cy: c.y,
  };
}

export function getWindowGeometry(
  item: WindowItem,
  wall: Wall,
): WindowGeometry {
  const rect = getOpeningRect(item, wall);
  return {
    rect,
    midline: {
      x1: rect.x,
      y1: rect.cy,
      x2: rect.cx + rect.width / 2,
      y2: rect.cy,
    },
  };
}

/** Fit colliding cutouts together so junction trim cannot erase their spacing. */
export function fitWallPassages<T extends OpeningShape>(
  passages: readonly T[],
  wall: Wall,
  polygon: WallQuad,
): Map<T, OpeningRect> {
  const { start, end } = paintedWallSpan(wall, polygon);
  const available = end - start;
  const ordered = passages.toSorted(
    (a, b) => a.wallAttach.offset - b.wallAttach.offset,
  );
  const place = (first: number, last: number, to: number) => {
    const from = ordered[first].wallAttach.offset;
    const span = to - from;
    // Keep individual widths whenever the group fits. On a short wall, fit
    // the whole group proportionally to retain its internal gaps and order.
    const scale =
      first < last && available > 0 && span > available ? available / span : 1;
    const width = span * scale;
    const lastStart = end - width;
    const offset = Math.max(
      Math.min(start, lastStart),
      Math.min(from, Math.max(start, lastStart)),
    );
    return { first, last, from, to, offset, width, scale };
  };

  const groups: ReturnType<typeof place>[] = [];
  for (const [index, { wallAttach }] of ordered.entries()) {
    let group = place(index, index, wallAttach.offset + wallAttach.length);
    let previous = groups.at(-1);
    // Fitting a group can move it again, including toward the previous group
    // when the far end of the wall is trimmed.
    while (
      previous &&
      (previous.to >= group.from ||
        previous.offset + previous.width >= group.offset)
    ) {
      groups.pop();
      group = place(previous.first, index, Math.max(previous.to, group.to));
      previous = groups.at(-1);
    }
    groups.push(group);
  }

  const rects = new Map<T, OpeningRect>();
  for (const { first, last, from, offset, scale } of groups) {
    for (const item of ordered.slice(first, last + 1)) {
      rects.set(
        item,
        getOpeningRect(item, wall, {
          offset: offset + (item.wallAttach.offset - from) * scale,
          length: item.wallAttach.length * scale,
        }),
      );
    }
  }
  return rects;
}

export function getPassageRects(
  items: Item[],
  wallsById: ReadonlyMap<string, Wall>,
  polygons: WallGeometry["walls"],
): Map<string, OpeningRect> {
  const byWall = new Map<string, Item[]>();
  for (const item of items) {
    if (item.type !== "passage") continue;
    const { wallId } = item.wallAttach;
    const list = byWall.get(wallId);
    if (list) list.push(item);
    else byWall.set(wallId, [item]);
  }
  const rects = new Map<string, OpeningRect>();
  for (const [wallId, passages] of byWall) {
    const wall = wallsById.get(wallId);
    const polygon = polygons.get(wallId);
    if (!wall || !polygon) continue;
    for (const [item, rect] of fitWallPassages(passages, wall, polygon)) {
      rects.set(item.id, rect);
    }
  }
  return rects;
}

export function getPassageMasks(
  items: Item[],
  polygons: WallGeometry["walls"],
  passageRects: ReadonlyMap<string, OpeningRect>,
) {
  const masks = new Map<
    string,
    {
      bounds: { x: number; y: number; width: number; height: number };
      cutouts: { id: string; rect: OpeningRect }[];
    }
  >();
  for (const item of items) {
    const rect = passageRects.get(item.id);
    if (!rect) continue;
    const { wallId } = item.wallAttach;
    const polygon = polygons.get(wallId);
    if (!polygon) continue;
    let mask = masks.get(wallId);
    if (!mask) {
      const xs = polygon.map((p) => p.x);
      const ys = polygon.map((p) => p.y);
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      // Extend the opaque rectangle past the quad to preserve its antialiasing.
      mask = {
        bounds: {
          x: minX - 1,
          y: minY - 1,
          width: Math.max(...xs) - minX + 2,
          height: Math.max(...ys) - minY + 2,
        },
        cutouts: [],
      };
      masks.set(wallId, mask);
    }
    mask.cutouts.push({ id: item.id, rect });
  }
  return masks;
}

export function getDoorGeometry(item: DoorItem, wall: Wall): DoorGeometry {
  const { length } = item.wallAttach;
  const rect = getOpeningRect(item, wall);
  const dir = getWallDirection(wall);
  const n = { x: -dir.y, y: dir.x };

  // Hinge at the "end" edge midpoint (swap dir sign to switch hinge sides).
  const hingeEdge = item.props.hingeEdge === "start" ? -1 : +1;
  const hinge = {
    x: rect.cx + hingeEdge * dir.x * (length / 2),
    y: rect.cy + hingeEdge * dir.y * (length / 2),
  };

  // Closed leaf tip, along the wall direction from the hinge.
  const tipClosed = {
    x: hinge.x - hingeEdge * dir.x * length,
    y: hinge.y - hingeEdge * dir.y * length,
  };

  // side -> +1 = +normal (inside), -1 = -normal (outside)
  const side = item.props.swingSide === "inside" ? +1 : -1;
  const tipOpen = {
    x: hinge.x + side * n.x * length,
    y: hinge.y + side * n.y * length,
  };

  const sweepFlag: 0 | 1 = hingeEdge * side > 0 ? 0 : 1;

  return { rect, hinge, tipClosed, tipOpen, sweepFlag, radius: length };
}

/** The four axis-aligned directions whose circle extremes bound an arc. */
const AXIS_DIRECTIONS: Point[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];

/**
 * The points whose axis-aligned bounding box exactly contains everything a door
 * draws outside its opening rect: the 90° swing arc and the open leaf line
 * (hinge → open tip).
 *
 * The arc is a quarter circle centered on the hinge with `radius` equal to the
 * opening's length, spanning the quadrant between its start point (the closed
 * tip, which lies on the opening rect) and the open tip. Its exact box is
 * therefore those two endpoints plus any of the circle's four axis-aligned
 * extreme points (hinge ± radius in x / y) that fall *inside* that quadrant —
 * tested by projecting the candidate direction onto the quadrant's two edge
 * unit vectors and requiring both to be non-negative. Padding the
 * hinge by the radius on all four sides would be far looser: it grows the box
 * on the three sides the leaf never reaches.
 */
export function getDoorSweepPoints(geometry: DoorGeometry): Point[] {
  const { hinge, tipClosed, tipOpen, radius } = geometry;
  // Unit vectors along the quadrant's two edges (perpendicular by construction).
  const u = {
    x: (tipClosed.x - hinge.x) / radius,
    y: (tipClosed.y - hinge.y) / radius,
  };
  const v = {
    x: (tipOpen.x - hinge.x) / radius,
    y: (tipOpen.y - hinge.y) / radius,
  };

  const points: Point[] = [hinge, tipClosed, tipOpen];
  for (const e of AXIS_DIRECTIONS) {
    // A degenerate (zero-length) opening makes u/v NaN; both tests fail, so
    // only the hinge and the coincident tips are contributed. No NaN escapes.
    if (e.x * u.x + e.y * u.y >= 0 && e.x * v.x + e.y * v.y >= 0) {
      points.push({ x: hinge.x + e.x * radius, y: hinge.y + e.y * radius });
    }
  }
  return points;
}

/** A segment envelope padded both perpendicular to the stroke and at the ends. */
function paddedSegment(a: Point, b: Point, pad: number): Point[] {
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const alongX = ((b.x - a.x) / length) * pad;
  const alongY = ((b.y - a.y) / length) * pad;
  return [
    { x: a.x - alongX - alongY, y: a.y - alongY + alongX },
    { x: b.x + alongX - alongY, y: b.y + alongY + alongX },
    { x: b.x + alongX + alongY, y: b.y + alongY - alongX },
    { x: a.x - alongX + alongY, y: a.y - alongY - alongX },
  ];
}

/** Footprints of the painted hinge, leaf, and arc, leaving the open quadrant usable. */
export function doorSwingFootprints(
  items: Item[],
  wallsById: ReadonlyMap<string, Wall>,
  viewScale = 1,
): Point[][] {
  // The SVG leaf and arc use the default 1px stroke. On the canvas they
  // are non-scaling, so their world-space footprint grows as we zoom out.
  const halfStroke = 0.5 / viewScale;
  const segments = 12;
  const step = Math.PI / (2 * segments);
  return items.flatMap((item) => {
    if (!isDoor(item)) return [];
    const wall = wallsById.get(item.wallAttach.wallId);
    if (!wall) return [];
    const { hinge, tipClosed, tipOpen, radius } = getDoorGeometry(item, wall);
    const r = DOOR_HINGE_RADIUS;
    const footprints = [
      [
        { x: hinge.x - r, y: hinge.y - r },
        { x: hinge.x + r, y: hinge.y - r },
        { x: hinge.x + r, y: hinge.y + r },
        { x: hinge.x - r, y: hinge.y + r },
      ],
    ];
    if (!radius) return footprints;
    footprints.push(paddedSegment(hinge, tipOpen, halfStroke));
    // The arc can bow away from each chord by at most this sagitta. Include
    // that distance in addition to the stroke so no curve falls in a gap.
    const arcPad = halfStroke + Math.abs(radius) * (1 - Math.cos(step / 2));
    let previous = tipClosed;
    for (let i = 1; i <= segments; i++) {
      const cos = Math.cos(i * step);
      const sin = Math.sin(i * step);
      const next =
        i === segments
          ? tipOpen
          : {
              x:
                hinge.x +
                (tipClosed.x - hinge.x) * cos +
                (tipOpen.x - hinge.x) * sin,
              y:
                hinge.y +
                (tipClosed.y - hinge.y) * cos +
                (tipOpen.y - hinge.y) * sin,
            };
      footprints.push(paddedSegment(previous, next, arcPad));
      previous = next;
    }
    return footprints;
  });
}

/** SVG path `d` for a door's 90° swing arc, from the closed tip to the open tip. */
export function getDoorArcPath(geometry: DoorGeometry): string {
  const { tipClosed, tipOpen, radius, sweepFlag } = geometry;
  return `M ${tipClosed.x} ${tipClosed.y} A ${radius} ${radius} 0 0 ${sweepFlag} ${tipOpen.x} ${tipOpen.y}`;
}

/** Find the span that preserves a mount's world-space translation on an edited host. */
export function translateWallAttachment(
  attachment: WallAttachment,
  original: Wall,
  wall: Wall,
  delta: Point,
): WallAttachment | null {
  const epsilon = 1e-6;
  const maxOffset = getWallLength(wall) - attachment.length;
  if (
    maxOffset < 0 ||
    !pointsEqual(getWallDirection(original), getWallDirection(wall), epsilon)
  )
    return null;

  const start = getPointOnWall(original, attachment.offset);
  const projected = projectPointToWall(
    { x: start.x + delta.x, y: start.y + delta.y },
    wall,
  );
  if (projected.distance > epsilon || projected.offset > maxOffset + epsilon)
    return null;

  const offset = Math.min(projected.offset, maxOffset);
  return attachment.offset <= maxOffset &&
    Math.abs(offset - attachment.offset) <= epsilon
    ? attachment
    : { ...attachment, offset };
}

/**
 * Reconcile every item's `wallAttach` against its wall's current `length`:
 * clamp the span within the wall's bounds if it still fits, or drop the object
 * if the wall has shrunk shorter than its span. Removing a wall also removes
 * its basins. Call this from the `commit()` chokepoint so wall-resize paths
 * share the same policy.
 */
export function reconcileItemsToWalls<T extends WallMountedObject>(
  walls: Wall[],
  items: T[],
): T[] {
  const wallsById = new Map(walls.map((w) => [w.id, w]));
  const result: T[] = [];
  for (const item of items) {
    const wall = wallsById.get(item.wallAttach.wallId);
    if (!wall) {
      if (isOpeningType(item.type)) result.push(item);
      continue;
    }
    const wallLength = getWallLength(wall);
    const { offset, length } = item.wallAttach;
    if (offset >= 0 && offset + length <= wallLength) {
      result.push(item);
      continue;
    }
    if (length > wallLength) continue; // no valid position left — drop it
    const clampedOffset = Math.max(0, Math.min(offset, wallLength - length));
    result.push({
      ...item,
      wallAttach: { ...item.wallAttach, offset: clampedOffset },
    });
  }
  return result;
}
