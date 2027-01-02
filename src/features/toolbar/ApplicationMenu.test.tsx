// @vitest-environment jsdom
import { parsePlan, serializePlan } from "@app/io";
import { createInitialPlan } from "@app/schema";
import { useApp } from "@app/store";
import {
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

it("distinguishes an imported fractional metric grid spacing from a preset", () => {
  const initial = useApp.getState();
  const plan = createInitialPlan();
  plan.meta.measurementSystem = "metric";
  plan.meta.gridSize = 4.8;
  try {
    useApp.getState().loadPlan(parsePlan(serializePlan(plan)));
    render(<ApplicationMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Application menu" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Grid spacing · 4.8 cm" }),
    );
    expect(
      screen.getByRole("menuitemradio", { name: "4.8 cm", checked: true }),
    ).toBeTruthy();
    expect(
      screen.getByRole("menuitemradio", { name: "5 cm", checked: false }),
    ).toBeTruthy();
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
    fireEvent.click(
      screen.getByRole("button", { name: "Grid spacing · 0′ 2″ (Custom)" }),
    );
    expect(useApp.getState().plan.meta.gridSize).toBe(4.99);
    expect(
      screen.getByRole("menuitemradio", {
        name: "0′ 2″ (Custom)",
        checked: true,
      }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("menuitemradio", { name: "0′ 2″", checked: false }),
    );
    expect(useApp.getState().plan.meta.gridSize).toBe(5);
  } finally {
    cleanup();
    useApp.setState(initial);
  }
});
