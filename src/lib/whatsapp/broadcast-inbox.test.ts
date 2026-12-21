import { createClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/whatsapp/broadcast/route';
import { deliverBroadcast } from './broadcast-core';
import { restoreBroadcastInbox } from './restore-broadcast-inbox';

const send = vi.hoisted(() => vi.fn());
vi.mock('@/lib/whatsapp/meta-api', () => ({ sendTemplateMessage: send }));
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: () => 'test-token' }));
vi.mock('@/lib/managed/credentials', () => ({ credentialStore: () => db }));
vi.mock('@/lib/managed/access', () => ({
  requireManagedPermission: async () => ({
    accountId: 'account',
    userId: 'user',
    supabase: db,
  }),
}));

const campaign = {
  user_id: 'user',
  account_id: 'account',
  template_name: 'promo',
  template_language: 'en',
  created_at: '2026-10-15T08:59:00Z',
};
const historical = {
  id: 'r1',
  contact_id: 'contact',
  sent_at: '2026-10-15T09:00:00Z',
  delivered_at: '2026-10-15T09:00:01Z',
  whatsapp_message_id: 'wamid.old',
  template_params: ['Lee'],
  status: 'replied',
};
type Call = {
  table: string;
  method: string;
  query: Record<string, string>;
  body: Record<string, unknown>;
  prefer: string | null;
};
const calls: Call[] = [];
let existingChat = false;
let insertResult = () => Response.json([{ id: 'saved' }]);
let recipient = historical;
let receipts: { wamid: string; status: string; status_at: string }[] = [];

// Run the real PostgREST query builder, including its conflict and account
// filters, against local responses. No network requests or actual sends.
const db = createClient('https://example.invalid', 'test', {
  global: {
    fetch: async (input, options) => {
      const url = new URL(String(input));
      const table = url.pathname.split('/').pop()!;
      const method = options?.method ?? 'GET';
      const query = Object.fromEntries(url.searchParams);
      calls.push({
        table,
        method,
        query,
        body: JSON.parse(String(options?.body ?? '{}')),
        prefer: new Headers(options?.headers).get('prefer'),
      });
      if (method === 'HEAD')
        return new Response(null, { headers: { 'content-range': '*/0' } });
      if (method === 'PATCH') return new Response(null, { status: 204 });
      if (table === 'whatsapp_config')
        return Response.json({ phone_number_id: 'pn', access_token: 'test' });
      if (table === 'message_templates')
        return Response.json([
          {
            id: 't1',
            user_id: 'user',
            name: 'promo',
            language: 'en',
            body_text: 'Hello {{1}}',
            header_type: 'image',
            header_media_url: 'https://example.test/default.jpg',
          },
        ]);
      if (table === 'contacts')
        return Response.json([{ id: 'contact', phone: '15551234567' }]);
      if (table === 'conversations') {
        if (method === 'POST') return Response.json({ id: 'chat' });
        return Response.json(existingChat ? [{ id: 'chat' }] : []);
      }
      if (table === 'messages' && method === 'POST') return insertResult();
      if (table === 'pending_message_statuses')
        return Response.json(query.wamid?.startsWith('in.') ? receipts : []);
      if (table === 'broadcasts') return Response.json(campaign);
      if (table === 'broadcast_recipients')
        return Response.json(query.id ? [] : [recipient]);
      return Response.json({ message: 'Unexpected query' }, { status: 400 });
    },
  },
});

function requests(table: string, method = 'GET') {
  return calls.filter((call) => call.table === table && call.method === method);
}

afterEach(() => {
  calls.length = 0;
  existingChat = false;
  recipient = historical;
  receipts = [];
  insertResult = () => Response.json([{ id: 'saved' }]);
  vi.restoreAllMocks();
});

async function dashboard(body: object) {
  const response = await POST(
    new Request('http://localhost/api/whatsapp/broadcast', {
      method: 'POST',
      body: JSON.stringify({ template_name: 'promo', ...body }),
    })
  );
  expect(response.status).toBe(200);
  return response.json();
}

