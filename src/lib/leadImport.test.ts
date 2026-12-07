import { describe, expect, it } from "vitest";
import { isBsnImported } from "./leadImport";

describe("leads copied from Bharath Sales Navigator", () => {
  it("are recognised by their import entry", () => {
    expect(isBsnImported([{ type: "note", meta: null }, { type: "imported", meta: { source: "bharath_sales_navigator" } }])).toBe(true);
  });
  it("leave other leads alone", () => {
    expect(isBsnImported([{ type: "imported", meta: null }, { type: "note", meta: { source: "bharath_sales_navigator" } }])).toBe(false);
    expect(isBsnImported(undefined)).toBe(false);
  });
});
