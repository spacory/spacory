import { useApp } from "@app/store";
import { CanvasControls } from "@features/canvas/CanvasControls";
import { FloorPlan } from "@features/canvas/FloorPlan";
import { DrawingTools } from "@features/toolbar/DrawingTools";
import { ProjectActions } from "@features/toolbar/ProjectActions";
import { PropertiesPanel } from "@features/toolbar/properties/PropertiesPanel";
import { registerPlanTools } from "@features/webmcp/planTools";
import { ErrorNotice } from "@ui/ErrorNotice";
import { useEffect } from "react";
import styles from "./App.module.css";

export default function App() {
  const projectRevision = useApp((s) => s.projectRevision);
  const autosaveConflict = useApp((s) => s.autosaveConflict);
  useEffect(() => registerPlanTools(projectRevision), [projectRevision]);

  return (
    <div className={styles.app}>
      <DrawingTools />
      <ProjectActions />
      <PropertiesPanel />
      <FloorPlan />
      <CanvasControls />
      {autosaveConflict && (
        <ErrorNotice
          className={styles.autosaveConflict}
          message="Another tab saved a newer draft. Autosave is paused here. Use Export → JSON to keep your edits before reloading."
        />
      )}
    </div>
  );
}
