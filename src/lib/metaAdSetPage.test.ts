import { describe, expect, it } from "vitest";
import { pickAdSetPageId } from "../../supabase/functions/_shared/meta-ad-set-page";

describe("pickAdSetPageId", () => {
  it("prefers the saved page", () => {
    expect(pickAdSetPageId({ stored: "1", promotedObject: { page_id: "2" }, defaultPageId: "4" })).toBe("1");
  });
  it("then the ad set's promoted object", () => {
    expect(pickAdSetPageId({ stored: null, promotedObject: { page_id: "2" }, creativeSpec: { page_id: "3" } })).toBe("2");
  });
  it("then the ad's creative, then the default page", () => {
    expect(pickAdSetPageId({ creativeSpec: { page_id: 3 }, defaultPageId: "4" })).toBe("3");
    expect(pickAdSetPageId({ stored: "", defaultPageId: "4" })).toBe("4");
  });
  it("returns null when nothing is known", () => {
    expect(pickAdSetPageId({})).toBeNull();
  });
});
