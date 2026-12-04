import { describe, expect, it } from "vitest";
import {
  claimEnrollment, entryBranches, isHandExclusion, lastPathStatus, listViewMemberContactIds, sidePushCandidates, statusConditionMatches,
} from "../../supabase/functions/_shared/journey-engine";

const nodes = [
  { id: "e", type: "entry" }, { id: "w", type: "message" }, { id: "ad", type: "meta_ad" }, { id: "ad2", type: "meta_ad" }, { id: "w2", type: "message" },
];
const edge = (source: string, target: string) => ({ source, target });

describe("entry branches", () => {
  it("keeps a single line exactly as before", () => {
    expect(entryBranches(nodes, [edge("e", "w"), edge("w", "ad")])).toEqual({ start: "w", sideAds: [], ignored: [] });
  });
  it("runs a Meta Ad wired straight to Entry alongside the message, whichever line was drawn first", () => {
    expect(entryBranches(nodes, [edge("e", "ad"), edge("e", "w")])).toEqual({ start: "w", sideAds: ["ad"], ignored: [] });
    expect(entryBranches(nodes, [edge("e", "w"), edge("e", "ad")])).toEqual({ start: "w", sideAds: ["ad"], ignored: [] });
  });
  it("handles two ads on their own, and reports a second message path", () => {
    expect(entryBranches(nodes, [edge("e", "ad"), edge("e", "ad2")])).toEqual({ start: "ad", sideAds: ["ad2"], ignored: [] });
    expect(entryBranches(nodes, [edge("e", "w"), edge("e", "w2")])).toEqual({ start: "w", sideAds: [], ignored: ["w2"] });
  });
  it("does not treat an ad with a following step as a side step", () => {
    expect(entryBranches(nodes, [edge("e", "w"), edge("e", "ad"), edge("ad", "w2")]).ignored).toEqual(["ad"]);
  });
  it("copes with an unconnected Entry", () => {
    expect(entryBranches(nodes, [])).toEqual({ start: null, sideAds: [], ignored: [] });
  });
});

describe("side ad audience", () => {
  const e = (id: string, status: string, current = "w") => ({ id, status, current_node_id: current, person: id });
  it("takes every enrolled contact once, leaving hand exclusions and people on the step", () => {
    const list = [e("a", "active"), e("b", "completed"), e("c", "excluded"), e("d", "active", "ad"), e("f", "exited"), e("g", "completed"), e("a", "completed")];
    expect(sidePushCandidates(list, "ad", new Set(["g"]), new Set(["c"])).map((x) => x.id)).toEqual(["a", "b"]);
  });
  it("still shows ads to someone dropped only for a bad number", () => {
    expect(isHandExclusion("Permanent delivery failure: not on WhatsApp")).toBe(false);
    expect(isHandExclusion("Asked to be removed")).toBe(true);
    expect(isHandExclusion(null)).toBe(true);
  });
  it("is ignored by Decision steps", () => {
    const logs = [{ node_id: "ad", channel: "meta_ad", status: "failed" }, { node_id: "w", channel: "whatsapp", status: "sent" }];
    expect(lastPathStatus(logs, ["ad"])).toBe("sent");
    expect(lastPathStatus(logs, [])).toBe("failed");
  });
});

describe("response conditions", () => {
  it("counts delivered and read as sent", () => {
    for (const s of ["sent", "delivered", "read"]) {
      expect(statusConditionMatches("sent", s)).toBe(true);
      expect(statusConditionMatches("not_sent", s)).toBe(false);
    }
    expect(statusConditionMatches("not_sent", "failed")).toBe(true);
    expect(statusConditionMatches("not_sent", undefined)).toBe(true);
  });
  it("keeps the earlier conditions", () => {
    expect(statusConditionMatches("delivered", "read")).toBe(true);
    expect(statusConditionMatches("read", "delivered")).toBe(false);
    expect(statusConditionMatches("not_read", "delivered")).toBe(true);
    expect(statusConditionMatches("failed", "failed")).toBe(true);
    expect(statusConditionMatches("unknown", "sent")).toBe(false);
  });
});

describe("claiming an enrollment", () => {
  // A one-row table: the update only applies while next_fire_at still holds the value that was read.
  const table = (row: Record<string, string>) => ({
    from: () => ({
      update: (patch: Record<string, string>) => {
        const wanted: Record<string, string> = {};
        const chain = {
          eq: (k: string, v: string) => { wanted[k] = v; return chain; },
          select: async () => {
            const hit = Object.entries(wanted).every(([k, v]) => row[k] === v);
            if (hit) Object.assign(row, patch);
            return { data: hit ? [{ id: row.id }] : [], error: null };
          },
        };
        return chain;
      },
    }),
  });
  it("lets only one of two overlapping sweeps through", async () => {
    const db = table({ id: "1", status: "active", next_fire_at: "t0" });
    const read = { id: "1", next_fire_at: "t0" };
    const results = await Promise.all([claimEnrollment(db, "journey_enrollments", read), claimEnrollment(db, "journey_enrollments", read)]);
    expect(results.sort()).toEqual([false, true]);
  });
});

describe("hand-added list view members", () => {
  it("returns members that belong to the database and have a phone", async () => {
    const chain = (rows: unknown[]) => {
      const c: any = { select: () => c, eq: () => c, order: () => c, in: () => c, not: async () => ({ data: rows, error: null }), range: async () => ({ data: rows, error: null }) };
      return c;
    };
    const db = { from: (t: string) => chain(t === "marketing_contact_list_view_members" ? [{ contact_id: "a" }, { contact_id: "b" }] : [{ id: "a" }]) };
    expect(await listViewMemberContactIds(db, "lv", "distributor")).toEqual(["a"]);
  });
});
