import { q } from '@/lib/db'
import { purgeExpiredAccounts } from './identity'
import { runBillingCycle } from './billing'
import { reconcilePreviews } from '@/core/preview'

/** Periodic housekeeping run by the orchestrator process: tokens and sessions, billing periods, account purges, previews, exports. */
export async function runMaintenance() {
  await q.exec(`DELETE FROM sessions WHERE expires_at < now() - interval '1 day' OR revoked_at < now() - interval '7 days'`)
  await q.exec(`DELETE FROM tokens WHERE expires_at < now() - interval '1 day'`)
  await q.exec(`DELETE FROM invitations WHERE expires_at < now() - interval '30 days'`)
  await q.exec(`UPDATE exports SET status='expired', archive=NULL WHERE status='ready' AND expires_at < now()`)
  await reconcilePreviews()
  await runBillingCycle()
  await purgeExpiredAccounts()
}
