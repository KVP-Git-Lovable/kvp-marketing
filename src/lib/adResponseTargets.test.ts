import { describe, expect, it } from "vitest";
import { effectiveResponseTarget, templateLabel } from "./journeyResponseTargets";

const nodes = [
  { id: "w", type: "message" }, { id: "ad", type: "meta_ad", data: { ad_set_name: "Tea" } }, { id: "r", type: "ad_response" }, { id: "m", type: "message_response" },
];
const edges = [{ source: "w", target: "ad" }, { source: "ad", target: "r" }, { source: "r", target: "m" }];

describe("what a response step looks back at", () => {
  it("finds the upstream Meta Ad for Ad Response and the message for Message Response", () => {
    expect(effectiveResponseTarget(nodes[2], nodes, edges, true, "meta_ad")?.target.id).toBe("ad");
    expect(effectiveResponseTarget(nodes[3], nodes, edges)?.target.id).toBe("w");
    expect(templateLabel(nodes[1], "meta_ad")).toBe("Tea");
  });
  it("falls back to the only candidate of the right kind", () => {
    expect(effectiveResponseTarget(nodes[2], nodes, [], true, "meta_ad")?.target.id).toBe("ad");
    expect(effectiveResponseTarget(nodes[3], nodes, [])?.target.id).toBe("w");
  });
});
