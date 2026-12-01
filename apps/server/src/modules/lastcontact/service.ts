/**
 * «Letzter Kontakt» sync (INTENT V2.5): writes `kls_letzter_kontakt` for contacts made outside a portal push (Outlook
 * mails, appointments of Manuel/Lukas, notes in the CRM, replies of customers).
 *
 * - No backfill (decision Lukas 01.12.2026): the field fills up from the introduction on. The first job tick only sets
 *   the start point; every night from 02:00 the delta since the last run is read (activities modified after it) →
 *   newest real contact per lead → written when later than the stored value (open leads only).
 * - Exception to «Keine Änderung ohne Freigabe»: only this field, no preview; every write is logged in
 *   `last_contact_log` (lead, old, new, source activity, time).
 */
import {
  newestContactPerLead,
  normalizeEmail,
  planLastContactUpdates,
  startOfZurichDay,
  type Actor,
  type LastContactLogEntry,
  type LastContactRun,
  type LastContactRunStats,
  type LastContactStatus,
} from '@sales-portal/shared';
import { and, asc, desc, eq, type InferSelectModel } from 'drizzle-orm';
import type { AppConfig } from '../../config';
import type { Db } from '../../db/client';
import { lastContactLog, lastContactRuns } from '../../db/schema';
import type { CrmAdapter } from '../../integrations/crm';
import { audit } from '../../lib/audit';
import { conflict } from '../../lib/errors';

type RunRow = InferSelectModel<typeof lastContactRuns>;

export const LAST_CONTACT_ACTOR: Actor = { kind: 'system', userId: null, displayName: 'Sales-Portal (Letzter Kontakt)', crmUserId: null, email: null };
/** Nightly sync from 02:00 Zurich. */
export const NIGHTLY_HOUR = 2;
/** Overlap of the delta window (forward-only makes it harmless, it protects against clock skew). */
const DELTA_OVERLAP_MS = 10 * 60_000;
/** A run still «running» after this long is treated as crashed. */
const STALE_RUN_MS = 3 * 60 * 60_000;

export interface SyncDeps {
  db: Db;
  crm: CrmAdapter;
  config: Pick<AppConfig, 'environmentLabel'>;
  now(): Date;
  log?: { info(obj: unknown, msg?: string): void; warn(obj: unknown, msg?: string): void };
}

function toRun(r: RunRow): LastContactRun {
  return {
    id: r.id,
    mode: r.mode,
    status: r.status,
    since: r.since?.toISOString() ?? null,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    stats: (r.stats as Partial<LastContactRunStats> | null) ?? null,
    error: r.error,
  };
}

/** Last successful run (start point or nightly) – the next delta starts there. */
export async function lastDoneRun(db: Db): Promise<RunRow | null> {
  const [row] = await db.select().from(lastContactRuns).where(eq(lastContactRuns.status, 'done')).orderBy(desc(lastContactRuns.startedAt)).limit(1);
  return row ?? null;
}

async function startPoint(db: Db): Promise<RunRow | null> {
  const [row] = await db
    .select()
    .from(lastContactRuns)
    .where(and(eq(lastContactRuns.mode, 'start'), eq(lastContactRuns.status, 'done')))
    .orderBy(asc(lastContactRuns.startedAt))
    .limit(1);
  return row ?? null;
}

/** Nightly sync due: after 02:00 Zurich and no run since then. */
export function isNightlyDue(now: Date, lastRunStartedAt: Date | null): boolean {
  const slot = new Date(startOfZurichDay(now).getTime() + NIGHTLY_HOUR * 60 * 60_000);
  if (now.getTime() < slot.getTime()) return false;
  return !lastRunStartedAt || lastRunStartedAt.getTime() < slot.getTime();
}

async function assertNoRunning(db: Db, now: Date): Promise<void> {
  const running = await db
    .select({ id: lastContactRuns.id, startedAt: lastContactRuns.startedAt })
    .from(lastContactRuns)
    .where(eq(lastContactRuns.status, 'running'));
  for (const r of running) {
    if (now.getTime() - r.startedAt.getTime() < STALE_RUN_MS) throw conflict('Ein Abgleich läuft bereits', 'last_contact_running');
    await db.update(lastContactRuns).set({ status: 'failed', error: 'abgebrochen (Zeitüberschreitung)', finishedAt: now }).where(eq(lastContactRuns.id, r.id));
  }
}

/**
 * Start point of the sync (no backfill): recorded once, nothing is read. Contacts from then on come with the push and
 * with the nightly delta. Returns the existing start point when there is one.
 */
export async function ensureStartPoint(deps: SyncDeps, startedBy: string | null = null): Promise<LastContactRun> {
  const existing = await startPoint(deps.db);
  if (existing) return toRun(existing);
  const now = deps.now();
  const [row] = await deps.db
    .insert(lastContactRuns)
    .values({ mode: 'start', status: 'done', since: now, startedAt: now, finishedAt: now, startedBy, stats: {} })
    .returning();
  deps.log?.info({ at: now.toISOString() }, 'last contact sync: start point set (no backfill)');
  return toRun(row);
}

/** Create a nightly run row (status running). Throws when another run is still running. */
export async function startRun(deps: SyncDeps, startedBy: string | null = null): Promise<LastContactRun> {
  const now = deps.now();
  await assertNoRunning(deps.db, now);
  const [row] = await deps.db.insert(lastContactRuns).values({ mode: 'nightly', status: 'running', startedAt: now, startedBy }).returning();
  return toRun(row);
}

