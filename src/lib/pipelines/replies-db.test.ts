import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { managedSchemaFixture } from '@/lib/managed/schema.test-helper';

const account = crypto.randomUUID();
const other = crypto.randomUUID();
const owner = crypto.randomUUID();
const profile = crypto.randomUUID();
const contact = crypto.randomUUID();
const conversation = crypto.randomUUID();
const sales = crypto.randomUUID();
const lead = crypto.randomUUID();
const qualified = crypto.randomUUID();
let db: PGlite;

function migration(file: string) {
  return readFileSync(join(process.cwd(), 'supabase/migrations', file), 'utf8');
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(managedSchemaFixture);
  await db.exec(`
    ALTER TABLE accounts ADD default_currency text DEFAULT 'INR';
    ALTER TABLE contacts ADD phone text, ADD wa_username text, ADD wa_user_id text;
    ALTER TABLE conversations ADD assigned_agent_id uuid, ADD status text DEFAULT 'open',
      ADD created_at timestamptz DEFAULT now(), ADD updated_at timestamptz DEFAULT now(),
      ADD UNIQUE(account_id, contact_id);
    ALTER TABLE messages ADD created_at timestamptz, ADD sender_type text, ADD content_text text,
      ADD content_type text DEFAULT 'text', ADD whatsapp_source text, ADD ai_generated boolean DEFAULT false,
      ADD status text DEFAULT 'delivered', ADD interactive_reply_id text;
    CREATE TABLE pipelines(id uuid PRIMARY KEY, account_id uuid REFERENCES accounts(id), name text, created_at timestamptz DEFAULT now());
    CREATE TABLE pipeline_stages(id uuid PRIMARY KEY, pipeline_id uuid REFERENCES pipelines(id), name text, position int, created_at timestamptz DEFAULT now());
    CREATE TABLE deals(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid REFERENCES accounts(id), user_id uuid,
      pipeline_id uuid REFERENCES pipelines(id), stage_id uuid REFERENCES pipeline_stages(id), contact_id uuid REFERENCES contacts(id),
      conversation_id uuid REFERENCES conversations(id), assigned_to uuid, title text, value numeric, currency text,
      status text DEFAULT 'open', updated_at timestamptz DEFAULT now());
    CREATE FUNCTION touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at = now(); RETURN NEW; END $$;
    CREATE TRIGGER set_updated_at BEFORE UPDATE ON conversations FOR EACH ROW EXECUTE FUNCTION touch();
    CREATE TRIGGER set_updated_at BEFORE UPDATE ON deals FOR EACH ROW EXECUTE FUNCTION touch();
    GRANT ALL ON pipelines,pipeline_stages,deals TO authenticated,service_role;
  `);
  // Exercise actual message/close-time triggers and subscription policies.
  await db.exec(migration('059_dashboard_overview.sql'));
  await db.exec(migration('067_managed_automation.sql'));
  await db.exec(migration('069_pipeline_replies.sql'));
  await db.exec(migration('069_pipeline_replies.sql'));
}, 30000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.exec('RESET ROLE; TRUNCATE accounts,auth.users CASCADE');
  await db.query('INSERT INTO auth.users VALUES ($1)', [owner]);
  await db.query(
    "INSERT INTO accounts(id,name,owner_user_id) VALUES ($1,'A',$2), ($3,'B',NULL)",
    [account, owner, other]
  );
  await db.query("INSERT INTO profiles VALUES ($1,$2,$3,'agent')", [
    profile,
    owner,
    account,
  ]);
  await db.query(
    "INSERT INTO contacts(id,account_id,name) VALUES ($1,$2,'Maya')",
    [contact, account]
  );
  await db.query(
    'INSERT INTO conversations(id,account_id,contact_id,assigned_agent_id) VALUES ($1,$2,$3,$4)',
    [conversation, account, contact, owner]
  );
  await db.query(
    "INSERT INTO pipelines VALUES ($1,$2,'Sales Pipeline',now()), (gen_random_uuid(),$2,'Support',now()-interval '1 day')",
    [sales, account]
  );
  await db.query(
    "INSERT INTO pipeline_stages VALUES ($1,$2,'New Lead',1), ($3,$2,'Qualified',0)",
    [lead, sales, qualified]
  );
  await db.exec(
    "INSERT INTO pipeline_stages SELECT gen_random_uuid(),id,'Start',0,now() FROM pipelines WHERE name='Support'"
  );
});

