import { describe, expect, it } from "vitest";
import { filterConversations, groupConversations, threadFor, type ConvMessage } from "./whatsappConversations";

const m = (id: string, direction: string, from: string, to: string, at: string, body = id): ConvMessage =>
  ({ id, direction, from_number: from, to_number: to, body, status: null, created_at: at });

const msgs = [
  m("a", "inbound", "+919876543210", "+917411681616", "2026-12-08T10:00:00Z"),
  m("b", "outbound", "+917411681616", "+919876543210", "2026-12-08T10:01:00Z"),
  m("c", "inbound", "whatsapp:+918888877777", "+917411681616", "2026-12-09T09:00:00Z"),
  m("d", "inbound", "9876543210", "+917411681616", "2026-12-09T11:00:00Z"),
];

describe("whatsapp conversations", () => {
  it("groups by number regardless of formatting, newest first", () => {
    const list = groupConversations(msgs, new Map([["9876543210", "Asha"]]));
    expect(list.map((c) => c.key)).toEqual(["9876543210", "8888877777"]);
    expect(list[0]).toMatchObject({ name: "Asha", count: 3, lastBody: "d" });
  });
  it("filters by name or digits", () => {
    const list = groupConversations(msgs, new Map([["9876543210", "Asha"]]));
    expect(filterConversations(list, "ash")).toHaveLength(1);
    expect(filterConversations(list, "88888")).toHaveLength(1);
    expect(filterConversations(list, "")).toHaveLength(2);
  });
  it("builds a thread oldest first with both directions", () => {
    expect(threadFor(msgs, "9876543210").map((x) => x.id)).toEqual(["a", "b", "d"]);
  });
});
