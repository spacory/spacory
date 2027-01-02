import type { CabinetRun, MeasurementSystem } from "@app/schema";
import { useApp } from "@app/store";
import { getWallLength } from "@geometry/wall";
import { OptionSwitch } from "@ui/OptionControls";
import { LengthField } from "./LengthField";

export function CabinetOptions({
  run,
  system,
}: {
  run: CabinetRun;
  system: MeasurementSystem;
}) {
  const updateCabinet = useApp((s) => s.updateCabinet);
  return (
    <>
      <LengthField
        id="cabinet-length"
        label="Length"
        lengthCm={getWallLength(run)}
        minCm={0}
        system={system}
        precise
        onCommit={(length) => updateCabinet(run.id, { length })}
      />
      <LengthField
        id="cabinet-depth"
        label="Depth"
        lengthCm={run.depth}
        minCm={0}
        system={system}
        precise
        onCommit={(depth) => updateCabinet(run.id, { depth })}
      />
      <OptionSwitch
        label="Upper cabinets"
        checked={run.upperCabinets}
        onChange={(upperCabinets) => updateCabinet(run.id, { upperCabinets })}
      />
    </>
  );
}
