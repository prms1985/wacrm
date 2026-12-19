-- Sync real customer messages after the webhook's own create_deal automations.
-- The board also runs this for the backlog, including accounts whose first
-- pipeline was created after their first reply. Both paths use the same claim.
BEGIN;

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS pipeline_synced_inbound_at timestamptz;

-- A team member can record the reason without changing the sales stage,
-- status, value or notes. NULL means use the conversation's current signals.
ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS follow_up_reason text
  CHECK (follow_up_reason IN ('lead', 'price', 'follow_up', 'no_response', 'other', 'declined'));

CREATE INDEX IF NOT EXISTS idx_conversations_pipeline_pending
  ON public.conversations (account_id)
  WHERE status <> 'closed' AND last_inbound_at IS NOT NULL
    AND (pipeline_synced_inbound_at IS NULL OR pipeline_synced_inbound_at < last_inbound_at);
CREATE INDEX IF NOT EXISTS idx_deals_pipeline_contact
  ON public.deals (account_id, pipeline_id, contact_id);

-- A contact deletion cascades to its conversation. Preserve its deals as in 004.
ALTER TABLE public.deals DROP CONSTRAINT IF EXISTS deals_conversation_id_fkey;
ALTER TABLE public.deals ADD CONSTRAINT deals_conversation_id_fkey
  FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE SET NULL;

