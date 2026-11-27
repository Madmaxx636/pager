import { describe, expect, it } from "vitest";
import { REST_MS, shouldRest } from "./presence";

describe("when the decorative animations rest", () => {
  const front = { active: true, focused: true, visible: true, idleMs: 1000 };
  it("runs only while the window is in front, visible and used in the last half minute", () => {
    expect(shouldRest(front)).toBe(false);
    expect(shouldRest({ ...front, idleMs: REST_MS - 1 })).toBe(false);
  });
  it("rests when nobody has used it for half a minute", () => { expect(shouldRest({ ...front, idleMs: REST_MS })).toBe(true); });
  it("rests when the shell says the window is away (minimised, in the tray, behind another window), whatever the page believes", () => {
    expect(shouldRest({ ...front, active: false })).toBe(true);
  });
  it("rests when the page has no focus or is hidden", () => {
    expect(shouldRest({ ...front, focused: false })).toBe(true);
    expect(shouldRest({ ...front, visible: false })).toBe(true);
  });
});
