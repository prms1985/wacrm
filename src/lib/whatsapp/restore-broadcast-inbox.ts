import type { SupabaseClient } from '@supabase/supabase-js';
import { chunk } from '@/lib/supabase/paged-query';
import { recordBroadcastMessage } from './broadcast-inbox';
import { resolveTemplateRow } from './template-body';

// Older dashboard builds stamped recipients with the browser clock. If a
// send predates its campaign, use the provider's timestamp before recording
// the message consumes the parked receipts. Preserve valid send times.
async function recoverSendTimes(
  db: SupabaseClient,
  accountId: string,
  createdAt: string,
  recipients: { sent_at: string; whatsapp_message_id: string }[]
) {
  const start = Date.parse(createdAt);
  const ids = recipients
    .filter((r) => Date.parse(r.sent_at) < start)
    .map((r) => r.whatsapp_message_id);
  const times = new Map<string, string>();
  for (const batch of chunk(ids, 40)) {
    const { data, error } = await db
      .from('pending_message_statuses')
      .select('wamid,status,status_at')
      .eq('account_id', accountId)
      .in('wamid', batch)
      .in('status', ['sent', 'failed'])
      .not('status_at', 'is', null);
    if (error) throw new Error(error.message);
    for (const receipt of data ?? []) {
      if (Date.parse(receipt.status_at) < start) continue;
      if (receipt.status === 'sent' || !times.has(receipt.wamid)) {
        times.set(receipt.wamid, receipt.status_at);
      }
    }
  }
  return times;
}

/** Local operator command. Only read campaigns and write missing chat history. */
export async function restoreBroadcastInbox(
  db: SupabaseClient,
  broadcastId: string,
  apply = false
) {
  const { data: campaign, error } = await db
    .from('broadcasts')
    .select('account_id, user_id, template_name, template_language, created_at')
    .eq('id', broadcastId)
    .single();
  if (error || !campaign) throw new Error('Could not load broadcast');

  const { row } = await resolveTemplateRow(
    db,
    campaign.account_id,
    campaign.template_name,
    campaign.template_language
  );
  const counts = { eligible: 0, inserted: 0, existing: 0, error: 0 };
  let cursor: string | undefined;
  for (;;) {
    let page = db
      .from('broadcast_recipients')
      .select(
        'id, contact_id, template_params, sent_at, status, delivered_at, read_at, whatsapp_message_id, contact:contacts!inner(id)'
      )
      .eq('broadcast_id', broadcastId)
      .eq('contact.account_id', campaign.account_id)
      .in('status', ['sent', 'delivered', 'read', 'replied'])
      .not('sent_at', 'is', null)
      .neq('whatsapp_message_id', '')
      .order('id')
      .limit(200);
    if (cursor) page = page.gt('id', cursor);
    const { data, error: pageError } = await page;
    if (pageError) throw new Error(pageError.message);
    if (!data?.length) break;
    cursor = data[data.length - 1].id;
    counts.eligible += data.length;
    if (!apply) continue;

    const times = await recoverSendTimes(
      db,
      campaign.account_id,
      campaign.created_at,
      data
    );
    for (const batch of chunk(data, 10)) {
      await Promise.all(
        batch.map(async (recipient) => {
          // A reply can be attributed by time window alone. Only use
          // actual receipts to reconstruct the message's delivery status.
          const status =
            recipient.status === 'read' || recipient.read_at
              ? 'read'
              : recipient.status === 'delivered' || recipient.delivered_at
                ? 'delivered'
                : 'sent';
          const result = await recordBroadcastMessage(db, {
            accountId: campaign.account_id,
            auditUserId: campaign.user_id,
            recipient: { contactId: recipient.contact_id },
            templateName: campaign.template_name,
            templateRow: row,
            params: Array.isArray(recipient.template_params)
              ? recipient.template_params
              : [],
            whatsappMessageId: recipient.whatsapp_message_id,
            sentAt:
              times.get(recipient.whatsapp_message_id) ?? recipient.sent_at,
            status,
          });
          counts[result]++;
        })
      );
    }
  }
  return counts;
}