-- Match explicit statements and template button payloads. A request for a
-- price is an inquiry, not a price objection. A refusal takes precedence.
CREATE OR REPLACE FUNCTION public.pipeline_message_intent(body text, button text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  words text := trim(regexp_replace(lower(coalesce(body, '')), '[[:punct:]’[:space:]]+', ' ', 'g'));
  action text := trim(regexp_replace(lower(coalesce(button, '')), '[[:punct:][:space:]]+', ' ', 'g'));
BEGIN
  IF action IN ('no', 'no thanks', 'no interest')
    OR action ~ '(^| )(stop|unsubscribe|opt out|not interested|not intrested)( |$)'
    OR words IN ('no', 'stop', 'stop please', 'please stop', 'no thank you', 'no thanks', 'no gracias', '아니요')
    OR words ~ '(^| )(not (at all )?int(e)?rested|no longer interested|no interest|not required|no requirement|no thanks|no thank you|unsubscribe|opt out|stop (messaging|sending|promotion|promotions|messages)|do not (call|contact|message|disturb)|don t (call|contact|message)|no me interesa|não tenho interesse|관심 없어요)( |$)'
  THEN RETURN 'declined'; END IF;

  IF action IN ('too expensive', 'price too high', 'price high', 'over budget', 'too costly')
    OR (words !~ '(^| )not (too |very )?(expensive|costly|high)( |$)'
      AND words ~ '(^| )(too (expensive|costly|pricey)|very (expensive|costly)|(price|prices|rate|rates|cost|pricing) (is |are |seems )?(too |very )?(high|expensive|costly)|high (price|cost)|out of (my |our )?budget|(over|above|beyond) (my |our )?budget|can t afford|cannot afford|too much money|demasiado caro|muito caro|너무 비싸요)( |$)')
  THEN RETURN 'price'; END IF;

  IF action IN ('yes', 'interested', 'yes interested', 'send details', 'get quote')
    OR words ~ '(^| )(interested|need (a )?quote|send (me )?(the )?(details|price|quote|quotation)|want to (buy|order|book)|what is the price|how much|me interesa|tenho interesse|관심 있어요)( |$)'
  THEN RETURN 'lead'; END IF;
  RETURN NULL;
END;
$$;

-- A stray thank-you or attachment must not reverse a refusal or price
-- objection. A later explicit expression of interest can start a new inquiry.
CREATE OR REPLACE FUNCTION public.pipeline_conversation_intent(chat uuid)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT pipeline_message_intent(m.content_text, m.interactive_reply_id)
  FROM messages m
  WHERE m.conversation_id = chat AND m.sender_type = 'customer'
    AND m.whatsapp_source IS DISTINCT FROM 'history'
    AND pipeline_message_intent(m.content_text, m.interactive_reply_id) IS NOT NULL
  ORDER BY m.created_at DESC, m.id DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.pipeline_message_intent(text,text), public.pipeline_conversation_intent(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pipeline_message_intent(text,text), public.pipeline_conversation_intent(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.sync_pipeline_replies(
  p_account_id uuid, p_conversation_id uuid DEFAULT NULL
) RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public
AS $$
DECLARE
  target_pipeline uuid;
  target_stage uuid;
  inserted integer;
BEGIN
  -- Keep the authenticated caller's normal RLS checks. The background
  -- webhook uses service_role, so check the subscription explicitly too.
  IF current_user = 'authenticated' AND NOT is_account_member(p_account_id, 'agent') THEN
    RAISE EXCEPTION 'Agent access required' USING ERRCODE = '42501';
  END IF;
  IF NOT managed_account_allows(p_account_id, 'quotation.manage') THEN
    RETURN 0;
  END IF;

  -- Prefer the seeded sales board and its lead stage even after reordering.
  -- A renamed/custom board falls back to its earliest stage by position.
  SELECT p.id, s.id INTO target_pipeline, target_stage
  FROM pipelines p JOIN pipeline_stages s ON s.pipeline_id = p.id
  WHERE p.account_id = p_account_id
  ORDER BY (lower(trim(p.name)) IN ('sales pipeline', 'pipeline de ventas', 'pipeline de vendas', '영업 파이프라인')) DESC,
    p.created_at, p.id,
    (lower(trim(s.name)) IN ('new lead', 'lead', 'nuevo lead', 'novo lead', '신규 리드')) DESC,
    s.position, s.created_at, s.id
  LIMIT 1;
  IF NOT FOUND THEN RETURN 0; END IF;

  -- UPDATE rechecks the predicate after waiting for a competing writer.
  -- A deleted deal stays deleted until another customer message arrives.
  WITH claimed AS (
    UPDATE conversations c
    SET pipeline_synced_inbound_at = c.last_inbound_at
    FROM contacts ct
    WHERE c.account_id = p_account_id
      AND ct.id = c.contact_id AND ct.account_id = c.account_id
      AND (p_conversation_id IS NULL OR c.id = p_conversation_id)
      AND c.status <> 'closed' AND c.last_inbound_at IS NOT NULL
      AND (c.pipeline_synced_inbound_at IS NULL OR c.pipeline_synced_inbound_at < c.last_inbound_at)
      AND EXISTS (
        SELECT 1 FROM messages m
        WHERE m.conversation_id = c.id AND m.sender_type = 'customer'
          AND m.created_at = c.last_inbound_at AND m.whatsapp_source IS DISTINCT FROM 'history'
      )
    RETURNING c.id, c.contact_id, c.assigned_agent_id, c.last_inbound_at,
      COALESCE(NULLIF(trim(ct.name), ''), NULLIF(ct.phone, ''), ct.wa_username, ct.wa_user_id, 'WhatsApp') AS label
  )
  INSERT INTO deals (account_id, user_id, pipeline_id, stage_id, contact_id,
    conversation_id, assigned_to, title, value, currency, status)
  SELECT a.id, a.owner_user_id, target_pipeline, target_stage, c.contact_id,
    c.id, pr.id, c.label, 0, a.default_currency, 'open'
  FROM claimed c JOIN accounts a ON a.id = p_account_id
  LEFT JOIN profiles pr ON pr.account_id = a.id AND pr.user_id = c.assigned_agent_id
  WHERE pipeline_conversation_intent(c.id) IS DISTINCT FROM 'declined'
  AND NOT EXISTS (
    SELECT 1 FROM deals d
    WHERE d.account_id = a.id AND d.pipeline_id = target_pipeline
      AND d.contact_id = c.contact_id
      AND (d.status = 'open' OR d.closed_at >= c.last_inbound_at)
  );
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_pipeline_replies(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_pipeline_replies(uuid, uuid) TO authenticated, service_role;

-- PostgREST computed field. The unique conversation per account/contact
-- (036) also covers manually created deals with no conversation_id.
-- Missed follow-ups are a team decision, independent of Inbox response times.
CREATE OR REPLACE FUNCTION public.pipeline_reply(d public.deals)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'conversationId', c.id,
    'preview', left(COALESCE(NULLIF(m.content_text, ''), '[' || m.content_type || ']'), 240),
    'receivedAt', c.last_inbound_at,
    'intent', pipeline_conversation_intent(c.id)
  )
  FROM conversations c
  JOIN messages m ON m.conversation_id = c.id AND m.sender_type = 'customer'
    AND m.created_at = c.last_inbound_at AND m.whatsapp_source IS DISTINCT FROM 'history'
  WHERE d.status = 'open' AND c.status <> 'closed'
    AND c.account_id = d.account_id AND c.contact_id = d.contact_id
  ORDER BY m.id DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.pipeline_reply(public.deals) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pipeline_reply(public.deals) TO authenticated, service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
    AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public' AND tablename = 'deals') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.deals;
  END IF;
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
