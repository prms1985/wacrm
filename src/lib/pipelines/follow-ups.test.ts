import { describe, expect, it } from 'vitest';
import type { Deal, FollowUpReason, PipelineReply } from '@/types';
import { groupFollowUps } from './follow-ups';

function deal(intent: PipelineReply['intent'], reason?: FollowUpReason): Deal {
  return {
    id: 'deal',
    user_id: 'owner',
    contact_id: 'contact',
    pipeline_id: 'sales',
    stage_id: 'qualified',
    value: 300,
    title: 'Quotation',
    status: 'open',
    created_at: '2025-01-01',
    follow_up_reason: reason,
    pipeline_reply: {
      conversationId: 'chat',
      preview: 'Hello',
      receivedAt: '2025-01-01',
      intent,
    },
  };
}

describe('pipeline follow-up lists', () => {
  it('keeps even an old reply in leads unless a team member marks it missed', () => {
    const lead = deal(null);
    expect(groupFollowUps([lead]).leads).toMatchObject([{ followUp: 'lead' }]);
    const marked = deal('lead', 'follow_up');
    expect(groupFollowUps([marked]).missed).toMatchObject([
      { followUp: 'follow_up', stage_id: 'qualified', value: 300 },
    ]);
    expect(groupFollowUps([marked]).leads).toHaveLength(0);
  });

  it('separates price objections and allows a sales agent to correct them', () => {
    expect(groupFollowUps([deal('price')]).missed).toMatchObject([
      { followUp: 'price' },
    ]);
    expect(groupFollowUps([deal('price', 'lead')]).leads).toHaveLength(1);
    expect(groupFollowUps([deal('lead', 'no_response')]).missed).toHaveLength(
      1
    );
  });

  it('never queues a refusal, a closed deal, or a duplicate chat', () => {
    for (const row of [
      deal('declined', 'price'),
      deal('lead', 'declined'),
      { ...deal('price'), status: 'won' as const },
    ]) {
      const groups = groupFollowUps([row]);
      expect(groups.all).toHaveLength(1);
      expect(groups.leads).toHaveLength(0);
      expect(groups.missed).toHaveLength(0);
    }
    const groups = groupFollowUps([
      deal('price'),
      { ...deal('price'), id: 'old' },
    ]);
    expect(groups.all).toHaveLength(2);
    expect(groups.missed).toHaveLength(1);
  });
});
