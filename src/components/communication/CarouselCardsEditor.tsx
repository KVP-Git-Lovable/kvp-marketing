import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ArrowLeft, ArrowRight, GalleryHorizontal, Plus, Trash2, Upload, X } from "lucide-react";
import { CAROUSEL_LIMITS, emptyCard, type CardDraft, type CarouselButtonType, type CarouselDraft } from "@/lib/whatsappCarousel";

const BUTTON_LABELS: Record<CarouselButtonType, string> = { URL: "Visit website", PHONE_NUMBER: "Call phone number", QUICK_REPLY: "Quick reply" };

interface Props {
  draft: CarouselDraft;
  onChange: (draft: CarouselDraft) => void;
  /** Uploads a card's image or video and returns its public link, or null on failure. */
  onUpload: (file: File) => Promise<string | null>;
}

/** Cards of a WhatsApp carousel. The button kinds are chosen once and apply to every card, as WhatsApp requires. */
export function CarouselCardsEditor({ draft, onChange, onUpload }: Props) {
  const [uploadingCard, setUploadingCard] = useState<number | null>(null);
  const fileInputs = useRef<Array<HTMLInputElement | null>>([]);
  const L = CAROUSEL_LIMITS;

  const setCard = (index: number, patch: Partial<CardDraft>) =>
    onChange({ ...draft, cards: draft.cards.map((c, i) => (i === index ? { ...c, ...patch } : c)) });
  const setButton = (card: number, button: number, patch: Partial<CardDraft["buttons"][number]>) =>
    setCard(card, { buttons: draft.cards[card].buttons.map((b, i) => (i === button ? { ...b, ...patch } : b)) });
  const move = (index: number, by: number) => {
    const cards = [...draft.cards];
    [cards[index], cards[index + by]] = [cards[index + by], cards[index]];
    onChange({ ...draft, cards });
  };
  const upload = async (index: number, file: File) => {
    setUploadingCard(index);
    const url = await onUpload(file);
    if (url) setCard(index, { media: url });
    setUploadingCard(null);
  };

  return (
    <div className="rounded-md border bg-muted/30 p-3 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <GalleryHorizontal className="h-4 w-4 text-primary" />
          <Label className="text-sm font-medium">Carousel cards</Label>
        </div>
        <span className="text-[11px] text-muted-foreground">{draft.cards.length}/{L.maxCards}</span>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {L.minCards} to {L.maxCards} cards. Each card needs an image or video (use only one kind across cards) and text; title and text together up to {L.cardTextLength} characters.
        The number of cards cannot change after approval. Carousels are always in the Marketing category.
      </p>

      <div className="rounded border bg-background p-3 space-y-2">
        <Label className="text-xs">Buttons on every card</Label>
        {draft.buttonTypes.map((type, i) => (
          <div key={i} className="flex items-center gap-2">
            <Select value={type} onValueChange={(v) => onChange({ ...draft, buttonTypes: draft.buttonTypes.map((t, j) => (j === i ? (v as CarouselButtonType) : t)) })}>
              <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(BUTTON_LABELS) as CarouselButtonType[]).map((t) => <SelectItem key={t} value={t}>{BUTTON_LABELS[t]}</SelectItem>)}
              </SelectContent>
            </Select>
            {draft.buttonTypes.length > 1 && (
              <Button type="button" variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => onChange({ ...draft, buttonTypes: draft.buttonTypes.filter((_, j) => j !== i) })}>
                <X className="h-3 w-3" />
              </Button>
            )}
          </div>
        ))}
        {draft.buttonTypes.length < L.maxButtons && (
          <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => onChange({ ...draft, buttonTypes: [...draft.buttonTypes, "QUICK_REPLY"] })}>
            <Plus className="h-3 w-3 mr-1" /> Add a second button
          </Button>
        )}
        <p className="text-[11px] text-muted-foreground">WhatsApp needs the same buttons, in the same order, on every card. Quick reply taps come back as WhatsApp replies.</p>
      </div>

      {draft.cards.map((card, i) => (
        <div key={i} className="rounded border bg-background p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">Card {i + 1}</span>
            <div className="flex gap-1">
              <Button type="button" variant="ghost" size="icon" className="h-6 w-6" disabled={i === 0} onClick={() => move(i, -1)} title="Move left"><ArrowLeft className="h-3 w-3" /></Button>
              <Button type="button" variant="ghost" size="icon" className="h-6 w-6" disabled={i === draft.cards.length - 1} onClick={() => move(i, 1)} title="Move right"><ArrowRight className="h-3 w-3" /></Button>
              {draft.cards.length > L.minCards && (
                <Button type="button" variant="ghost" size="icon" className="h-6 w-6 text-destructive" onClick={() => onChange({ ...draft, cards: draft.cards.filter((_, j) => j !== i) })} title="Remove card">
                  <Trash2 className="h-3 w-3" />
                </Button>
              )}
            </div>
          </div>
          <div className="flex gap-2">
            <Input className="h-9 text-xs" placeholder="https://… image (JPG, PNG) or video (MP4)" value={card.media} onChange={(e) => setCard(i, { media: e.target.value })} />
            <input ref={(el) => (fileInputs.current[i] = el)} type="file" accept="image/jpeg,image/png,video/mp4" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(i, f); e.target.value = ""; }} />
            <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" disabled={uploadingCard !== null} onClick={() => fileInputs.current[i]?.click()}>
              <Upload className={`h-3.5 w-3.5 mr-1 ${uploadingCard === i ? "animate-pulse" : ""}`} /> {uploadingCard === i ? "Uploading..." : "Upload"}
            </Button>
          </div>
          <Input className="h-9" placeholder="Card title (optional)" value={card.title} onChange={(e) => setCard(i, { title: e.target.value })} />
          <Textarea rows={2} placeholder="Card text" value={card.body} onChange={(e) => setCard(i, { body: e.target.value })} />
          <p className={`text-[11px] text-right ${card.title.length + card.body.length > L.cardTextLength ? "text-destructive" : "text-muted-foreground"}`}>
            {card.title.length + card.body.length}/{L.cardTextLength}
          </p>
          {draft.buttonTypes.map((type, b) => (
            <div key={b} className="grid grid-cols-2 gap-2">
              <Input className="h-9 text-xs" maxLength={L.buttonTitleLength} placeholder={`${BUTTON_LABELS[type]} label`} value={card.buttons[b]?.title ?? ""} onChange={(e) => setButton(i, b, { title: e.target.value })} />
              {type === "URL" && <Input className="h-9 text-xs" placeholder="https://example.com" value={card.buttons[b]?.url ?? ""} onChange={(e) => setButton(i, b, { url: e.target.value })} />}
              {type === "PHONE_NUMBER" && <Input className="h-9 text-xs" placeholder="+919876543210" value={card.buttons[b]?.phone ?? ""} onChange={(e) => setButton(i, b, { phone: e.target.value })} />}
              {type === "QUICK_REPLY" && <p className="text-[11px] text-muted-foreground self-center">Sends this label back as a reply</p>}
            </div>
          ))}
        </div>
      ))}

      {draft.cards.length < L.maxCards && (
        <Button type="button" variant="outline" size="sm" className="w-full" onClick={() => onChange({ ...draft, cards: [...draft.cards, emptyCard()] })}>
          <Plus className="h-3 w-3 mr-1" /> Add card
        </Button>
      )}
    </div>
  );
}

