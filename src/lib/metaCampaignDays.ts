import { endOfDay, format, startOfDay } from "date-fns";

export interface CalendarCampaign { id: string; name: string }
export interface DatedCampaign extends CalendarCampaign { start_date: string | null; end_date: string | null }

/** Puts each campaign on every day its window touches, including its first and last day. */
export function campaignsByDay(campaigns: DatedCampaign[], days: Date[]): Map<string, CalendarCampaign[]> {
  const byDay = new Map<string, CalendarCampaign[]>();
  for (const day of days) {
    const from = startOfDay(day).getTime(), to = endOfDay(day).getTime();
    const hits = campaigns.filter((c) => c.start_date
      && new Date(c.start_date).getTime() <= to && (!c.end_date || new Date(c.end_date).getTime() >= from));
    if (hits.length) byDay.set(format(day, "yyyy-MM-dd"), hits.map(({ id, name }) => ({ id, name })));
  }
  return byDay;
}
