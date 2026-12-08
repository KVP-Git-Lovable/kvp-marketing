import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { buildCarouselType, carouselProblems, mapMediaLinks, readCards } from "../_shared/whatsapp-carousel.ts";
import { explainTwilioError } from "../_shared/twilio-errors.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  // Visible on every response (even a 401) so a deploy can be verified without a login.
  'X-Templates-Build': 'test-delivery-2026-12-08',
};

const CONTENT_API_BASE = 'https://content.twilio.com';

// Collapse stray double slashes in the path portion of a URL.
// Twilio's Content API rejects send-time media URLs that contain `//`
// (error 21620: "Media urls ... are invalid"), even though Supabase
// Storage tolerates them. We strip them defensively everywhere we
// accept a media or CTA URL.
function sanitizeUrl(input: string | null | undefined): string {
  if (typeof input !== 'string') return '';
  const trimmed = input.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    u.pathname = u.pathname.replace(/\/{2,}/g, '/');
    return u.toString();
  } catch {
    return trimmed;
  }
}

// Inspect a Twilio Content `types` map and derive normalized template metadata
// (template type, media URL, whether the media URL is variable-driven, and the
// full set of required {{N}} or {{name}} variables across body + media).
function deriveTwilioMetadata(types: Record<string, any> | null | undefined) {
  const t = types && typeof types === 'object' ? types : {};
  const knownTypes = Object.keys(t);
  const templateType = knownTypes.find((k) => k === 'twilio/media')
    || knownTypes.find((k) => k === 'twilio/text')
    || knownTypes[0]
    || null;

  let mediaUrl: string | null = null;
  let mediaIsVariable = false;
  const media = t['twilio/media'];
  if (media && typeof media === 'object') {
    const candidate = Array.isArray(media.media) ? media.media[0] : media.media;
    if (typeof candidate === 'string' && candidate.length > 0) {
      mediaUrl = candidate;
      mediaIsVariable = /\{\{[^}]+\}\}/.test(candidate);
    }
  }

  const required = new Set<string>();
  const collect = (s: unknown) => {
    if (typeof s !== 'string') return;
    const re = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) !== null) required.add(m[1]);
  };
  const cards = Array.isArray(t['twilio/carousel']?.cards) ? t['twilio/carousel'].cards : [];
  for (const v of [...Object.values(t), ...cards]) {
    if (!v || typeof v !== 'object') continue;
    const obj = v as Record<string, unknown>;
    collect(obj.body);
    collect((obj as any).media);
    if (Array.isArray((obj as any).media)) (obj as any).media.forEach(collect);
    collect((obj as any).header);
    collect((obj as any).footer);
    if (Array.isArray((obj as any).actions)) {
      for (const a of (obj as any).actions) {
        if (a && typeof a === 'object') {
          collect(a.title); collect(a.url); collect(a.phone);
        }
      }
    }
  }

  return {
    templateType,
    mediaUrl,
    mediaIsVariable,
    requiredVariables: Array.from(required),
  };
}

// staging-quickapp's own existing WhatsApp secrets (used by
// send-order-confirmation-whatsapp etc.) — reused here, no new credential.
const TWILIO_GATEWAY = 'https://connector-gateway.lovable.dev/twilio';

// Prefer the linked Twilio connector (gateway); fall back to direct SID/token.
function getTwilioAuth() {
  const lovableKey = Deno.env.get('LOVABLE_API_KEY');
  const connKey = Deno.env.get('TWILIO_API_KEY');
  if (lovableKey && connKey) {
    return { accountSid: '', authHeader: `Bearer ${lovableKey}`, gatewayKey: connKey as string | null };
  }
  const accountSid = Deno.env.get('TWILIO_ACCOUNT_SID');
  const authToken = Deno.env.get('TWILIO_AUTH_TOKEN');
  if (!accountSid || !authToken) return null;
  return {
    accountSid,
    authHeader: 'Basic ' + btoa(`${accountSid}:${authToken}`),
    gatewayKey: null as string | null,
  };
}

