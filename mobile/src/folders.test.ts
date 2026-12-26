import { expect, test } from "bun:test";
import { changeExcluded, withoutExcluded } from "./folders";
import type { LibraryItem } from "./sync";

const item = (id: number, takenAt: number): LibraryItem => ({
  id: `content://media/external/images/media/${id}`,
  filename: `${id}.jpg`,
  takenAt,
  kind: "photo",
});
const items = [item(1, 100), item(2, 200), item(12, 300)];

test("turning folders off and on", () => {
  const off = changeExcluded(new Set(["gone"]), ["a", "b"], false);
  expect([...off]).toEqual(["gone", "a", "b"]);
  // A folder that's off stays off while it's empty and out of the list.
  expect([...changeExcluded(off, ["a", "b"], true)]).toEqual(["gone"]);
});

test("items in excluded folders are left out, and new folders are not", async () => {
  const asked: number[][] = [];
  const kept = await withoutExcluded(items, new Set(["screenshots"]), async (...range) => {
    asked.push(range);
    return { "1": "camera", "2": "screenshots", "12": "new" };
  });
  expect(kept.map((i) => i.filename)).toEqual(["1.jpg", "12.jpg"]);
  expect(asked).toEqual([[100, 300]]);
});

test("an item that has since gone from the library is left for the next sync", async () => {
  const kept = await withoutExcluded(items, new Set(["screenshots"]), async () => ({ "1": "camera" }));
  expect(kept.map((i) => i.filename)).toEqual(["1.jpg"]);
});

test("folders aren't looked up when they're all on", async () => {
  const lookup = () => Promise.reject(new Error("looked up"));
  expect(await withoutExcluded(items, new Set(), lookup)).toBe(items);
});

test("a failed lookup fails the listing rather than letting everything through", () => {
  const lookup = () => Promise.reject(new Error("no answer"));
  expect(withoutExcluded(items, new Set(["screenshots"]), lookup)).rejects.toThrow("no answer");
});