const emptyStats = (): LastContactRunStats => ({ leads: 0, activities: 0, toSet: 0, written: 0, keptNewer: 0, unchanged: 0, errors: 0 });

/** Execute a started nightly run (job, «Abgleich jetzt», test). Single lead failures are counted, never thrown. */
export async function executeRun(deps: SyncDeps, runId: string): Promise<LastContactRun> {
  const [row] = await deps.db.select().from(lastContactRuns).where(eq(lastContactRuns.id, runId));
  if (!row) throw new Error('run not found');
  if (row.status !== 'running') return toRun(row);
  try {
    const [last] = await deps.db
      .select()
      .from(lastContactRuns)
      .where(eq(lastContactRuns.status, 'done'))
      .orderBy(desc(lastContactRuns.startedAt))
      .limit(1);
    if (!last) throw new Error('Startpunkt fehlt');
    // Right after the start point: exactly from there (nothing before it); later a small overlap against clock skew.
    const since = new Date(last.startedAt.getTime() - (last.mode === 'start' ? 0 : DELTA_OVERLAP_MS));
    const now = deps.now();
    const stats = emptyStats();

    const acts = await deps.crm.listContactSyncActivities({ since: since.toISOString() });
    const leadIds = [...new Set(acts.map((a) => a.leadId).filter((id): id is string => !!id))];
    const emails = [...new Set(acts.filter((a) => !a.leadId).map((a) => normalizeEmail(a.senderEmail)).filter((e): e is string => !!e))];
    const leads = leadIds.length || emails.length ? await deps.crm.listLeadContactStates({ leadIds, emails }) : [];
    const candidates = newestContactPerLead(acts, leads, now);
    // Closed leads are no longer maintained (INTENT V2.5 «Regeln beim Schreiben»).
    const updates = planLastContactUpdates(candidates, leads);
    stats.activities = acts.length;
    stats.leads = leads.filter((l) => l.statecode === 0).length;
    stats.toSet = updates.length;
    stats.unchanged = stats.leads - updates.length;

    let firstError: string | null = null;
    for (const u of updates) {
      try {
        const res = await deps.crm.writeLastContact(u.leadId, u.newValue, LAST_CONTACT_ACTOR);
        if (!res.written) {
          stats.keptNewer++;
          continue;
        }
        stats.written++;
        await deps.db.insert(lastContactLog).values({
          runId: row.id,
          leadId: u.leadId,
          oldValue: u.oldValue ? new Date(u.oldValue) : null,
          newValue: new Date(u.newValue),
          activityId: u.activityId,
          activityKind: u.kind,
          at: deps.now(),
        });
      } catch (err) {
        stats.errors++;
        firstError ??= err instanceof Error ? err.message.slice(0, 300) : 'Fehler beim Schreiben';
      }
    }
    const [done] = await deps.db
      .update(lastContactRuns)
      .set({
        status: 'done',
        since,
        finishedAt: deps.now(),
        stats: stats as unknown as Record<string, number>,
        error: firstError ? `${stats.errors} Fehler, zuerst: ${firstError}` : null,
      })
      .where(eq(lastContactRuns.id, row.id))
      .returning();
    if (stats.written) await audit(deps.db, { actor: 'system', action: 'last_contact.nightly_sync', entity: 'lead', meta: { runId: row.id, ...stats } });
    deps.log?.info({ runId: row.id, ...stats }, 'last contact sync');
    return toRun(done);
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 500) : 'Abgleich fehlgeschlagen';
    const [failed] = await deps.db
      .update(lastContactRuns)
      .set({ status: 'failed', error: message, finishedAt: deps.now() })
      .where(eq(lastContactRuns.id, row.id))
      .returning();
    deps.log?.warn({ runId: row.id, err: message }, 'last contact sync failed');
    return toRun(failed);
  }
}

/** Job tick (every 15 min): set the start point once, then the nightly delta from 02:00 Zurich. */
export async function maybeRunNightly(deps: SyncDeps): Promise<LastContactRun | null> {
  if (!(await startPoint(deps.db))) return ensureStartPoint(deps);
  const last = await lastDoneRun(deps.db);
  if (!isNightlyDue(deps.now(), last?.startedAt ?? null)) return null;
  const run = await startRun(deps).catch(() => null);
  return run ? executeRun(deps, run.id) : null;
}

export async function getStatus(deps: Pick<SyncDeps, 'db' | 'config'>): Promise<LastContactStatus> {
  const [runs, log, start] = await Promise.all([
    deps.db.select().from(lastContactRuns).orderBy(desc(lastContactRuns.startedAt)).limit(20),
    deps.db.select().from(lastContactLog).orderBy(desc(lastContactLog.id)).limit(50),
    startPoint(deps.db),
  ]);
  return {
    environment: deps.config.environmentLabel,
    startedAt: start?.startedAt.toISOString() ?? null,
    runs: runs.map(toRun),
    log: log.map(
      (l): LastContactLogEntry => ({
        id: l.id,
        runId: l.runId,
        leadId: l.leadId,
        oldValue: l.oldValue?.toISOString() ?? null,
        newValue: l.newValue.toISOString(),
        activityId: l.activityId,
        activityKind: l.activityKind,
        at: l.at.toISOString(),
      }),
    ),
  };
}