// Rewrites Twilio URLs to the connector gateway when it is linked.
function twilioFetch(url: string, init: RequestInit = {}) {
  const lovableKey = Deno.env.get('LOVABLE_API_KEY');
  const connKey = Deno.env.get('TWILIO_API_KEY');
  if (!lovableKey || !connKey) return fetch(url, init);
  let target = url;
  if (url.startsWith(CONTENT_API_BASE)) {
    target = TWILIO_GATEWAY + '/content' + url.slice(CONTENT_API_BASE.length);
  } else {
    const m = url.match(/^https:\/\/api\.twilio\.com\/2010-04-01\/Accounts\/[^/]*(\/.*)$/);
    if (m) target = TWILIO_GATEWAY + m[1];
  }
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${lovableKey}`);
  headers.set('X-Connection-Api-Key', connKey);
  return fetch(target, { ...init, headers });
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ success: false, error: 'Missing authorization' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { data: { user }, error: authError } = await supabase.auth.getUser(
      authHeader.replace('Bearer ', '')
    );
    if (authError || !user) {
      return new Response(JSON.stringify({ success: false, error: 'Unauthorized' }), {
        status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (req.method === 'GET') {
      const url = new URL(req.url);
      const templateId = url.searchParams.get('id');
      const status = url.searchParams.get('status');
      const category = url.searchParams.get('category');

      if (templateId) {
        const { data, error } = await supabase
          .from('whatsapp_templates')
          .select('*')
          .eq('id', templateId)
          .single();

        if (error) {
          return new Response(JSON.stringify({ success: false, error: error.message }), {
            status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(data), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      let query = supabase.from('whatsapp_templates').select('*').order('updated_at', { ascending: false });
      if (status) query = query.eq('status', status);
      if (category) query = query.eq('category', category);

      const { data, error } = await query;
      if (error) {
        return new Response(JSON.stringify({ success: false, error: error.message }), {
          status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify(data), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (req.method === 'DELETE') {
      const body = await req.json();
      const { template_id } = body;

      const { error } = await supabase
        .from('whatsapp_templates')
        .delete()
        .eq('id', template_id);

      if (error) {
        return new Response(JSON.stringify({ success: false, error: error.message }), {
          status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (req.method === 'POST') {
      const body = await req.json();
      const action = body.action || 'create';

      // Lets the screen offer only what this deployed version can create.
      if (action === 'features') {
        return new Response(JSON.stringify({ template_features: ['carousel'] }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      if (action === 'import-from-twilio') {
        const twilio = getTwilioAuth();
        if (!twilio) {
          return new Response(JSON.stringify({ success: false, error: 'Twilio credentials not configured' }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }

        const resp = await twilioFetch(`${CONTENT_API_BASE}/v1/Content`, {
          headers: { 'Authorization': twilio.authHeader },
        });

        if (!resp.ok) {
          const errText = await resp.text();
          console.error('Twilio Content API list error:', errText);
          return new Response(JSON.stringify({ success: false, error: resp.status === 401 ? 'Twilio sign-in failed: the saved Twilio Account SID or Auth Token is wrong. Update them in the project secrets.' : `Twilio API error: ${resp.status}` }), {
            status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }

        const twilioData = await resp.json();
        const contents = twilioData.contents || [];

        let imported = 0;
        let skipped = 0;

        for (const content of contents) {
          const { data: existing } = await supabase
            .from('whatsapp_templates')
            .select('id')
            .eq('twilio_content_sid', content.sid)
            .maybeSingle();

          if (existing) {
            skipped++;
            continue;
          }

          let templateBody = '';
          if (content.types?.['twilio/text']?.body) {
            templateBody = content.types['twilio/text'].body;
          } else if (content.types?.['twilio/media']?.body) {
            templateBody = content.types['twilio/media'].body;
          } else if (content.types?.['twilio/quick-reply']?.body) {
            templateBody = content.types['twilio/quick-reply'].body;
          } else if (content.types?.['twilio/carousel']?.body) {
            templateBody = content.types['twilio/carousel'].body;
          } else {
            templateBody = JSON.stringify(content.types || {});
          }

          let status = 'pending';
          let rejectionReason = null;
          let userInitiatedApproved = false;

          try {
            const approvalResp = await twilioFetch(
              `${CONTENT_API_BASE}/v1/Content/${content.sid}/ApprovalRequests`,
              { headers: { 'Authorization': twilio.authHeader } }
            );
            if (approvalResp.ok) {
              const approvalData = await approvalResp.json();
              const waStatus = approvalData?.whatsapp?.status;
              if (waStatus === 'approved') {
                status = 'approved';
                userInitiatedApproved = true;
              } else if (waStatus === 'rejected') {
                status = 'rejected';
                rejectionReason = approvalData?.whatsapp?.rejection_reason || 'Unknown';
                userInitiatedApproved = false;
              } else if (waStatus) {
                status = waStatus;
              }
            }
          } catch (e) {
            console.error('Error fetching approval for', content.sid, e);
          }

          const categoryMap: Record<string, string> = {
            'twilio/text': 'UTILITY',
            'twilio/media': 'MARKETING',
            'twilio/quick-reply': 'UTILITY',
            'twilio/carousel': 'MARKETING',
          };
          const firstType = Object.keys(content.types || {})[0] || '';
          const category = categoryMap[firstType] || 'UTILITY';
          const meta = deriveTwilioMetadata(content.types);

          await supabase.from('whatsapp_templates').insert({
            name: content.friendly_name || content.sid,
            category,
            language: content.language || 'en',
            body: templateBody,
            twilio_content_sid: content.sid,
            status,
            rejection_reason: rejectionReason,
            user_initiated_approved: userInitiatedApproved,
            created_by: user.id,
            twilio_content_types: content.types || null,
            twilio_template_type: meta.templateType,
            twilio_media_url: meta.mediaUrl,
            twilio_media_is_variable: meta.mediaIsVariable,
            twilio_required_variables: meta.requiredVariables,
            twilio_synced_at: new Date().toISOString(),
          });

          imported++;
        }

        return new Response(JSON.stringify({ imported, skipped, total: contents.length }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      if (action === 'bulk-sync') {
        const twilio = getTwilioAuth();
        if (!twilio) {
          return new Response(JSON.stringify({ success: false, error: 'Twilio credentials not configured' }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }

        const { data: templates } = await supabase
          .from('whatsapp_templates')
          .select('*')
          .in('status', ['submitted', 'pending', 'approved'])
          .not('twilio_content_sid', 'is', null);

        const results = [];
        for (const tmpl of templates || []) {
          try {
            const [approvalResp, contentResp] = await Promise.all([
              twilioFetch(
                `${CONTENT_API_BASE}/v1/Content/${tmpl.twilio_content_sid}/ApprovalRequests`,
                { headers: { 'Authorization': twilio.authHeader } },
              ),
              twilioFetch(
                `${CONTENT_API_BASE}/v1/Content/${tmpl.twilio_content_sid}`,
                { headers: { 'Authorization': twilio.authHeader } },
              ),
            ]);
            const data = await approvalResp.json();
            const whatsappStatus = data?.whatsapp?.status;
            const userInitiatedApproved = whatsappStatus === 'approved';

            const updates: Record<string, unknown> = {
              user_initiated_approved: userInitiatedApproved,
            };
            if (whatsappStatus) {
              updates.status = whatsappStatus;
              updates.rejection_reason = whatsappStatus === 'rejected'
                ? (data?.whatsapp?.rejection_reason || 'Unknown')
                : null;
            }

            if (contentResp.ok) {
              const contentJson = await contentResp.json();
              const meta = deriveTwilioMetadata(contentJson?.types);
              updates.twilio_content_types = contentJson?.types ?? null;
              updates.twilio_template_type = meta.templateType;
              updates.twilio_media_url = meta.mediaUrl;
              updates.twilio_media_is_variable = meta.mediaIsVariable;
              updates.twilio_required_variables = meta.requiredVariables;
              updates.twilio_synced_at = new Date().toISOString();
            }

            await supabase
              .from('whatsapp_templates')
              .update(updates)
              .eq('id', tmpl.id);

            results.push({ id: tmpl.id, status: whatsappStatus || tmpl.status, user_initiated_approved: userInitiatedApproved });
          } catch (e) {
            results.push({ id: tmpl.id, error: String(e) });
          }
        }

        return new Response(JSON.stringify({ synced: results.length, results }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      if (action === 'refresh-status') {
        const { template_id } = body;

        if (!template_id) {
          return new Response(JSON.stringify({ success: false, error: 'template_id is required' }), {
            status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }

        const twilio = getTwilioAuth();
        if (!twilio) {
          return new Response(JSON.stringify({ success: false, error: 'Twilio credentials not configured' }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }

        const { data: template } = await supabase
          .from('whatsapp_templates')
          .select('*')
          .eq('id', template_id)
          .single();

        if (!template || !template.twilio_content_sid) {
          return new Response(JSON.stringify({ success: false, error: 'Template not found or not submitted to Twilio' }), {
            status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }

        const [twilioResponse, contentResp] = await Promise.all([
          twilioFetch(
            `${CONTENT_API_BASE}/v1/Content/${template.twilio_content_sid}/ApprovalRequests`,
            { headers: { 'Authorization': twilio.authHeader } },
          ),
          twilioFetch(
            `${CONTENT_API_BASE}/v1/Content/${template.twilio_content_sid}`,
            { headers: { 'Authorization': twilio.authHeader } },
          ),
        ]);

        const approvalData = await twilioResponse.json();
        let newStatus = template.status;
        let rejectionReason = template.rejection_reason;
        let userInitiatedApproved = false;

        if (twilioResponse.ok) {
          const whatsappStatus = approvalData?.whatsapp?.status;
          if (whatsappStatus === 'approved') {
            newStatus = 'approved';
            userInitiatedApproved = true;
          } else if (whatsappStatus === 'rejected') {
            newStatus = 'rejected';
            rejectionReason = approvalData?.whatsapp?.rejection_reason || 'Unknown reason';
            userInitiatedApproved = false;
          } else if (whatsappStatus) {
            newStatus = whatsappStatus;
          }
        }

        const updates: Record<string, unknown> = {
          status: newStatus,
          rejection_reason: rejectionReason,
          user_initiated_approved: userInitiatedApproved,
        };

        if (contentResp.ok) {
          const contentJson = await contentResp.json();
          const meta = deriveTwilioMetadata(contentJson?.types);
          updates.twilio_content_types = contentJson?.types ?? null;
          updates.twilio_template_type = meta.templateType;
          updates.twilio_media_url = meta.mediaUrl;
          updates.twilio_media_is_variable = meta.mediaIsVariable;
          updates.twilio_required_variables = meta.requiredVariables;
          updates.twilio_synced_at = new Date().toISOString();
        }

        const { data: updated, error: updateError } = await supabase
          .from('whatsapp_templates')
          .update(updates)
          .eq('id', template_id)
          .select()
          .single();

        if (updateError) {
          return new Response(JSON.stringify({ success: false, error: updateError.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }

        return new Response(JSON.stringify(updated), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      if (action === 'verify-media-url') {
        const { url: urlToCheck, template_id } = body;
        let target = typeof urlToCheck === 'string' ? urlToCheck.trim() : '';
        if (!target && template_id) {
          const { data: t } = await supabase.from('whatsapp_templates').select('twilio_media_url').eq('id', template_id).maybeSingle();
          target = t?.twilio_media_url || '';
        }
        if (!target) {
          return new Response(JSON.stringify({ success: false, error: 'No media URL to check' }), {
            status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        try {
          let resp = await fetch(target, { method: 'HEAD' });
          if (!resp.ok || resp.status === 405) {
            resp = await fetch(target, { method: 'GET', headers: { Range: 'bytes=0-0' } });
          }
          return new Response(JSON.stringify({
            url: target, ok: resp.ok || resp.status === 206,
            status: resp.status,
            content_type: resp.headers.get('content-type'),
            content_length: resp.headers.get('content-length'),
          }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        } catch (e) {
          return new Response(JSON.stringify({ url: target, ok: false, error: e instanceof Error ? e.message : String(e) }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      }

      if (action === 'repair-media-url' || action === 'refresh-media-cache') {
        const { template_id } = body;
        if (!template_id) {
          return new Response(JSON.stringify({ success: false, error: 'template_id is required' }), {
            status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const twilio = getTwilioAuth();
        if (!twilio) {
          return new Response(JSON.stringify({ success: false, error: 'Twilio credentials not configured' }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const { data: tmpl } = await supabase.from('whatsapp_templates').select('*').eq('id', template_id).single();
        if (!tmpl) {
          return new Response(JSON.stringify({ success: false, error: 'Template not found' }), {
            status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const rawTypes = (tmpl.twilio_content_types || {}) as Record<string, any>;
        const cleanedTypes: Record<string, any> = JSON.parse(JSON.stringify(rawTypes));
        if (action === 'repair-media-url') {
          mapMediaLinks(cleanedTypes, sanitizeUrl);
        } else {
          // refresh-media-cache: bust Twilio/Meta's cached bytes by appending a cache-busting query param
          mapMediaLinks(cleanedTypes, (u) => { try { const x = new URL(u); x.searchParams.set('_cb', String(Date.now())); return x.toString(); } catch { return u; } });
        }

        const createResp = await twilioFetch(`${CONTENT_API_BASE}/v1/Content`, {
          method: 'POST',
          headers: { 'Authorization': twilio.authHeader, 'Content-Type': 'application/json' },
          body: JSON.stringify({ friendly_name: `${tmpl.name}_${Date.now()}`, language: tmpl.language || 'en', types: cleanedTypes }),
        });
        const createData = await createResp.json();
        if (!createResp.ok || !createData.sid) {
          return new Response(JSON.stringify({ success: false, error: createData?.message || 'Failed to create replacement Content' }), {
            status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }

        try {
          await twilioFetch(`${CONTENT_API_BASE}/v1/Content/${createData.sid}/ApprovalRequests/whatsapp`, {
            method: 'POST',
            headers: { 'Authorization': twilio.authHeader, 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: tmpl.name, category: (tmpl.category || 'UTILITY').toLowerCase() }),
          });
        } catch (e) {
          console.error('Resubmission for approval failed:', e);
        }

        const meta = deriveTwilioMetadata(cleanedTypes);
        const { data: updated, error: updErr } = await supabase.from('whatsapp_templates').update({
          twilio_content_sid: createData.sid,
          twilio_content_types: cleanedTypes,
          twilio_template_type: meta.templateType,
          twilio_media_url: meta.mediaUrl,
          twilio_media_is_variable: meta.mediaIsVariable,
          twilio_required_variables: meta.requiredVariables,
          twilio_synced_at: new Date().toISOString(),
          status: 'submitted',
        }).eq('id', template_id).select().single();
        if (updErr) {
          return new Response(JSON.stringify({ success: false, error: updErr.message }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(updated), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      // Read-only diagnostic: which Twilio credentials this project really uses, which
      // account they belong to (masked) and whether that account owns the template and
      // the configured WhatsApp sender. No secrets are returned.
      if (action === 'twilio-check') {
        const { template_id } = body;
        const mask = (s: unknown) => {
          const v = String(s || '');
          return v.length > 10 ? `${v.slice(0, 6)}…${v.slice(-4)}` : (v ? '(short)' : null);
        };
        const viaGateway = !!(Deno.env.get('LOVABLE_API_KEY') && Deno.env.get('TWILIO_API_KEY'));
        const twilio = getTwilioAuth();
        const configuredSender = Deno.env.get('TWILIO_WHATSAPP_NUMBER') || null;
        const out: Record<string, unknown> = {
          route: viaGateway ? 'connector gateway' : (twilio ? 'direct (saved Account SID + token)' : 'none'),
          configured_sender: configuredSender,
          saved_account_sid: mask(Deno.env.get('TWILIO_ACCOUNT_SID')),
        };
        if (!twilio) {
          out.problem = 'No Twilio credentials are configured for this project.';
          return new Response(JSON.stringify(out), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
        const json = async (r: Response) => { try { return await r.json(); } catch { return null; } };

        // 1) Does the account own this template? Content resources carry their account_sid.
        if (template_id) {
          const { data: t } = await supabase.from('whatsapp_templates').select('twilio_content_sid, name').eq('id', template_id).maybeSingle();
          if (t?.twilio_content_sid) {
            const r = await twilioFetch(`${CONTENT_API_BASE}/v1/Content/${t.twilio_content_sid}`, { headers: { 'Authorization': twilio.authHeader } });
            const d = await json(r);
            out.template = {
              name: t.name, content_sid: t.twilio_content_sid, http_status: r.status,
              found_in_account: r.ok, account_sid: r.ok ? mask(d?.account_sid) : null,
              error: r.ok ? null : (d?.message || `HTTP ${r.status}`),
            };
          }
        }

        // 2) Is the configured sender a WhatsApp sender of this account? (Senders API; direct route only,
        //    the connector gateway may not expose it.)
        try {
          const sendersUrl = 'https://messaging.twilio.com/v2/Channels/Senders?Channel=whatsapp&PageSize=50';
          const r = viaGateway
            ? await fetch(`${TWILIO_GATEWAY}/v2/Channels/Senders?Channel=whatsapp&PageSize=50`, {
                headers: { 'Authorization': twilio.authHeader, 'X-Connection-Api-Key': String(twilio.gatewayKey) },
              })
            : await fetch(sendersUrl, { headers: { 'Authorization': twilio.authHeader } });
          const d = await json(r);
          if (r.ok && Array.isArray(d?.senders)) {
            const ids: string[] = d.senders.map((s: { sender_id?: string }) => String(s.sender_id || '').replace(/^whatsapp:/, ''));
            out.whatsapp_senders = ids;
            out.configured_sender_registered = configuredSender ? ids.includes(configuredSender) : null;
          } else {
            out.whatsapp_senders_unavailable = d?.message || `HTTP ${r.status}`;
          }
        } catch (e) {
          out.whatsapp_senders_unavailable = e instanceof Error ? e.message : 'request failed';
        }

        return new Response(JSON.stringify(out), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      // What happened to the latest test send of a template, read from Twilio (Twilio only knows the
      // final outcome after Meta has tried to deliver, so "accepted" at send time is not "delivered").
      if (action === 'test-delivery') {
        const { template_id } = body;
        const reply = (payload: unknown) => new Response(JSON.stringify(payload), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        const { data: last } = await supabase.from('whatsapp_message_log')
          .select('id, twilio_sid, to_number, created_at, status, error_code, error_message')
          .eq('template_id', template_id).like('body', '[Test]%').order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (!last) return reply({ success: false, error: 'No test send found for this template yet.' });
        if (!last.twilio_sid) {
          return reply({ success: true, to: last.to_number, sent_at: last.created_at, status: 'failed', error_code: last.error_code,
            error_message: last.error_message, explanation: explainTwilioError(last.error_code) ?? last.error_message });
        }
        const twilio = getTwilioAuth();
        if (!twilio) return reply({ success: false, error: 'Twilio credentials not configured' });
        const resp = await twilioFetch(`https://api.twilio.com/2010-04-01/Accounts/${twilio.accountSid}/Messages/${last.twilio_sid}.json`, {
          headers: { 'Authorization': twilio.authHeader },
        });
        const msg = await resp.json().catch(() => ({}));
        if (!resp.ok) return reply({ success: false, error: msg?.message || `Twilio error ${resp.status}` });
        const status = String(msg.status || 'unknown');
        const errorCode = msg.error_code != null ? String(msg.error_code) : null;
        await supabase.from('whatsapp_message_log').update({
          status: ['failed', 'undelivered'].includes(status) ? 'failed' : status, error_code: errorCode, error_message: msg.error_message ?? null,
          updated_at: new Date().toISOString(),
        }).eq('id', last.id);
        return reply({
          success: true, sid: last.twilio_sid, to: last.to_number, sent_at: last.created_at, status,
          error_code: errorCode, error_message: msg.error_message ?? null, explanation: explainTwilioError(errorCode),
        });
      }

      if (action === 'send-test') {
        const { template_id, to, variables } = body;
        if (!template_id || !to) {
          return new Response(JSON.stringify({ success: false, error: 'template_id and to are required' }), {
            status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const { data: tmpl } = await supabase.from('whatsapp_templates').select('twilio_content_sid, status, name, body').eq('id', template_id).single();
        if (!tmpl?.twilio_content_sid) {
          return new Response(JSON.stringify({ success: false, error: 'Template has not been submitted to Twilio yet' }), {
            status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        if (tmpl.status !== 'approved') {
          return new Response(JSON.stringify({ success: false, error: 'Template is not approved yet — test sends can only use an approved template' }), {
            status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const twilio = getTwilioAuth();
        if (!twilio) {
          return new Response(JSON.stringify({ success: false, error: 'Twilio credentials not configured' }), {
            status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        const fromNumber = Deno.env.get('TWILIO_WHATSAPP_NUMBER') || '+917411681616';
        const toNumber = String(to).startsWith('+') ? String(to) : `+91${String(to).replace(/\D/g, '')}`;
        const params = new URLSearchParams({
          To: `whatsapp:${toNumber}`,
          From: `whatsapp:${fromNumber}`,
          ContentSid: tmpl.twilio_content_sid,
        });
        if (variables && typeof variables === 'object' && Object.keys(variables).length > 0) {
          params.set('ContentVariables', JSON.stringify(variables));
        }
        const sendResp = await twilioFetch(`https://api.twilio.com/2010-04-01/Accounts/${twilio.accountSid}/Messages.json`, {
          method: 'POST',
          headers: { 'Authorization': twilio.authHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params,
        });
        const sendData = await sendResp.json();
        const logStatus = sendResp.ok ? 'sent' : 'failed';

        // Log the test send the same way journeys/production sends do, so it
        // shows up in Conversations/cost tracking instead of being invisible.
        const { data: matchedRetailer } = await supabase.from('retailers').select('id').eq('phone', toNumber).maybeSingle();
        await supabase.from('whatsapp_message_log').insert({
          retailer_id: matchedRetailer?.id || null,
          to_number: toNumber,
          template_id,
          body: `[Test] ${tmpl.name}`,
          status: logStatus,
          twilio_sid: sendData?.sid || null,
          error_code: sendResp.ok ? null : String(sendData?.code || sendResp.status),
          error_message: sendResp.ok ? null : (sendData?.message || 'Twilio send failed'),
          sent_by: user.id,
        });
        await supabase.from('whatsapp_messages').insert({
          retailer_id: matchedRetailer?.id || null,
          direction: 'outbound',
          from_number: fromNumber,
          to_number: toNumber,
          body: `[Test] ${tmpl.name}`,
          status: logStatus,
          twilio_sid: sendData?.sid || null,
        });

        if (!sendResp.ok) {
          const code = Number(sendData?.code);
          const friendly = (code === 21212 || code === 63007 || code === 21606)
            ? `The sending number ${fromNumber} is not set up as a WhatsApp sender on your Twilio account. Register it in Twilio (Messaging → Senders → WhatsApp senders) or update the TWILIO_WHATSAPP_NUMBER secret to an approved WhatsApp sender.`
            : (sendData?.message || `Twilio error ${sendResp.status}`);
          // 200 with success:false: Twilio rejections are expected config issues, not server crashes.
          return new Response(JSON.stringify({ success: false, error: friendly, code: sendData?.code }), {
            status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ success: true, sid: sendData.sid }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // --- Create template (default action) ---
      // Supports three Twilio Content types:
      //   - twilio/text             (default, body only)
      //   - twilio/media            (header media URL + body)
      //   - twilio/call-to-action   (body + up to 2 URL/PHONE buttons)
      //   - twilio/carousel         (body + 2 to 10 cards; see _shared/whatsapp-carousel.ts)
      const {
        name,
        category: requestedCategory,
        language,
        body: templateBody,
        content_type: contentTypeRaw,
        media_url: mediaUrl,
        cta_actions: ctaActionsRaw,
        variable_samples: variableSamplesRaw,
      } = body;

      const contentType: 'text' | 'media' | 'call_to_action' | 'carousel' =
        contentTypeRaw === 'media' || contentTypeRaw === 'call_to_action' || contentTypeRaw === 'carousel' ? contentTypeRaw : 'text';
      // WhatsApp only allows carousels in the Marketing category.
      const category = contentType === 'carousel' ? 'MARKETING' : requestedCategory;

      const MARKER_RE = /\n?<!--vars:\{[^}]*\}-->/;
      const twilioCleanBody = typeof templateBody === 'string'
        ? templateBody.replace(MARKER_RE, '').trimEnd()
        : templateBody;

      if (!name || !category || !templateBody) {
        return new Response(JSON.stringify({ success: false, error: 'Please fill in the template name, category and message text.' }), {
          status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      if (!/^[a-z][a-z0-9_]*$/.test(name)) {
        return new Response(JSON.stringify({ success: false, error: 'Name must be lowercase with underscores only' }), {
          status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      if (!['UTILITY', 'MARKETING', 'AUTHENTICATION'].includes(category)) {
        return new Response(JSON.stringify({ success: false, error: 'Invalid category' }), {
          status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      if (contentType === 'media') {
        if (typeof mediaUrl !== 'string' || mediaUrl.trim().length === 0) {
          return new Response(JSON.stringify({ success: false, error: 'media_url is required for media templates' }), {
            status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
      }

      type CtaAction = { type: 'URL' | 'PHONE_NUMBER'; title: string; url?: string; phone?: string };
      let ctaActions: CtaAction[] = [];
      if (contentType === 'call_to_action') {
        if (!Array.isArray(ctaActionsRaw) || ctaActionsRaw.length === 0 || ctaActionsRaw.length > 2) {
          return new Response(JSON.stringify({ success: false, error: 'call_to_action requires 1-2 actions' }), {
            status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        for (const a of ctaActionsRaw) {
          if (!a || typeof a !== 'object') continue;
          const type = a.type === 'PHONE_NUMBER' ? 'PHONE_NUMBER' : 'URL';
          const title = typeof a.title === 'string' ? a.title.trim() : '';
          if (!title) {
            return new Response(JSON.stringify({ success: false, error: 'Each CTA button needs a title' }), {
              status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            });
          }
          if (type === 'URL') {
            const url = typeof a.url === 'string' ? a.url.trim() : '';
            if (!url) {
              return new Response(JSON.stringify({ success: false, error: `CTA "${title}" needs a URL` }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
              });
            }
            ctaActions.push({ type, title, url });
          } else {
            const phone = typeof a.phone === 'string' ? a.phone.trim() : '';
            if (!phone) {
              return new Response(JSON.stringify({ success: false, error: `CTA "${title}" needs a phone number` }), {
                status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
              });
            }
            ctaActions.push({ type, title, phone });
          }
        }
      }

      const carouselCards = contentType === 'carousel' ? readCards(body.carousel_cards) : [];
      if (contentType === 'carousel') {
        const problems = carouselProblems(String(twilioCleanBody ?? ''), carouselCards);
        if (problems.length > 0) {
          return new Response(JSON.stringify({ success: false, error: problems.join(' ') }), {
            status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        carouselCards.forEach((card) => {
          card.media = sanitizeUrl(card.media);
          card.actions.forEach((a) => { if (a.type === 'URL') a.url = sanitizeUrl(a.url); });
        });
      }

      const twilioTypes: Record<string, any> = {};
      if (contentType === 'carousel') {
        twilioTypes['twilio/carousel'] = buildCarouselType(String(twilioCleanBody), carouselCards);
      } else if (contentType === 'media') {
        twilioTypes['twilio/media'] = {
          body: twilioCleanBody,
          media: [sanitizeUrl(mediaUrl)],
        };
      } else if (contentType === 'call_to_action') {
        twilioTypes['twilio/call-to-action'] = {
          body: twilioCleanBody,
          actions: ctaActions.map((a) =>
            a.type === 'URL'
              ? { type: 'URL', title: a.title, url: sanitizeUrl(a.url) }
              : { type: 'PHONE_NUMBER', title: a.title, phone: a.phone },
          ),
        };
      } else {
        twilioTypes['twilio/text'] = { body: twilioCleanBody };
      }

      const meta = deriveTwilioMetadata(twilioTypes);

      const variableSamples: Record<string, string> = {};
      if (variableSamplesRaw && typeof variableSamplesRaw === 'object') {
        for (const key of meta.requiredVariables) {
          const v = (variableSamplesRaw as Record<string, unknown>)[key];
          if (typeof v === 'string' && v.trim().length > 0) {
            variableSamples[key] = v.trim();
          }
        }
      }
      const missingSamples = meta.requiredVariables.filter((k) => !variableSamples[k]);
      if (missingSamples.length > 0) {
        return new Response(
          JSON.stringify({
            error: `Sample value required for variable(s): ${missingSamples.map((k) => `{{${k}}}`).join(', ')}`,
          }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
        );
      }

      // Carousels go to Twilio first, so one that is refused leaves nothing half-saved, and the reason is shown.
      if (contentType === 'carousel') {
        const reply = (payload: unknown, status = 200) =>
          new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        const twilio = getTwilioAuth();
        if (!twilio) return reply({ success: false, error: 'Twilio credentials not configured' });
        const jsonHeaders = { 'Authorization': twilio.authHeader, 'Content-Type': 'application/json' };
        const createResp = await twilioFetch(`${CONTENT_API_BASE}/v1/Content`, {
          method: 'POST', headers: jsonHeaders,
          body: JSON.stringify({ friendly_name: name, language: language || 'en', variables: variableSamples, types: twilioTypes }),
        });
        const created = await createResp.json().catch(() => ({}));
        if (!createResp.ok || !created.sid) {
          console.error('Twilio refused the carousel:', JSON.stringify(created));
          return reply({ success: false, error: `Twilio did not accept the carousel: ${created?.message || `HTTP ${createResp.status}`}` });
        }
        const discard = () => twilioFetch(`${CONTENT_API_BASE}/v1/Content/${created.sid}`, { method: 'DELETE', headers: { 'Authorization': twilio.authHeader } })
          .catch((e) => console.error('Could not remove the unused Twilio content:', e));
        const approvalResp = await twilioFetch(`${CONTENT_API_BASE}/v1/Content/${created.sid}/ApprovalRequests/whatsapp`, {
          method: 'POST', headers: jsonHeaders, body: JSON.stringify({ name, category: 'marketing' }),
        });
        if (!approvalResp.ok) {
          const refusal = await approvalResp.json().catch(() => ({}));
          await discard();
          return reply({ success: false, error: `WhatsApp approval request was refused: ${refusal?.message || `HTTP ${approvalResp.status}`}` });
        }
        const { data: saved, error: saveError } = await supabase.from('whatsapp_templates').insert({
          name, category, language: language || 'en', body: templateBody, status: 'submitted', created_by: user.id,
          twilio_content_sid: created.sid, twilio_content_types: twilioTypes, twilio_template_type: meta.templateType,
          twilio_media_url: meta.mediaUrl, twilio_media_is_variable: meta.mediaIsVariable,
          twilio_required_variables: meta.requiredVariables, twilio_synced_at: new Date().toISOString(),
        }).select().single();
        if (saveError) {
          await discard();
          return reply({ success: false, error: saveError.message }, 500);
        }
        return reply(saved, 201);
      }

      const { data: template, error: insertError } = await supabase
        .from('whatsapp_templates')
        .insert({
          name,
          category,
          language: language || 'en',
          body: templateBody,
          status: 'draft',
          created_by: user.id,
          twilio_content_types: twilioTypes,
          twilio_template_type: meta.templateType,
          twilio_media_url: meta.mediaUrl,
          twilio_media_is_variable: meta.mediaIsVariable,
          twilio_required_variables: meta.requiredVariables,
          twilio_synced_at: new Date().toISOString(),
        })
        .select()
        .single();

      if (insertError) {
        return new Response(JSON.stringify({ success: false, error: insertError.message }), {
          status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const twilio = getTwilioAuth();
      if (twilio) {
        try {
          const twilioResponse = await twilioFetch(`${CONTENT_API_BASE}/v1/Content`, {
            method: 'POST',
            headers: {
              'Authorization': twilio.authHeader,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              friendly_name: name,
              language: language || 'en',
              variables: variableSamples,
              types: twilioTypes,
            }),
          });

          const twilioData = await twilioResponse.json();

          if (twilioResponse.ok && twilioData.sid) {
            try {
              await twilioFetch(`${CONTENT_API_BASE}/v1/Content/${twilioData.sid}/ApprovalRequests/whatsapp`, {
                method: 'POST',
                headers: {
                  'Authorization': twilio.authHeader,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  name,
                  category: category.toLowerCase(),
                }),
              });
            } catch (approvalErr) {
              console.error('WhatsApp approval submission error:', approvalErr);
            }

            await supabase
              .from('whatsapp_templates')
              .update({
                twilio_content_sid: twilioData.sid,
                status: 'submitted',
              })
              .eq('id', template.id);

            template.twilio_content_sid = twilioData.sid;
            template.status = 'submitted';
          } else {
            console.error('Twilio Content API error:', JSON.stringify(twilioData));
          }
        } catch (twilioError) {
          console.error('Twilio submission error:', twilioError);
        }
      }

      return new Response(JSON.stringify(template), {
        status: 201, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ success: false, error: 'Method not allowed' }), {
      status: 405, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    console.error('Error:', error);
    return new Response(JSON.stringify({ success: false, error: error instanceof Error ? error.message : 'Unknown error' }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
