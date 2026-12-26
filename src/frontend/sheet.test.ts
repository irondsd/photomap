import { describe, expect, test } from "bun:test";
import { nextSnap, settleSnap, sheetHeights } from "./sheet";

describe("sheetHeights", () => {
  test("half the screen, and full up to the buttons", () => {
    expect(sheetHeights(800, 68, 0)).toEqual({ peek: 70, half: 400, full: 732 });
  });
  test("the peek stays above the home bar", () => {
    expect(sheetHeights(800, 68, 34).peek).toBe(104);
  });
  test("positions stay in order on a very low screen", () => {
    const h = sheetHeights(120, 68, 0);
    expect(h.peek <= h.half && h.half <= h.full).toBe(true);
  });
});

describe("settleSnap", () => {
  const h = { peek: 70, half: 400, full: 732 };
  test("let go slowly, the nearest position", () => {
    expect(settleSnap(180, 0, h)).toBe("peek");
    expect(settleSnap(300, 0.1, h)).toBe("half");
    expect(settleSnap(600, -0.1, h)).toBe("full");
  });
  test("a flick goes on to the next position", () => {
    expect(settleSnap(110, 1, h)).toBe("half");
    expect(settleSnap(430, 1, h)).toBe("full");
    expect(settleSnap(700, -1, h)).toBe("half");
    expect(settleSnap(370, -1, h)).toBe("peek");
  });
  test("a flick past either end stays there", () => {
    expect(settleSnap(740, 1, h)).toBe("full");
    expect(settleSnap(60, -1, h)).toBe("peek");
  });
});

test("the handle cycles through the positions", () => {
  expect(nextSnap("peek")).toBe("half");
  expect(nextSnap("half")).toBe("full");
  expect(nextSnap("full")).toBe("peek");
});
