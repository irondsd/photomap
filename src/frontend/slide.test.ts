import { describe, expect, test } from "bun:test";
import { resist, slideStep } from "./slide";

const W = 400;

describe("slideStep", () => {
  test("a flick turns the page however short the drag", () => {
    expect(slideStep(-40, -40, -0.8, W)).toBe(1);
    expect(slideStep(40, 40, 0.8, W)).toBe(-1);
  });
  test("a slow drag has to go far enough", () => {
    expect(slideStep(-100, -100, 0, W)).toBe(0);
    expect(slideStep(-200, -200, 0, W)).toBe(1);
    expect(slideStep(200, 200, 0.1, W)).toBe(-1);
  });
  test("flicking back returns to the photo", () => {
    expect(slideStep(-220, -220, 0.9, W)).toBe(0);
  });
  test("a photo caught mid-slide goes where it's flicked", () => {
    // Still 240px to the right of home, flicked on to the left.
    expect(slideStep(240, -60, -1, W)).toBe(1);
  });
  test("a tap on a moving photo lets it settle", () => {
    expect(slideStep(300, 0, 0, W)).toBe(0);
  });
});

test("the strip resists only where there's no photo", () => {
  expect(resist(100, false, true)).toBeCloseTo(30);
  expect(resist(-100, false, true)).toBe(-100);
  expect(resist(-100, true, false)).toBeCloseTo(-30);
});