/** WhatsApp-style preview: the message, then cards side by side that scroll sideways. */
export function CarouselPreview({ message, draft }: { message: string; draft: CarouselDraft }) {
  return (
    <div className="space-y-2">
      <div className="rounded-lg bg-background shadow-sm p-3 max-w-sm"><p className="text-sm whitespace-pre-wrap leading-relaxed">{message}</p></div>
      <div className="flex gap-2 overflow-x-auto pb-1 snap-x">
        {draft.cards.map((card, i) => (
          <div key={i} className="w-48 shrink-0 snap-start rounded-lg bg-background shadow-sm overflow-hidden">
            {/\.(jpe?g|png)(\?|$)/i.test(card.media)
              ? <img src={card.media} alt="" className="h-28 w-full object-cover" />
              : <div className="h-28 w-full bg-muted flex items-center justify-center text-[11px] text-muted-foreground px-2 text-center">{card.media ? "Video" : "No media yet"}</div>}
            <div className="p-2 space-y-1">
              {card.title && <p className="text-xs font-semibold">{card.title}</p>}
              <p className="text-xs whitespace-pre-wrap">{card.body || <span className="text-muted-foreground">Card text</span>}</p>
            </div>
            {draft.buttonTypes.map((_, b) => (
              <div key={b} className="border-t py-1.5 text-center text-xs font-medium text-primary">{card.buttons[b]?.title || <span className="text-muted-foreground">Button</span>}</div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
