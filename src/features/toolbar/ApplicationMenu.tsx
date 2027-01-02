import { formatSystemLength } from "@app/format";
import { GRID_SPACINGS_CM, useApp } from "@app/store";
import { Button } from "@ui/Button";
import { ICON_SIZE } from "@ui/constants";
import { Menu } from "@ui/Menu";
import { Popover } from "@ui/Popover";
import { Ellipsis } from "lucide-react";
import { useRef, useState } from "react";
import styles from "./ApplicationMenu.module.css";
import { MeasurementSystemSwitch } from "./MeasurementSystemSwitch";
import { ThemeSwitch } from "./ThemeSwitch";

export function ApplicationMenu() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { gridSize, measurementSystem } = useApp((s) => s.plan.meta);
  const setGridSize = useApp((s) => s.setGridSize);
  const bypassNextGridSnap = useApp((s) => s.bypassNextGridSnap);
  const setBypassNextGridSnap = useApp((s) => s.setBypassNextGridSnap);
  const busy = useApp(
    (s) => s.hasCanvasPointer || !!s.pendingOpeningHistoryActions,
  );
  const spacings = [...new Set([gridSize, ...GRID_SPACINGS_CM])].sort(
    (a, b) => a - b,
  );
  const spacingLabel = (spacing: number) =>
    formatSystemLength(spacing, measurementSystem, "exact");
  const markCustomSpacing =
    measurementSystem === "imperial" &&
    !GRID_SPACINGS_CM.some((preset) => preset === gridSize) &&
    GRID_SPACINGS_CM.some(
      (preset) => spacingLabel(preset) === spacingLabel(gridSize),
    );
  const optionLabel = (spacing: number) =>
    markCustomSpacing && spacing === gridSize
      ? `${spacingLabel(spacing)} (Custom)`
      : spacingLabel(spacing);

  return (
    <Popover
      label="Application menu"
      trigger="icon"
      triggerRef={trigger}
      triggerIcon={<Ellipsis size={ICON_SIZE} aria-hidden="true" />}
      open={open}
      onOpenChange={setOpen}
      contentClassName={styles.panel}
    >
      <section aria-label="Settings" className={styles.settings}>
        <div>
          <p>Theme</p>
          <ThemeSwitch />
        </div>
        <div>
          <p>Measurement system</p>
          <MeasurementSystemSwitch />
        </div>
        <Menu
          label={`Grid spacing · ${optionLabel(gridSize)}`}
          disabled={busy}
          triggerClassName={styles.gridSpacing}
          items={spacings.map((spacing) => ({
            key: String(spacing),
            label: optionLabel(spacing),
            checked: spacing === gridSize,
            onSelect: () => setGridSize(spacing),
          }))}
        />
        <Button
          variant="text"
          className={styles.gridBypass}
          disabled={busy}
          aria-pressed={bypassNextGridSnap}
          onClick={() => {
            setBypassNextGridSnap(!bypassNextGridSnap);
            setOpen(false);
            trigger.current?.focus();
          }}
        >
          Skip grid for next gesture
        </Button>
      </section>
      <nav aria-label="Project links" className={styles.links}>
        <a
          className={styles.link}
          href="https://github.com/spacory/spacory"
          target="_blank"
          rel="noopener"
        >
          {/* Primer Octicons GitHub mark. See public/licenses/octicons.txt. */}
          <svg
            width={ICON_SIZE}
            height={ICON_SIZE}
            viewBox="0 0 16 16"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656" />
          </svg>
          GitHub
        </a>
      </nav>
    </Popover>
  );
}
