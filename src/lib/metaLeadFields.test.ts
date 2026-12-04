import { describe, expect, it } from "vitest";
import { explainLeadError, leadFormIdOf, leadSubmissionMatches } from "../../supabase/functions/_shared/meta-lead-fields";

const form = (phone: string, email: string) => [{ name: "phone_number", values: [phone] }, { name: "EMAIL", values: [email] }];

describe("matching a lead form answer to a contact", () => {
  it("matches on either phone or email", () => {
    expect(leadSubmissionMatches(form("+91 98765 43210", ""), "9876543210", null)).toBe(true);
    expect(leadSubmissionMatches(form("", "A@Tea.in "), null, "a@tea.in")).toBe(true);
    expect(leadSubmissionMatches(form("9000000000", "x@tea.in"), "9876543210", "a@tea.in")).toBe(false);
  });
  it("never matches blank or very short values", () => {
    expect(leadSubmissionMatches(form("", ""), "", "")).toBe(false);
    expect(leadSubmissionMatches(form("12", ""), "12", null)).toBe(false);
    expect(leadSubmissionMatches(null, "9876543210", "a@tea.in")).toBe(false);
  });
});

describe("lead form on a Meta creative", () => {
  it("is read from image and video ads", () => {
    expect(leadFormIdOf({ object_story_spec: { link_data: { call_to_action: { value: { lead_gen_form_id: "1" } } } } })).toBe("1");
    expect(leadFormIdOf({ object_story_spec: { video_data: { call_to_action: { value: { lead_gen_form_id: 2 } } } } })).toBe("2");
    expect(leadFormIdOf({ object_story_spec: { link_data: {} } })).toBeNull();
  });
});

describe("lead errors", () => {
  it("explains a permission refusal and keeps other messages", () => {
    expect(explainLeadError("(#200) Requires leads_retrieval permission")).toContain("lacks the lead permission");
    expect(explainLeadError("Network unreachable")).toBe("Network unreachable");
  });
});