describe('broadcast inbox history', () => {
  it('saves only accepted dashboard sends with the actual body, media and recipient', async () => {
    send
      .mockResolvedValueOnce({ messageId: 'wamid.1' })
      .mockRejectedValueOnce(new Error('rejected'));
    const result = await dashboard({
      recipients: [
        {
          phone: '+1 555 123 4567',
          params: ['legacy'],
          messageParams: {
            body: ['Ann'],
            headerMediaUrl: 'https://example.test/offer.jpg',
          },
        },
        { phone: '+15551234568', params: ['Ben'] },
        { phone: 'invalid' },
      ],
    });
    expect(result).toMatchObject({ sent: 1, failed: 2 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(requests('contacts')).toHaveLength(1);
    expect(requests('contacts')[0].query.account_id).toBe('eq.account');
    expect(requests('conversations', 'POST')[0].body).toEqual({
      account_id: 'account',
      user_id: 'user',
      contact_id: 'contact',
    });
    const inserted = requests('messages', 'POST');
    expect(inserted).toHaveLength(1);
    expect(inserted[0].query.on_conflict).toBe('conversation_id,message_id');
    expect(inserted[0].prefer).toContain('resolution=ignore-duplicates');
    const sentAt = result.results[0].sent_at;
    expect(inserted[0].body).toEqual({
      conversation_id: 'chat',
      message_id: 'wamid.1',
      status: 'sent',
      sender_type: 'bot',
      content_type: 'template',
      template_name: 'promo',
      content_text: 'Hello Ann',
      media_url: 'https://example.test/offer.jpg',
      created_at: sentAt,
    });
    const preview = requests('conversations', 'PATCH')[0];
    expect(preview.body).toEqual({
      last_message_text: 'Hello Ann',
      last_message_at: sentAt,
    });
    expect(preview.query).toMatchObject({
      id: 'eq.chat',
      account_id: 'eq.account',
      or: `(last_message_at.is.null,last_message_at.lt.${sentAt})`,
    });
    expect(requests('pending_message_statuses')[0].query).toMatchObject({
      account_id: 'eq.account',
      wamid: 'eq.wamid.1',
    });
  });

  it('does not retry a successful send if inbox storage fails', async () => {
    existingChat = true;
    send.mockResolvedValueOnce({ messageId: 'wamid.2' });
    insertResult = () =>
      Response.json({ message: 'write failed' }, { status: 400 });
    const result = await dashboard({
      phone_numbers: ['15551234567'],
      template_params: ['Sam'],
    });
    expect(result).toMatchObject({ sent: 1, failed: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(requests('messages', 'POST')[0].body.content_text).toBe('Hello Sam');
    expect(requests('conversations', 'PATCH')).toHaveLength(0);
  });

  it('uses the planned contact and WhatsApp ID for API and resumed campaigns', async () => {
    existingChat = true;
    send
      .mockResolvedValueOnce({ messageId: 'wamid.api' })
      .mockRejectedValueOnce(new Error('rejected'));
    await deliverBroadcast(db, {
      accountId: 'account',
      auditUserId: 'user',
      broadcastId: 'campaign',
      templateName: 'promo',
      templateRow: null,
      templateLanguage: 'en',
      phoneNumberId: 'pn',
      accessToken: 'test',
      rejected: 0,
      planned: [
        {
          recipientRowId: 'r1',
          contactId: 'contact1',
          phone: '15551234567',
          params: [],
        },
        {
          recipientRowId: 'r2',
          contactId: 'contact2',
          phone: '15551234568',
          params: [],
        },
      ],
    });
    expect(requests('conversations')).toHaveLength(1);
    expect(requests('conversations')[0].query).toMatchObject({
      account_id: 'eq.account',
      contact_id: 'eq.contact1',
    });
    expect(requests('conversations', 'POST')).toHaveLength(0);
    expect(requests('messages', 'POST')).toHaveLength(1);
    expect(requests('messages', 'POST')[0].body.message_id).toBe('wamid.api');
    expect(requests('conversations', 'PATCH')[0].body.last_message_text).toBe(
      '[template:promo]'
    );
    expect(
      requests('broadcast_recipients', 'PATCH').map((r) => r.body.status)
    ).toEqual(['sent', 'failed']);
  });

  it('uses the account’s WhatsApp receipt when a browser timestamp predates the campaign', async () => {
    recipient = { ...historical, sent_at: '2026-10-14T22:30:00Z' };
    receipts = [
      { wamid: 'wamid.old', status: 'sent', status_at: historical.sent_at },
      {
        wamid: 'wamid.old',
        status: 'failed',
        status_at: '2026-10-15T09:02:00Z',
      },
    ];
    await restoreBroadcastInbox(db, 'campaign', true);
    expect(requests('pending_message_statuses')[0].query).toMatchObject({
      account_id: 'eq.account',
      wamid: 'in.(wamid.old)',
    });
    expect(requests('messages', 'POST')[0].body.created_at).toBe(
      historical.sent_at
    );
    expect(requests('conversations', 'PATCH')[0].body.last_message_at).toBe(
      historical.sent_at
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('previews, restores and deduplicates a historical send without sending anything', async () => {
    existingChat = true;
    expect(await restoreBroadcastInbox(db, 'campaign')).toMatchObject({
      eligible: 1,
      inserted: 0,
    });
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    expect(requests('broadcast_recipients')[0].query).toMatchObject({
      broadcast_id: 'eq.campaign',
      'contact.account_id': 'eq.account',
      status: 'in.(sent,delivered,read,replied)',
      sent_at: 'not.is.null',
    });
    expect(await restoreBroadcastInbox(db, 'campaign', true)).toMatchObject({
      inserted: 1,
    });
    expect(requests('messages', 'POST')[0].body).toMatchObject({
      message_id: 'wamid.old',
      created_at: historical.sent_at,
      content_text: 'Hello Lee',
      status: 'delivered',
    });
    insertResult = () => Response.json([]);
    expect(await restoreBroadcastInbox(db, 'campaign', true)).toMatchObject({
      existing: 1,
      inserted: 0,
    });
    expect(requests('conversations', 'PATCH')).toHaveLength(1);
    expect(send).not.toHaveBeenCalled();
  });
});
