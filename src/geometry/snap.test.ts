import { describe, expect, it } from "vitest";
import {
  applyInverseViewTransform,
  snapMovedWallEndpoints,
  snapToGrid,
  snapWallPlacement,
} from "./snap";

describe("snapToGrid", () => {
  it("rounds to the nearest grid intersection", () => {
    expect(snapToGrid({ x: 13, y: 27 }, 20)).toEqual({ x: 20, y: 20 });
    expect(snapToGrid({ x: 31, y: 9 }, 20)).toEqual({ x: 40, y: 0 });
  });
  it("leaves on-grid points unchanged", () => {
    expect(snapToGrid({ x: 40, y: -60 }, 20)).toEqual({ x: 40, y: -60 });
  });
});

describe("snapWallPlacement", () => {
  it("uses screen-space endpoint reach when bypassing a fine grid", () => {
    const endpoint = { x: 103, y: 307 };
    const walls = [
      { id: "bottom", a: { x: 303, y: 307 }, b: endpoint, thickness: 10 },
    ];
    const point = { x: 106, y: 305 };
    expect(snapWallPlacement(point, walls, 5, 1, true)).toEqual(endpoint);
    expect(snapWallPlacement(point, walls, 5, 4, true)).toEqual(point);
    expect(snapWallPlacement(point, walls, 5, 1, false)).toEqual({
      x: 105,
      y: 305,
    });
  });
});

describe("snapMovedWallEndpoints", () => {
  it("ignores moving walls and avoids snapping a wall onto its own far end", () => {
    const walls = [
      {
        id: "moving",
        a: { x: 100, y: 100 },
        b: { x: 300, y: 100 },
        thickness: 10,
      },
      {
        id: "stationary",
        a: { x: 100, y: 100 },
        b: { x: 100, y: 300 },
        thickness: 10,
      },
    ];
    const moving = [{ wallId: "moving", end: "b" }] as const;
    const nearMovingEnd = { x: 303, y: 102 };
    const nearFarEnd = { x: 104, y: 102 };
    expect(snapMovedWallEndpoints(nearMovingEnd, walls, moving, 1)).toEqual(
      nearMovingEnd,
    );
    expect(snapMovedWallEndpoints(nearFarEnd, walls, moving, 1)).toEqual(
      nearFarEnd,
    );
  });

  it("chooses a nearby valid endpoint when the nearer endpoint would collapse the wall", () => {
    const farEnd = { x: 100, y: 100 };
    const target = { x: 111, y: 100 };
    const walls = [
      { id: "moving", a: farEnd, b: { x: 300, y: 100 }, thickness: 10 },
      { id: "left", a: farEnd, b: { x: 100, y: 300 }, thickness: 10 },
      { id: "right", a: target, b: { x: 111, y: 300 }, thickness: 10 },
    ];
    const moving = [{ wallId: "moving", end: "b" }] as const;
    expect(
      snapMovedWallEndpoints({ x: 105, y: 100 }, walls, moving, 1),
    ).toEqual(target);
  });
});

describe("applyInverseViewTransform", () => {
  // Minimal stub: only getBoundingClientRect is used.
  const svg = {
    getBoundingClientRect: () => ({ left: 100, top: 50 }),
  } as unknown as SVGSVGElement;

  it("maps client coords to world coords accounting for pan/scale/offset", () => {
    // ((200 - 100) - 10) / 2 = 45 ; ((150 - 50) - 20) / 2 = 40
    expect(applyInverseViewTransform(200, 150, svg, 10, 20, 2)).toEqual({
      x: 45,
      y: 40,
    });
  });

  it("is the identity at the origin with no pan and unit scale", () => {
    expect(applyInverseViewTransform(100, 50, svg, 0, 0, 1)).toEqual({
      x: 0,
      y: 0,
    });
  });
});
