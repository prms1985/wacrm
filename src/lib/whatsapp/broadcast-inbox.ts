import type { SupabaseClient } from '@supabase/supabase-js';
import type { MessageStatus, MessageTemplate } from '@/types';
import { findOrCreateContact } from '@/lib/api/v1/contacts';
import { findOrCreateConversationRow } from './resolve-conversation';
import { applyPendingMessageStatuses } from './message-status-sync';
import {
  templateBodyParams,
  templateContentText,
  templateHeaderMediaUrl,
} from './template-body';
import type { SendTimeParams } from './template-send-builder';

interface BroadcastMessage {
  accountId: string;
  auditUserId: string;
  // IDs must come from an account-scoped query. The dashboard only sends
  // a phone, so resolve it server-side in the authenticated account.
  recipient: { contactId: string } | { phone: string };
  templateName: string;
  templateRow: MessageTemplate | null;
  params: string[];
  messageParams?: SendTimeParams;
  whatsappMessageId: string;
  sentAt: string;
  status?: Exclude<MessageStatus, 'sending'>;
}

/**
 * Record a send already accepted by Meta. Keep storage errors outside the
 * delivery retry path so they can never cause a second WhatsApp send.
 */
export async function recordBroadcastMessage(
  db: SupabaseClient,
  message: BroadcastMessage
): Promise<'inserted' | 'existing' | 'error'> {
  const { accountId, auditUserId, recipient, templateRow, whatsappMessageId } =
    message;
  try {
    const contact =
      'contactId' in recipient
        ? { id: recipient.contactId }
        : await findOrCreateContact(db, accountId, auditUserId, recipient);
    const conversation = await findOrCreateConversationRow(
      db,
      accountId,
      contact.id,
      auditUserId
    );
    const text = templateContentText(
      templateRow,
      templateBodyParams(message.params, message.messageParams)
    );
    const { data, error } = await db
      .from('messages')
      .upsert(
        {
          conversation_id: conversation.id,
          // Campaigns are automated outbound messages. Counting them as
          // agent replies would clear the inbox's waiting-for-reply flag.
          sender_type: 'bot',
          content_type: 'template',
          content_text: text,
          media_url: templateHeaderMediaUrl(templateRow, message.messageParams),
          template_name: message.templateName,
          message_id: whatsappMessageId,
          status: message.status ?? 'sent',
          created_at: message.sentAt,
        },
        { onConflict: 'conversation_id,message_id', ignoreDuplicates: true }
      )
      .select('id');
    if (error) throw error;
    if (!data?.length) return 'existing';

    // Delivery/read callbacks can arrive before the insert. An inbound
    // reply may also have already replaced this message in the preview.
    const [preview] = await Promise.all([
      db
        .from('conversations')
        .update({
          last_message_text: text || `[template:${message.templateName}]`,
          last_message_at: message.sentAt,
        })
        .eq('account_id', accountId)
        .eq('id', conversation.id)
        .or(`last_message_at.is.null,last_message_at.lt.${message.sentAt}`),
      applyPendingMessageStatuses(db, accountId, whatsappMessageId),
    ]);
    if (preview.error) throw preview.error;
    return 'inserted';
  } catch (error) {
    console.error(
      '[broadcast] Failed to save inbox history',
      whatsappMessageId,
      error
    );
    return 'error';
  }
}
