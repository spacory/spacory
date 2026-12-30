import type { Item, Wall } from "@app/schema";
import { getPassageMasks, type OpeningRect } from "@geometry/itemGeometry";
import { polygonToPoints, type WallGeometry } from "@geometry/junction";
import { useId } from "react";

export function WallsLayer({
  geometry,
  wallsById,
  items,
  passageRects,
}: {
  geometry: WallGeometry;
  wallsById: ReadonlyMap<string, Wall>;
  items: Item[];
  passageRects: ReadonlyMap<string, OpeningRect>;
}) {
  const maskPrefix = useId();
  const { walls: polygons, junctions } = geometry;
  const masks = getPassageMasks(items, polygons, passageRects);

  return (
    <g data-layer="walls">
      {[...wallsById.values()].map((w, index) => {
        const quad = polygons.get(w.id);
        if (!quad) return null;
        const mask = masks.get(w.id);
        const maskId = `${maskPrefix}-passage-${index}`;
        const polygon = (
          <polygon
            key={w.id}
            points={polygonToPoints(quad)}
            fill="var(--sp-wall)"
            stroke="none"
            vectorEffect="non-scaling-stroke"
            mask={mask ? `url(#${maskId})` : undefined}
          />
        );
        if (!mask) return polygon;
        return (
          <g key={w.id}>
            <defs>
              <mask id={maskId} maskUnits="userSpaceOnUse" {...mask.bounds}>
                <rect {...mask.bounds} fill="white" />
                {mask.cutouts.map(({ id, rect }) => (
                  <rect
                    key={id}
                    x={rect.x}
                    y={rect.y}
                    width={rect.width}
                    height={rect.height}
                    transform={`rotate(${rect.angleDeg}, ${rect.cx}, ${rect.cy})`}
                    fill="black"
                  />
                ))}
              </mask>
            </defs>
            {polygon}
          </g>
        );
      })}
      {/* Fill junction cores (3+-wall) and beveled-corner gaps so they read as solid. */}
      {junctions.map((poly) => (
        <polygon
          key={`junction-${polygonToPoints(poly)}`}
          points={polygonToPoints(poly)}
          fill="var(--sp-wall)"
          stroke="none"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </g>
  );
}