async function message(
  time: string,
  sender = 'customer',
  text = 'Interested',
  source: string | null = null
) {
  await db.query(
    'INSERT INTO messages(conversation_id,created_at,sender_type,content_text,whatsapp_source) VALUES ($1,$2,$3,$4,$5)',
    [conversation, time, sender, text, source]
  );
}

async function sync(id: string | null = null, tenant = account) {
  const result = await db.query<{ count: number }>(
    'SELECT sync_pipeline_replies($1,$2) AS count',
    [tenant, id]
  );
  return result.rows[0].count;
}

async function deals() {
  return (await db.query('SELECT d.*, pipeline_reply(d) AS reply FROM deals d'))
    .rows;
}

describe('sales pipeline reply synchronization', () => {
  it('imports previous replies once and keeps the latest customer preview after outbound sends', async () => {
    await message('2026-08-01T10:00Z');
    await message('2026-08-01T10:04Z', 'customer', 'How much?');
    await db.query("SELECT set_config('app.uid',$1,false)", [owner]);
    await db.exec('SET ROLE authenticated');
    expect(await sync()).toBe(1);
    expect(await sync(conversation)).toBe(0);
    expect(await deals()).toMatchObject([
      {
        account_id: account,
        pipeline_id: sales,
        stage_id: lead,
        assigned_to: profile,
        contact_id: contact,
        conversation_id: conversation,
        title: 'Maya',
        currency: 'INR',
        reply: {
          conversationId: conversation,
          preview: 'How much?',
          intent: 'lead',
          receivedAt: '2026-08-01T10:04:00+00:00',
        },
      },
    ]);
    await message('2026-08-01T10:06Z', 'bot', 'Campaign');
    await message('2026-08-01T10:07Z', 'agent', 'Our price is ₹150');
    expect(await deals()).toMatchObject([
      { reply: { preview: 'How much?', intent: 'lead' } },
    ]);
  });

  it.each([
    ['Not interested, price too high', null, 'declined'],
    ['Not Interested 👋', 'YES_INTERESTED', 'declined'],
    ['No thanks!', null, 'declined'],
    ['Please don’t contact me', null, 'declined'],
    ['No', 'NOT_INTERESTED', 'declined'],
    ['No', 'action_not_interested', 'declined'],
    ['Stop promotions', null, 'declined'],
    ['Not intrested', null, 'declined'],
    ['STOP', null, 'declined'],
    ['Can you share the price?', null, null],
    ['This is not too expensive.', null, null],
    ['The price is too high.', null, 'price'],
    ['I cannot afford it', null, 'price'],
    ['Over my budget', null, 'price'],
    ['A', 'PRICE_TOO_HIGH', 'price'],
    ['Yes', 'YES_INTERESTED', 'lead'],
  ])('recognizes %s with payload %s', async (text, button, expected) => {
    const { rows } = await db.query<{ intent: string | null }>(
      'SELECT pipeline_message_intent($1,$2) AS intent',
      [text, button]
    );
    expect(rows[0].intent).toBe(expected);
  });

  it('does not enroll a refusal, even after a neutral message, until clear renewed interest', async () => {
    await message('2026-08-01T10:00Z', 'customer', 'No thanks');
    expect(await sync()).toBe(0);
    await message('2026-08-01T10:04Z', 'customer', 'OK');
    expect(await sync()).toBe(0);
    await message('2026-08-02T09:00Z', 'customer', 'I am interested');
    expect(await sync()).toBe(1);
    await message('2026-08-02T10:00Z', 'customer', 'Too costly');
    expect(await sync()).toBe(0);
    expect(await deals()).toMatchObject([{ reply: { intent: 'price' } }]);
    await db.exec("UPDATE deals SET follow_up_reason='follow_up'");
    await message('2026-08-03T10:00Z', 'customer', 'Not interested');
    expect(await sync()).toBe(0);
    expect(await deals()).toMatchObject([
      { follow_up_reason: 'follow_up', reply: { intent: 'declined' } },
    ]);
  });

  it('leaves an existing manual or automated deal in its chosen stage', async () => {
    await db.query(
      "INSERT INTO deals(account_id,pipeline_id,stage_id,contact_id,title,value) VALUES ($1,$2,$3,$4,'Quotation',135)",
      [account, sales, qualified, contact]
    );
    await message('2026-08-01T10:00Z');
    expect(await sync(conversation)).toBe(0);
    await message('2026-08-01T10:10Z');
    expect(await sync(conversation)).toBe(0);
    expect(await deals()).toMatchObject([
      {
        stage_id: qualified,
        title: 'Quotation',
        value: '135',
        reply: { conversationId: conversation },
      },
    ]);
  });

  it('skips outbound sends, history imports and closed chats, and waits until the board exists', async () => {
    await message('2026-08-01T09:00Z', 'bot');
    expect(await sync()).toBe(0);
    await message('2026-08-01T10:00Z', 'customer', 'Old chat', 'history');
    expect(await sync()).toBe(0);
    await message('2026-08-01T10:04Z');
    await db.exec("UPDATE conversations SET status='closed'");
    expect(await sync()).toBe(0);
    await db.exec(
      "UPDATE conversations SET status='open'; DELETE FROM pipeline_stages"
    );
    expect(await sync()).toBe(0);
    await db.query("INSERT INTO pipeline_stages VALUES ($1,$2,'Start',0)", [
      lead,
      sales,
    ]);
    expect(await sync()).toBe(1);
  });

  it('keeps won and lost deals closed and only creates another deal for a later inquiry', async () => {
    await message('2026-08-01T10:00Z');
    await db.query(
      "INSERT INTO deals(account_id,pipeline_id,stage_id,contact_id,status,closed_at) VALUES ($1,$2,$3,$4,'won','2026-08-02')",
      [account, sales, qualified, contact]
    );
    expect(await sync()).toBe(0);
    await message('2026-08-03T10:00Z');
    expect(await sync(conversation)).toBe(1);
    await db.exec("UPDATE deals SET status='lost' WHERE status='open'");
    expect(await sync()).toBe(0);
    expect(await deals()).toHaveLength(2);
  });

  it('respects deletion and preserves the deal if the chat is removed', async () => {
    await message('2026-08-01T10:00Z');
    expect(await sync()).toBe(1);
    await db.exec('DELETE FROM deals');
    expect(await sync()).toBe(0);
    await message('2026-08-01T10:01Z');
    expect(await sync()).toBe(1);
    await db.exec('DELETE FROM messages; DELETE FROM conversations');
    expect(await deals()).toMatchObject([
      { conversation_id: null, reply: null },
    ]);
  });

  it('rejects nonmembers and keeps webhook writes in the enabled account', async () => {
    await message('2026-08-01T10:00Z');
    await db.query("SELECT set_config('app.uid',$1,false)", [owner]);
    await db.exec('SET ROLE authenticated');
    await expect(sync(conversation, other)).rejects.toThrow(
      'Agent access required'
    );
    await db.exec('RESET ROLE');
    await db.query(
      "INSERT INTO managed_subscriptions(account_id,plan_id,industry_id,status) VALUES ($1,'launch','distributor-sales','suspended')",
      [account]
    );
    await db.exec('SET ROLE service_role');
    expect(await sync(conversation)).toBe(0);
    await db.exec('DELETE FROM managed_subscriptions');
    expect(await sync(crypto.randomUUID())).toBe(0);
    expect(await sync(conversation)).toBe(1);
  });
});
