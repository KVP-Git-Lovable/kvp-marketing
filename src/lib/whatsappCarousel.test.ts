import { describe, expect, it } from "vitest";
import { buildCarouselType, carouselProblems, draftFromType, draftToCards, emptyCarousel, mapMediaLinks, mediaKind, type CarouselCard } from "./whatsappCarousel";

const card = (over: Partial<CarouselCard> = {}): CarouselCard => ({
  title: "Tea", body: "Winter blend", media: "https://x.in/a.jpg",
  actions: [{ type: "URL", title: "Shop", url: "https://x.in" }], ...over,
});
const problems = (cards: CarouselCard[], message = "New arrivals") => carouselProblems(message, cards);

describe("carousel rules", () => {
  it("accepts two matching cards", () => expect(problems([card(), card()])).toEqual([]));
  it("needs two to ten cards and a message", () => {
    expect(problems([card()])).toHaveLength(1);
    expect(problems(Array.from({ length: 11 }, () => card()))).toHaveLength(1);
    expect(problems([card(), card()], " ")).toHaveLength(1);
    expect(problems([card(), card()], "x".repeat(1025))).toHaveLength(1);
  });
  it("counts title and text together", () => {
    expect(problems([card(), card({ title: "t".repeat(60), body: "b".repeat(101) })])[0]).toContain("Card 2");
    expect(problems([card(), card({ title: "t".repeat(60), body: "b".repeat(100) })])).toEqual([]);
  });
  it("requires the same buttons in the same order", () => {
    const two = card({ actions: [{ type: "QUICK_REPLY", title: "Yes" }, { type: "URL", title: "Shop", url: "https://x.in" }] });
    const swapped = card({ actions: [...two.actions].reverse() });
    expect(problems([two, two])).toEqual([]);
    expect(problems([two, swapped])[0]).toContain("same order");
    expect(problems([two, card()])[0]).toContain("same order");
  });
  it("checks labels, links, phones, media and variables", () => {
    expect(problems([card(), card({ media: "" })])[0]).toContain("image or video");
    expect(problems([card(), card({ media: "https://x.in/b.mp4" })])[0]).toContain("only images or only videos");
    expect(problems([card(), card({ body: "Hi {{name}}" })])[0]).toContain("variables");
    expect(problems([card(), card({ actions: [{ type: "URL", title: "x".repeat(26), url: "x.in" }] })])).toHaveLength(2);
    const phone = card({ actions: [{ type: "PHONE_NUMBER", title: "Call", phone: "98765" }] });
    expect(problems([phone, phone])).toHaveLength(2);
  });
});

describe("carousel payload", () => {
  it("keeps only the fields each button needs and gives quick replies an id", () => {
    const built = buildCarouselType("Hi {{1}}", [card({ title: "", actions: [{ type: "QUICK_REPLY", title: "Yes", url: "", phone: "" }] })]);
    expect(built).toEqual({ body: "Hi {{1}}", cards: [{ body: "Winter blend", media: "https://x.in/a.jpg", actions: [{ type: "QUICK_REPLY", title: "Yes", id: "card1_button1" }] }] });
  });
  it("survives a round trip through the form", () => {
    const draft = emptyCarousel();
    draft.cards.forEach((c, i) => Object.assign(c, { body: `Card ${i}`, media: "https://x.in/a.png", buttons: [{ title: "Shop", url: "https://x.in", phone: "ignored" }] }));
    const type = buildCarouselType("Hello", draftToCards(draft));
    expect(type.cards[0].actions[0]).toEqual({ type: "URL", title: "Shop", url: "https://x.in" });
    expect(buildCarouselType("Hello", draftToCards(draftFromType(type)))).toEqual(type);
  });
  it("reaches media links on every card and leaves other types working", () => {
    const types = { "twilio/carousel": { cards: [{ media: "a" }, { media: "b" }] }, "twilio/media": { media: ["c"] } };
    mapMediaLinks(types, (u) => `${u}!`);
    expect(types).toEqual({ "twilio/carousel": { cards: [{ media: "a!" }, { media: "b!" }] }, "twilio/media": { media: ["c!"] } });
  });
  it("tells images from videos", () => {
    expect([mediaKind("https://x/a.JPG?b=1"), mediaKind("https://x/a.mp4"), mediaKind("https://x/a")]).toEqual(["image", "video", null]);
  });
});
