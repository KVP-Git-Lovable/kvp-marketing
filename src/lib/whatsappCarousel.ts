// Carousel rules are shared with the whatsapp-templates function; the helpers below serve the create screen.
import { readCards, type CarouselButtonType, type CarouselCard } from "../../supabase/functions/_shared/whatsapp-carousel";

export {
  CAROUSEL_LIMITS, buildCarouselType, carouselProblems, mapMediaLinks, mediaKind, readCards,
  type CarouselButton, type CarouselButtonType, type CarouselCard,
} from "../../supabase/functions/_shared/whatsapp-carousel";

/** The form keeps one button pattern for all cards, and each card's own labels and targets. */
export interface CardDraft { title: string; body: string; media: string; buttons: Array<{ title: string; url: string; phone: string }> }
export interface CarouselDraft { buttonTypes: CarouselButtonType[]; cards: CardDraft[] }

const emptyButton = () => ({ title: "", url: "", phone: "" });
export const emptyCard = (): CardDraft => ({ title: "", body: "", media: "", buttons: [emptyButton(), emptyButton()] });
export const emptyCarousel = (): CarouselDraft => ({ buttonTypes: ["URL"], cards: [emptyCard(), emptyCard()] });

export function draftToCards(draft: CarouselDraft): CarouselCard[] {
  return readCards(draft.cards.map((c) => ({
    title: c.title, body: c.body, media: c.media,
    actions: draft.buttonTypes.map((type, i) => ({
      type, title: c.buttons[i]?.title,
      url: type === "URL" ? c.buttons[i]?.url : "",
      phone: type === "PHONE_NUMBER" ? c.buttons[i]?.phone : "",
    })),
  })));
}

/** Rebuilds the form from a stored Twilio carousel (used by Duplicate). */
export function draftFromType(carousel: unknown): CarouselDraft {
  const cards = readCards((carousel as { cards?: unknown } | null)?.cards);
  if (cards.length === 0) return emptyCarousel();
  const buttonTypes = cards[0].actions.slice(0, 2).map((a) => a.type);
  return {
    buttonTypes: buttonTypes.length ? buttonTypes : ["URL"],
    cards: cards.map((c) => ({
      title: c.title ?? "", body: c.body, media: c.media,
      buttons: [0, 1].map((i) => ({ title: c.actions[i]?.title ?? "", url: c.actions[i]?.url ?? "", phone: c.actions[i]?.phone ?? "" })),
    })),
  };
}
