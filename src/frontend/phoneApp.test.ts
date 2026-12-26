import { expect, test } from "bun:test";
import { folderSummary, type PhoneFolder } from "./phoneApp";

const folders = (on: string): PhoneFolder[] =>
  [
    ["Camera", "DCIM/Camera"],
    ["Screenshots", "Pictures/Screenshots"],
    ["Telegram", "Pictures/Telegram"],
    ["Telegram", "Movies/Telegram"],
    ["Download", "Download"],
    ["Snapseed", "Pictures/Snapseed"],
  ].map(([name, path], i) => ({ id: String(i), name: name!, path: path!, count: 1, on: on[i] === "1" }));

test("which folders sync, in a few words", () => {
  expect(folderSummary(folders("111111"))).toBe("All folders");
  expect(folderSummary(folders("101111"))).toBe("All except Screenshots");
  expect(folderSummary(folders("100000"))).toBe("Only Camera");
  expect(folderSummary(folders("101010"))).toBe("3 of 6 folders");
  expect(folderSummary(folders("000000"))).toBe("No folders are on, so nothing will sync");
});

test("folders that share a name go by their path", () => {
  expect(folderSummary(folders("101011"))).toBe("All except Screenshots and Movies/Telegram");
});
