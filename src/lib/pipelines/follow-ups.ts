import type { Deal, FollowUpReason } from '@/types';

export type FollowUpFilter = 'all' | 'leads' | 'missed';
export type BoardDeal = Deal & {
  followUp?: FollowUpReason;
};

// Keep the sales stage intact, even when a qualified customer drops off.
// If a contact has several open deals, queue their chat only once. The
// board loads newest first, so the newest open deal represents that chat.
export function groupFollowUps(deals: Deal[]) {
  const groups: Record<FollowUpFilter, BoardDeal[]> = {
    all: [],
    leads: [],
    missed: [],
  };
  const seen = new Set<string>();
  for (const deal of deals) {
    const reply = deal.pipeline_reply;
    if (!reply || deal.status !== 'open' || seen.has(reply.conversationId)) {
      groups.all.push(deal);
      continue;
    }
    seen.add(reply.conversationId);
    // Only the team can mark a missed follow-up. Silence alone says
    // nothing about the prospect. A customer refusal always takes priority.
    const followUp =
      reply.intent === 'declined'
        ? 'declined'
        : (deal.follow_up_reason ?? reply.intent ?? 'lead');
    const card = { ...deal, followUp };
    if (followUp === 'lead') groups.leads.push(card);
    else if (followUp !== 'declined') groups.missed.push(card);
    groups.all.push(card);
  }
  const byLastReply = (a: BoardDeal, b: BoardDeal) =>
    Date.parse(a.pipeline_reply!.receivedAt) -
    Date.parse(b.pipeline_reply!.receivedAt);
  groups.missed.sort(byLastReply);
  groups.leads.sort((a, b) => byLastReply(b, a));
  return groups;
}
