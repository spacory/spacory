import type { Outline } from "@app/schema";
import { useApp } from "@app/store";
import { getOpeningRect } from "@geometry/itemGeometry";
import { computeWallGeometry, polygonToPoints } from "@geometry/junction";
import { useMemo } from "react";
import { OutlineStroke } from "./OutlinesLayer";

export function SelectionLayer({
  outlinePreview,
}: {
  outlinePreview?: Outline;
}) {
  const plan = useApp((s) => s.plan);
  const selW = useApp((s) => s.selectedWalls);
  const selI = useApp((s) => s.selectedItems);
  const selectedOutlines = useApp((s) => s.selectedOutlines);
  const { walls: polygons } = useMemo(
    () => computeWallGeometry(plan.walls),
    [plan.walls],
  );

  return (
    <g data-layer="selection">
      {plan.walls.map((w) => {
        // Selected walls highlight, using the same mitered outline as the fill.
        if (!selW.has(w.id)) return null;
        const quad = polygons.get(w.id);
        if (!quad) return null;
        return (
          <polygon
            key={`sw-${w.id}`}
            points={polygonToPoints(quad)}
            fill="none"
            stroke="var(--sp-accent)"
            strokeWidth={4}
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
      {plan.items.map((i) => {
        // Selected items highlight
        if (!selI.has(i.id)) return null;
        const wall = plan.walls.find((w) => w.id === i.wallAttach.wallId);
        if (!wall) return null;
        const { x, y, width, height, angleDeg, cx, cy } = getOpeningRect(
          i,
          wall,
        );
        return (
          <rect
            key={`si-${i.id}`}
            x={x}
            y={y}
            width={width}
            height={height}
            transform={`rotate(${angleDeg}, ${cx}, ${cy})`}
            fill="none"
            stroke="var(--sp-accent)"
            strokeWidth={4}
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
      {plan.outdoorOutlines?.map(
        (outline) =>
          selectedOutlines.has(outline.id) && (
            <OutlineStroke
              key={outline.id}
              outline={
                outlinePreview?.id === outline.id ? outlinePreview : outline
              }
              highlighted
            />
          ),
      )}
    </g>
  );
}
