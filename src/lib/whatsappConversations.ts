import { last10 } from "@/lib/journeyAnalytics";

export interface ConvMessage {
  id: string;
  direction: string;
  from_number: string;
  to_number: string;
  body: string | null;
  status: string | null;
  created_at: string;
  retailer_id?: string | null;
}

export interface Conversation {
  key: string; // last 10 digits of the contact's number
  phone: string;
  name: string | null;
  lastBody: string;
  lastAt: string;
  lastDirection: string;
  count: number;
}

/** One entry per contact number, newest conversation first. Names come from `names` (keyed by last 10 digits). */
export function groupConversations(messages: ConvMessage[], names: Map<string, string>): Conversation[] {
  const byKey = new Map<string, Conversation>();
  for (const m of messages) {
    const phone = m.direction === "inbound" ? m.from_number : m.to_number;
    const key = last10(phone);
    if (!key) continue;
    const cur = byKey.get(key);
    if (!cur) {
      byKey.set(key, { key, phone, name: names.get(key) ?? null, lastBody: m.body || "", lastAt: m.created_at, lastDirection: m.direction, count: 1 });
    } else {
      cur.count += 1;
      if (m.created_at > cur.lastAt) {
        cur.lastAt = m.created_at; cur.lastBody = m.body || ""; cur.lastDirection = m.direction;
      }
    }
  }
  return [...byKey.values()].sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
}

export function filterConversations(list: Conversation[], term: string): Conversation[] {
  const t = term.trim().toLowerCase();
  if (!t) return list;
  const digits = t.replace(/\D/g, "");
  return list.filter((c) => (c.name || "").toLowerCase().includes(t) || (digits && c.key.includes(digits)));
}

/** Messages that belong to one contact, oldest first. */
export function threadFor(messages: ConvMessage[], key: string): ConvMessage[] {
  return messages
    .filter((m) => last10(m.direction === "inbound" ? m.from_number : m.to_number) === key)
    .sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
}
