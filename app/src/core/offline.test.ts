import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { OFFLINE_PROBLEM_MS, isNoConnection } from "./offline";

describe("a lost connection is not a problem", () => {
  it("knows the ways a browser says it could not reach the server", () => {
    expect(isNoConnection(new TypeError("Failed to fetch"))).toBe(true);                                   // Chrome, Electron
    expect(isNoConnection(new TypeError("NetworkError when attempting to fetch resource."))).toBe(true);  // Firefox
    expect(isNoConnection(new TypeError("Load failed"))).toBe(true);                                       // Safari
    expect(isNoConnection(new DOMException("The operation was aborted.", "AbortError"))).toBe(true);
    expect(isNoConnection(new DOMException("signal timed out", "TimeoutError"))).toBe(true);
  });
  it("still counts everything else as a problem", () => {
    expect(isNoConnection(new ApiError(500, "Internal error"))).toBe(false);          // the server answered
    expect(isNoConnection(new ApiError(502, "Bad gateway"))).toBe(false);
    expect(isNoConnection({ status: 401 })).toBe(false);
    expect(isNoConnection(new Error("boom"))).toBe(false);
    expect(isNoConnection(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(false);   // a bug in the app is not a lost connection
    expect(isNoConnection(undefined)).toBe(false);
    expect(isNoConnection(null)).toBe(false);
  });
  it("files a problem only after fifteen minutes", () => { expect(OFFLINE_PROBLEM_MS).toBe(900_000); });
});
