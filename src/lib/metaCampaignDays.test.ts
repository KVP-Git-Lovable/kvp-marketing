import { describe, expect, it } from "vitest";
import { campaignsByDay } from "./metaCampaignDays";

const day = (d: number) => new Date(2026, 11, d);

describe("campaign days on the calendar", () => {
  it("covers the first and last day, and an open end", () => {
    const map = campaignsByDay([
      { id: "a", name: "Winter", start_date: new Date(2026, 11, 2, 15).toISOString(), end_date: new Date(2026, 11, 3, 9).toISOString() },
      { id: "b", name: "Open", start_date: new Date(2026, 11, 3).toISOString(), end_date: null },
      { id: "c", name: "Undated", start_date: null, end_date: null },
    ], [day(1), day(2), day(3), day(4)]);
    expect([...map.entries()].map(([k, v]) => [k, v.map((c) => c.id)])).toEqual([
      ["2026-12-02", ["a"]], ["2026-12-03", ["a", "b"]], ["2026-12-04", ["b"]],
    ]);
  });
});
