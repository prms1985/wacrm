import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { expect, it } from 'vitest';
import messages from '../../../messages/en.json';
import type { BoardDeal } from '@/lib/pipelines/follow-ups';
import { DealCard } from './deal-card';

function card(followUp: BoardDeal['followUp']) {
  const deal: BoardDeal = {
    id: 'deal',
    user_id: 'user',
    pipeline_id: 'sales',
    stage_id: 'qualified',
    contact_id: 'contact',
    title: 'Example',
    value: 0,
    status: 'open',
    created_at: '2026-10-01',
    followUp,
    pipeline_reply: {
      conversationId: 'chat-42',
      preview: 'Is delivery included?',
      receivedAt: '2026-10-01T12:00:00Z',
      intent: null,
    },
  };
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <DealCard deal={deal} stage={null} onEdit={() => {}} />
    </NextIntlClientProvider>
  );
}

it('shows the customer reply and links a missed follow-up to the exact chat', () => {
  const html = card('follow_up');
  expect(html).toContain('Missed · Follow-up gap');
  expect(html).toContain('Is delivery included?');
  expect(html).toContain('href="/inbox?c=chat-42"');
});

it('shows an existing deal without prompting outreach after a refusal', () => {
  const html = card('declined');
  expect(html).toContain('Not interested · No follow-up');
  expect(html).not.toContain('Open chat');
});
