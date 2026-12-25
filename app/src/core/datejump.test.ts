import { describe, expect, it } from "vitest";
import { dayStart, savedReplies } from "./format";

describe("jump to a date", () => {
  it("takes the start of the picked day in local time", () => {
    expect(dayStart("2026-03-09")).toBe(new Date(2026, 2, 9).getTime());
    expect(dayStart("")).toBeUndefined();
    expect(dayStart("9/3/2026")).toBeUndefined();
  });
});
describe("saved replies", () => {
  it("splits on bars and lines and drops empties and repeats", () => {
    expect(savedReplies(" On my way |OK\nOK\n| ")).toEqual(["On my way", "OK"]);
  });
});
