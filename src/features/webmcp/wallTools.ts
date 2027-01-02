import type { Plan } from "@app/schema";
import { useApp } from "@app/store";
import {
  editTool,
  hasOnlyKeys,
  idSchema,
  isId,
  isObject,
  isPoint,
  MAX_WORLD_CM,
  pointSchema,
} from "./toolContract";

import { describeWallChanges } from "./wallChanges";

function wallResult(before: Plan, wallId: string) {
  const after = useApp.getState().plan;
  return {
    ok: true as const,
    units: "cm",
    wallId,
    wallChanges: describeWallChanges(before, after),
  };
}

const wallIdSchema = {
  ...idSchema,
  description: "Wall segment ID from get_plan.",
};

export const wallTools = [
  editTool(
    {
      name: "move_wall",
      description:
        "Translate both endpoints of a wall by a world-space delta in cm (positive x right, positive y down). Shared endpoints on adjacent walls follow the move. Normal welds or splits can change neighboring wall geometry, IDs and hosted attachments. Inspect the returned changes after the move.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["wallId", "delta"]) ||
          !isId(input.wallId) ||
          !isPoint(input.delta)
        ) {
          return {
            ok: false,
            error: "Provide an existing wallId and a valid delta {x, y} in cm.",
          };
        }
        const { plan, moveWall } = useApp.getState();
        const result = moveWall(input.wallId, input.delta, MAX_WORLD_CM);
        return result.ok ? wallResult(plan, input.wallId) : result;
      },
    },
    {
      wallId: wallIdSchema,
      delta: {
        ...pointSchema,
        description:
          "Displacement in cm, positive x right and positive y down.",
      },
    },
    ["wallId", "delta"],
  ),
  editTool(
    {
      name: "move_wall_endpoint",
      description:
        "Move a wall endpoint to an exact world-space target in cm. Use scope endpoint to move just the named end, or junction to move every wall end sharing its current point. Far ends stay fixed. To reconnect, use the existing destination endpoint from get_plan as the target. Inspect the returned wall and attachment changes after junction processing.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["wallId", "end", "scope", "target"]) ||
          !isId(input.wallId) ||
          (input.end !== "a" && input.end !== "b") ||
          (input.scope !== "endpoint" && input.scope !== "junction") ||
          !isPoint(input.target)
        ) {
          return {
            ok: false,
            error:
              "Provide an existing wallId, end a or b, scope endpoint or junction, and a valid target {x, y} in cm.",
          };
        }
        const { plan, moveWallEndpoint } = useApp.getState();
        const result = moveWallEndpoint(
          { wallId: input.wallId, end: input.end },
          input.target,
          input.scope,
          MAX_WORLD_CM,
        );
        return result.ok ? wallResult(plan, input.wallId) : result;
      },
    },
    {
      wallId: wallIdSchema,
      end: { type: "string", enum: ["a", "b"] },
      scope: { type: "string", enum: ["endpoint", "junction"] },
      target: {
        ...pointSchema,
        description: "Exact target in world centimeters.",
      },
    },
    ["wallId", "end", "scope", "target"],
  ),
  editTool(
    {
      name: "remove_wall",
      description:
        "Delete a wall segment by ID along with its hosted openings and fixtures. A vacated junction can merge neighboring segments and change their IDs or attached offsets. Inspect the returned changes after removal.",
      execute(input) {
        if (
          !isObject(input) ||
          !hasOnlyKeys(input, ["wallId"]) ||
          !isId(input.wallId)
        ) {
          return {
            ok: false,
            error: "Provide an existing wallId from get_plan.",
          };
        }
        const { plan, removeWall } = useApp.getState();
        const result = removeWall(input.wallId, MAX_WORLD_CM);
        return result.ok ? wallResult(plan, input.wallId) : result;
      },
    },
    { wallId: wallIdSchema },
    ["wallId"],
  ),
];
