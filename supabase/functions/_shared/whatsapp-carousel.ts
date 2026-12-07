// Rules for WhatsApp carousel templates (Twilio content type "twilio/carousel"), shared by the
// whatsapp-templates function and the create screen. Tested in src/lib/whatsappCarousel.test.ts.
// Keep this file free of imports so both Deno and Vite can load it.
// deno-lint-ignore-file no-explicit-any

export type CarouselButtonType = 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER';
export interface CarouselButton { type: CarouselButtonType; title: string; url?: string; phone?: string; id?: string }
export interface CarouselCard { title?: string; body: string; media: string; actions: CarouselButton[] }

export const CAROUSEL_LIMITS = {
  minCards: 2, maxCards: 10, messageLength: 1024, cardTextLength: 160, maxButtons: 2, buttonTitleLength: 25,
  urlLength: 2000, imageBytes: 5 * 1024 * 1024, videoBytes: 16 * 1024 * 1024,
} as const;

const BUTTON_TYPES: CarouselButtonType[] = ['QUICK_REPLY', 'URL', 'PHONE_NUMBER'];
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const hasVariable = (v: string) => /\{\{[^}]*\}\}/.test(v);

/** 'image' or 'video' when the link's file type says so, otherwise null. */
export function mediaKind(url: string): 'image' | 'video' | null {
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (/\.(jpe?g|png)$/.test(path)) return 'image';
  if (/\.(mp4|3gp)$/.test(path)) return 'video';
  return null;
}

/** Turns whatever was submitted into cards with trimmed strings; anything unusable becomes blank. */
export function readCards(input: unknown): CarouselCard[] {
  if (!Array.isArray(input)) return [];
  return input.map((c: any) => ({
    title: text(c?.title),
    body: text(c?.body),
    media: text(c?.media),
    actions: (Array.isArray(c?.actions) ? c.actions : []).map((a: any) => ({
      type: BUTTON_TYPES.includes(a?.type) ? a.type : 'QUICK_REPLY',
      title: text(a?.title), url: text(a?.url), phone: text(a?.phone), id: text(a?.id),
    })),
  }));
}

/** Every reason Twilio or WhatsApp would turn the carousel down; empty when it is ready to submit. */
export function carouselProblems(message: string, cards: CarouselCard[]): string[] {
  const problems: string[] = [];
  const L = CAROUSEL_LIMITS;
  if (!message.trim()) problems.push('Add the message shown above the cards.');
  if (message.length > L.messageLength) problems.push(`The message above the cards is over ${L.messageLength} characters.`);
  if (cards.length < L.minCards || cards.length > L.maxCards) problems.push(`A carousel needs ${L.minCards} to ${L.maxCards} cards.`);

  const pattern = cards[0]?.actions.map((a) => a.type).join(',') ?? '';
  const kinds = new Set<string>();
  cards.forEach((card, i) => {
    const say = (m: string) => problems.push(`Card ${i + 1}: ${m}`);
    const title = card.title ?? '';
    if (!card.media) say('add an image or video.');
    else if (!/^https:\/\/\S+$/i.test(card.media)) say('the media link must start with https://.');
    const kind = mediaKind(card.media);
    if (kind) kinds.add(kind);
    if (!card.body) say('add the card text.');
    if (title.length + card.body.length > L.cardTextLength) say(`title and text together are over ${L.cardTextLength} characters.`);
    if (card.actions.length < 1 || card.actions.length > L.maxButtons) say(`needs 1 or ${L.maxButtons} buttons.`);
    if (card.actions.map((a) => a.type).join(',') !== pattern) say('buttons must be the same kinds, in the same order, as on card 1.');
    if ([title, card.body, card.media, ...card.actions.flatMap((a) => [a.title, a.url ?? '', a.phone ?? ''])].some(hasVariable)) {
      say('variables are only supported in the message above the cards.');
    }
    card.actions.forEach((a, b) => {
      const button = `button ${b + 1}`;
      if (!a.title) say(`${button} needs a label.`);
      else if (a.title.length > L.buttonTitleLength) say(`${button} label is over ${L.buttonTitleLength} characters.`);
      if (a.type === 'URL' && (!/^https?:\/\/\S+$/i.test(a.url ?? '') || (a.url ?? '').length > L.urlLength)) say(`${button} needs a web address starting with http:// or https://.`);
      if (a.type === 'PHONE_NUMBER' && !/^\+[1-9]\d{6,14}$/.test(a.phone ?? '')) say(`${button} needs a phone number with country code, such as +919876543210.`);
    });
  });
  if (kinds.size > 1) problems.push('Use only images or only videos across the cards.');
  return problems;
}

/** The value Twilio expects under types["twilio/carousel"]. */
export function buildCarouselType(message: string, cards: CarouselCard[]) {
  return {
    body: message,
    cards: cards.map((card, i) => ({
      ...(card.title ? { title: card.title } : {}),
      body: card.body,
      media: card.media,
      actions: card.actions.map((a, b) =>
        a.type === 'URL' ? { type: a.type, title: a.title, url: a.url }
          : a.type === 'PHONE_NUMBER' ? { type: a.type, title: a.title, phone: a.phone }
            : { type: a.type, title: a.title, id: a.id || `card${i + 1}_button${b + 1}` }),
    })),
  };
}

/** Applies a change to every media link in a Twilio types map, carousel cards included. */
export function mapMediaLinks(types: Record<string, any>, change: (url: string) => string): void {
  const apply = (obj: any) => {
    if (!obj || typeof obj !== 'object') return;
    if (typeof obj.media === 'string') obj.media = change(obj.media);
    if (Array.isArray(obj.media)) obj.media = obj.media.map((m: unknown) => (typeof m === 'string' ? change(m) : m));
    if (Array.isArray(obj.cards)) obj.cards.forEach(apply);
  };
  Object.values(types).forEach(apply);
}
