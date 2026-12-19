import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';
import { createClient } from '@supabase/supabase-js';

const jiti = createJiti(import.meta.url, {
  alias: {
    '@app-messages': fileURLToPath(
      new URL('../messages/en.json', import.meta.url)
    ),
    '@': fileURLToPath(new URL('../src', import.meta.url)),
  },
});
const { restoreBroadcastInbox } = await jiti.import(
  '../src/lib/whatsapp/restore-broadcast-inbox.ts'
);

const [broadcastId, mode, ...extra] = process.argv.slice(2);
if (
  !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(broadcastId) ||
  (mode && mode !== '--apply') ||
  extra.length
) {
  console.error(
    'Usage: npm run broadcast:restore-inbox -- <broadcast-id> [--apply]'
  );
  process.exitCode = 1;
} else {
  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } }
  );
  const apply = mode === '--apply';
  const result = await restoreBroadcastInbox(db, broadcastId, apply);
  console.log(
    apply ? 'Inbox restoration complete' : 'Preview only. No changes made.',
    result
  );
  if (result.error) process.exitCode = 1;
}
