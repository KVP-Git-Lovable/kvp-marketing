import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Send, MessageSquare, Search, User } from "lucide-react";
import { toast } from "sonner";
import { formatDistanceToNow, format } from "date-fns";
import WhatsAppRequestsPanel from "./WhatsAppRequestsPanel";
import { last10 } from "@/lib/journeyAnalytics";
import { filterConversations, groupConversations, threadFor, type ConvMessage } from "@/lib/whatsappConversations";

interface Retailer {
  id: string;
  name: string;
  phone: string | null;
}

interface RetailerInsights {
  messageCount: number;
  orderCount: number;
  totalSpent: number;
  lastOrderAt: string | null;
}

interface WhatsAppMessage {
  id: string;
  direction: "inbound" | "outbound";
  body: string | null;
  status: string | null;
  created_at: string;
}

interface WhatsAppTemplate {
  id: string;
  name: string;
  status: string;
  twilio_content_sid: string | null;
}

export default function WhatsAppConversationsPanel() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [messageBody, setMessageBody] = useState("");
  const [templateId, setTemplateId] = useState<string>("none");

  // Every retailer / lead with a phone, used to name the chats and to open a chat from the Requests tab.
  const { data: people = [] } = useQuery({
    queryKey: ["whatsapp-conv-people"],
    queryFn: async () => {
      const [r, c] = await Promise.all([
        supabase.from("retailers").select("id, name, phone").not("phone", "is", null).limit(2000),
        supabase.from("marketing_contacts").select("id, name, phone").not("phone", "is", null).limit(5000),
      ]);
      return [
        ...((r.data || []) as Retailer[]).map((x) => ({ ...x, kind: "retailer" as const })),
        ...((c.data || []) as Retailer[]).map((x) => ({ ...x, kind: "lead" as const })),
      ];
    },
  });

  // Every message the number has sent or received, saved by the WhatsApp webhooks.
  const { data: allMessages = [] } = useQuery({
    queryKey: ["whatsapp-all-messages"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_messages")
        .select("id, direction, from_number, to_number, body, status, created_at, retailer_id")
        .order("created_at", { ascending: false })
        .limit(2000);
      if (error) throw error;
      return data as ConvMessage[];
    },
    refetchInterval: 15000,
  });

  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of people) { const k = last10(p.phone); if (k && p.name && (!m.has(k) || p.kind === "retailer")) m.set(k, p.name); }
    return m;
  }, [people]);
  const conversations = useMemo(() => filterConversations(groupConversations(allMessages, names), search), [allMessages, names, search]);
  const selectedConv = useMemo(
    () => groupConversations(allMessages, names).find((c) => c.key === selectedKey) || null,
    [allMessages, names, selectedKey],
  );
  const selectedRetailer = useMemo(
    () => (selectedKey ? people.find((p) => p.kind === "retailer" && last10(p.phone) === selectedKey) || null : null),
    [people, selectedKey],
  );
  const messages = useMemo(() => (selectedKey ? threadFor(allMessages, selectedKey) : []), [allMessages, selectedKey]);
  const openFromRequests = (retailerId: string) => {
    const r = people.find((p) => p.kind === "retailer" && p.id === retailerId);
    if (r) setSelectedKey(last10(r.phone));
  };

  const { data: templates = [] } = useQuery({
    queryKey: ["whatsapp-templates-approved"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_templates")
        .select("id, name, status, twilio_content_sid")
        .eq("status", "approved")
        .order("name");
      if (error) throw error;
      return data as WhatsAppTemplate[];
    },
  });

  const { data: insights } = useQuery({
    queryKey: ["whatsapp-retailer-insights", selectedRetailer?.id],
    enabled: !!selectedRetailer,
    queryFn: async (): Promise<RetailerInsights> => {
      const { count: messageCount } = await supabase
        .from("whatsapp_messages").select("id", { count: "exact", head: true }).eq("retailer_id", selectedRetailer!.id);
      const { data: orders } = await supabase
        .from("orders").select("total_amount, created_at").eq("retailer_id", selectedRetailer!.id).order("created_at", { ascending: false });
      const totalSpent = (orders || []).reduce((sum, o) => sum + (Number(o.total_amount) || 0), 0);
      return {
        messageCount: messageCount || 0,
        orderCount: orders?.length || 0,
        totalSpent,
        lastOrderAt: orders?.[0]?.created_at || null,
      };
    },
  });

  const sendMutation = useMutation({
    mutationFn: async () => {
      if (!selectedConv) throw new Error("Select a conversation first");
      const { data: { session } } = await supabase.auth.getSession();
      // Retailers keep using the original sender; everyone else goes through whatsapp-reply.
      const fn = selectedRetailer ? "whatsapp-send" : "whatsapp-reply";
      const payload: Record<string, unknown> = selectedRetailer ? { retailer_id: selectedRetailer.id } : { phone: selectedConv.phone };
      if (templateId !== "none") {
        payload.template_id = templateId;
      } else {
        if (!messageBody.trim()) throw new Error("Enter a message");
        payload.body = messageBody.trim();
      }
      const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${fn}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token}` },
        body: JSON.stringify(payload),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Failed to send");
      return json;
    },
    onSuccess: () => {
      setMessageBody("");
      setTemplateId("none");
      queryClient.invalidateQueries({ queryKey: ["whatsapp-all-messages"] });
      toast.success("Message sent");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">WhatsApp Conversations</h2>
        <p className="text-xs text-muted-foreground">Every WhatsApp chat on this number, with replies.</p>
      </div>

      <Tabs defaultValue="conversations">
        <TabsList>
          <TabsTrigger value="conversations">All Conversations</TabsTrigger>
          <TabsTrigger value="requests">Requests</TabsTrigger>
        </TabsList>
        <TabsContent value="requests" className="mt-3">
          <WhatsAppRequestsPanel onViewConversation={openFromRequests} />
        </TabsContent>
        <TabsContent value="conversations" className="mt-3">

      <div className="grid grid-cols-1 md:grid-cols-[18rem_1fr] xl:grid-cols-[18rem_1fr_16rem] gap-4">
        <Card>
          <CardContent className="p-3 space-y-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 absolute left-2.5 top-2.5 text-muted-foreground" />
              <Input
                className="pl-8 h-9"
                placeholder="Search name or number..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <ScrollArea className="h-[22rem]">
              <div className="space-y-1">
                {conversations.length === 0 ? (
                  <p className="text-xs text-muted-foreground text-center py-6">No conversations yet</p>
                ) : (
                  conversations.map((c) => (
                    <button
                      key={c.key}
                      type="button"
                      onClick={() => setSelectedKey(c.key)}
                      className={`w-full text-left px-2.5 py-2 rounded-md text-sm transition-colors ${
                        selectedKey === c.key ? "bg-primary/10 text-primary" : "hover:bg-muted"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium truncate">{c.name || c.phone}</span>
                        <span className="text-[10px] text-muted-foreground shrink-0">{formatDistanceToNow(new Date(c.lastAt), { addSuffix: true })}</span>
                      </div>
                      {c.name && <div className="text-[11px] text-muted-foreground">{c.phone}</div>}
                      <div className="text-[11px] text-muted-foreground truncate">{c.lastDirection === "outbound" ? "You: " : ""}{c.lastBody}</div>
                    </button>
                  ))
                )}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-3 flex flex-col h-[26rem]">
            {!selectedConv ? (
              <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground">
                <MessageSquare className="h-10 w-10 mb-2 opacity-50" />
                <p className="text-sm">Select a conversation to view it</p>
              </div>
            ) : (
              <>
                <div className="border-b pb-2 mb-2">
                  <p className="font-medium text-sm">{selectedConv.name || selectedConv.phone}</p>
                  <p className="text-xs text-muted-foreground">{selectedConv.phone}</p>
                </div>
                <ScrollArea className="flex-1">
                  <div className="space-y-2 pr-2">
                    {messages.length === 0 ? (
                      <p className="text-xs text-muted-foreground text-center py-8">No messages yet</p>
                    ) : (
                      messages.map((m) => (
                        <div key={m.id} className={`flex ${m.direction === "outbound" ? "justify-end" : "justify-start"}`}>
                          <div
                            className={`max-w-[75%] rounded-lg px-3 py-2 text-sm ${
                              m.direction === "outbound" ? "bg-primary text-primary-foreground" : "bg-muted"
                            }`}
                          >
                            <p className="whitespace-pre-wrap">{m.body}</p>
                            <div className="flex items-center gap-1.5 mt-1 opacity-70 text-[10px]">
                              <span>{formatDistanceToNow(new Date(m.created_at), { addSuffix: true })}</span>
                              {m.status && <Badge variant="outline" className="text-[9px] px-1 py-0 h-4">{m.status}</Badge>}
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </ScrollArea>
                <div className="pt-2 border-t mt-2 space-y-2">
                  <Select value={templateId} onValueChange={setTemplateId}>
                    <SelectTrigger className="h-9">
                      <SelectValue placeholder="Freeform message (within 24h session)" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Freeform message</SelectItem>
                      {templates.map((t) => (
                        <SelectItem key={t.id} value={t.id}>{t.name} (template)</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {templateId === "none" && (
                    <div className="flex gap-2">
                      <Textarea
                        rows={2}
                        placeholder="Type a message..."
                        value={messageBody}
                        onChange={(e) => setMessageBody(e.target.value)}
                        className="resize-none"
                      />
                      <Button
                        size="icon"
                        className="h-auto shrink-0"
                        onClick={() => sendMutation.mutate()}
                        disabled={sendMutation.isPending || !messageBody.trim()}
                      >
                        <Send className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                  {templateId !== "none" && (
                    <Button
                      className="w-full"
                      onClick={() => sendMutation.mutate()}
                      disabled={sendMutation.isPending}
                    >
                      <Send className="h-4 w-4 mr-2" />
                      Send Template
                    </Button>
                  )}
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card className="hidden xl:block">
          <CardContent className="p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              <User className="h-4 w-4" /> Customer Insights
            </div>
            {!selectedConv ? (
              <p className="text-xs text-muted-foreground">Select a conversation to see insights</p>
            ) : !selectedRetailer ? (
              <div className="space-y-3 text-sm">
                <div><p className="text-[11px] uppercase text-muted-foreground">Contact</p><p className="font-medium">{selectedConv.name || "Not in your contacts"}</p></div>
                <div><p className="text-[11px] uppercase text-muted-foreground">Total Messages</p><p className="font-medium">{selectedConv.count}</p></div>
              </div>
            ) : (
              <div className="space-y-3 text-sm">
                <div>
                  <p className="text-[11px] uppercase text-muted-foreground">Total Messages</p>
                  <p className="font-medium">{insights?.messageCount ?? "—"}</p>
                </div>
                <div>
                  <p className="text-[11px] uppercase text-muted-foreground">Orders</p>
                  <p className="font-medium">{insights?.orderCount ?? "—"}</p>
                </div>
                <div>
                  <p className="text-[11px] uppercase text-muted-foreground">Total Spent</p>
                  <p className="font-medium">₹{(insights?.totalSpent ?? 0).toLocaleString("en-IN")}</p>
                </div>
                <div>
                  <p className="text-[11px] uppercase text-muted-foreground">Last Order</p>
                  <p className="font-medium">
                    {insights?.lastOrderAt ? format(new Date(insights.lastOrderAt), "MMM d, yyyy") : "—"}
                  </p>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
