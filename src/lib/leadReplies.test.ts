import { describe, expect, it } from "vitest";
import { phoneKey, repliedJourneys } from "./leadReplies";
import { leadSearchFilter } from "./leadSearch";

const enrollments = [
  { journey_id: "a", enrolled_at: "2026-12-01T10:00:00+00:00" },
  { journey_id: "b", enrolled_at: "2026-12-03T10:00:00+00:00" },
];
const names = new Map([["a", "Winter Tea"]]);
const msg = (from_number: string, created_at: string, body = "yes") => ({ from_number, created_at, body });

describe("lead replies", () => {
  it("matches on the last ten digits whatever the format", () => {
    expect(phoneKey("whatsapp:+91 98765-43210")).toBe("9876543210");
    expect(phoneKey("123")).toBeNull();
    expect(phoneKey(null)).toBeNull();
  });

  it("takes the first reply after each journey was joined", () => {
    const found = repliedJourneys("98765 43210", enrollments, [
      msg("whatsapp:+919876543210", "2026-12-04T10:00:00+00:00", "later"),
      msg("whatsapp:+919876543210", "2026-12-02T10:00:00+00:00", "early"),
      msg("whatsapp:+919000000000", "2026-12-05T10:00:00+00:00", "someone else"),
    ], names);
    expect(found.map((f) => [f.journeyName, f.snippet])).toEqual([["Winter Tea", "early"], ["Journey", "later"]]);
  });

  it("ignores replies sent before the lead joined, and shortens long ones", () => {
    expect(repliedJourneys("9876543210", enrollments, [msg("+919876543210", "2026-11-30T10:00:00+00:00")], names)).toEqual([]);
    const [first] = repliedJourneys("9876543210", [enrollments[0]], [msg("+919876543210", "2026-12-02T10:00:00+00:00", "x".repeat(150))], names);
    expect(first.snippet).toBe(`${"x".repeat(100)}…`);
  });
});

describe("lead search", () => {
  it("searches name, phone and email with the term quoted", () => {
    expect(leadSearchFilter(" a,b (c) ")).toBe('name.ilike."%a,b (c)%",phone.ilike."%a,b (c)%",email.ilike."%a,b (c)%"');
  });
  it("drops quotes and backslashes, and does nothing for an empty term", () => {
    expect(leadSearchFilter('"\\')).toBeNull();
    expect(leadSearchFilter("   ")).toBeNull();
  });
});
