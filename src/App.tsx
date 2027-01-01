import { AUTOSAVE_FAILURE, refreshPersistedDraft, useApp } from "@app/store";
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
  const autosaveError = useApp((s) => s.autosaveError);
  useEffect(() => registerPlanTools(projectRevision), [projectRevision]);
  useEffect(() => {
    window.addEventListener("focus", refreshPersistedDraft);
    return () => window.removeEventListener("focus", refreshPersistedDraft);
  }, []);

  return (
    <div className={styles.app}>
      <DrawingTools />
      <ProjectActions />
      <PropertiesPanel />
      <FloorPlan />
      <CanvasControls />
      {autosaveError && (
        <ErrorNotice
          className={styles.autosaveNotice}
          message={AUTOSAVE_FAILURE}
        />
      )}
    </div>
  );
}
