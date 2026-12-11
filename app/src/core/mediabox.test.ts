import { describe, expect, it } from "vitest";
import { fitBox, knownSize, noteSize, pictureBox } from "./mediabox";

describe("picture boxes", () => {
  it("uses the stated size until the picture has been seen", () => {
    expect(pictureBox("mxc://a/1", 4032, 3024)).toEqual(fitBox(4032, 3024));
    expect(pictureBox("mxc://a/2", undefined, undefined)).toEqual({ w: 270, h: 203 });
  });
  it("uses the real size once seen, even when the message stated another", () => {
    noteSize("mxc://a/3", 3024, 4032);                    // a phone photo stored on its side
    expect(knownSize("mxc://a/3")).toEqual([3024, 4032]);
    expect(pictureBox("mxc://a/3", 4032, 3024)).toEqual(fitBox(3024, 4032));
  });
  it("ignores empty sizes and missing addresses", () => {
    noteSize("mxc://a/4", 0, 10); noteSize(undefined, 10, 10);
    expect(knownSize("mxc://a/4")).toBeUndefined();
    expect(pictureBox(undefined, 100, 50)).toEqual(fitBox(100, 50));
  });
});
