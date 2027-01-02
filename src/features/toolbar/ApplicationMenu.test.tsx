// @vitest-environment jsdom
import { parsePlan, serializePlan } from "@app/io";
import { loadGridSnapEnabled } from "@app/persistence";
import { createInitialPlan } from "@app/schema";
import { useApp } from "@app/store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { mockPopover } from "../../test/mockPopover";
import { ApplicationMenu } from "./ApplicationMenu";

mockPopover();

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("keeps settings open when pressing the panel padding or changing settings", () => {
  const initial = useApp.getState();
  const theme = initial.themeMode === "dark" ? "Light" : "Dark";
  const system =
    initial.plan.meta.measurementSystem === "metric" ? "Imperial" : "Metric";
  try {
    render(<ApplicationMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Application menu" }));
    const panel = screen.getByRole("dialog", { name: "Application menu" });

    fireEvent.pointerDown(panel);
    panel.focus();
    expect(document.activeElement).toBe(panel);
    fireEvent.click(panel);
    expect(screen.getByRole("dialog", { name: "Application menu" })).toBe(
      panel,
    );

    for (const name of [theme, system]) {
      const button = within(panel).getByRole("button", { name });
      fireEvent.pointerDown(button);
      button.focus();
      fireEvent.click(button);
      expect(button.getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByRole("dialog", { name: "Application menu" })).toBe(
        panel,
      );
    }
  } finally {
    useApp.setState(initial);
  }
});

it("dismisses on outside press and restores trigger focus on Escape", () => {
  render(<ApplicationMenu />);
  const trigger = screen.getByRole("button", { name: "Application menu" });
  fireEvent.click(trigger);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(trigger);
  const control = screen.getByRole("button", { name: "Dark" });
  control.focus();
  const shortcut = vi.fn();
  window.addEventListener("keydown", shortcut);
  try {
    fireEvent.keyDown(control, { key: "ArrowRight" });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(control, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(shortcut).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("keydown", shortcut);
  }
});

it("remembers grid snapping as an editor preference across plan changes", () => {
  const initial = useApp.getState();
  try {
    render(<ApplicationMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Application menu" }));
    const snap = screen.getByRole<HTMLInputElement>("switch", {
      name: "Snap to grid",
    });
    expect(loadGridSnapEnabled()).toBe(true);
    expect(snap.checked).toBe(true);
    fireEvent.click(snap);
    expect(loadGridSnapEnabled()).toBe(false);
    expect(useApp.getState().plan).toBe(initial.plan);

    act(() => {
      const state = useApp.getState();
      state.loadPlan(createInitialPlan());
      state.setTool("outline");
    });
    expect(snap.checked).toBe(false);
    fireEvent.click(snap);
    expect(loadGridSnapEnabled()).toBe(true);
  } finally {
    cleanup();
    useApp.setState(initial);
  }
});

it("distinguishes an imported fractional metric grid spacing from a preset", () => {
  const initial = useApp.getState();
  const plan = createInitialPlan();
  plan.meta.measurementSystem = "metric";
  plan.meta.gridSize = 4.8;
  try {
    useApp.getState().loadPlan(parsePlan(serializePlan(plan)));
    render(<ApplicationMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Application menu" }));
    const spacing = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Grid spacing",
    });
    expect(spacing.value).toBe("4.8");
    expect(spacing.selectedOptions[0].textContent).toBe("4.8 cm");
    expect(
      screen.getByRole<HTMLOptionElement>("option", { name: "5 cm" }).value,
    ).toBe("5");
  } finally {
    cleanup();
    useApp.setState(initial);
  }
});

it("marks a colliding imported imperial spacing as Custom without rounding its value", () => {
  const initial = useApp.getState();
  const plan = createInitialPlan();
  plan.meta.measurementSystem = "imperial";
  plan.meta.gridSize = 4.99;
  try {
    useApp.getState().loadPlan(parsePlan(serializePlan(plan)));
    render(<ApplicationMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Application menu" }));
    const spacing = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Grid spacing",
    });
    expect(useApp.getState().plan.meta.gridSize).toBe(4.99);
    expect(spacing.value).toBe("4.99");
    expect(spacing.selectedOptions[0].textContent).toBe("0′ 2″ (Custom)");
    expect(
      screen.getByRole<HTMLOptionElement>("option", { name: "0′ 2″" }).value,
    ).toBe("5");
    fireEvent.change(spacing, { target: { value: "5" } });
    expect(useApp.getState().plan.meta.gridSize).toBe(5);
  } finally {
    cleanup();
    useApp.setState(initial);
  }
});
