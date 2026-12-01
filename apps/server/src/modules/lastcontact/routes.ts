/**
 * /api/last-contact – «Letzter Kontakt» sync (INTENT V2.5), admin only: status and protocol, «Abgleich jetzt».
 * No backfill: the first start only records the start point. Runs use the system adapters (app registration) like the
 * nightly job and execute as a background job.
 */
import type { LastContactRun, LastContactStatus } from '@sales-portal/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { requireRoles } from '../../auth/rbac';
import { enqueueJob } from '../../jobs/queue';
import { forbidden } from '../../lib/errors';
import { ensureStartPoint, getStatus, lastDoneRun, startRun, type SyncDeps } from './service';

export const JOB_LAST_CONTACT_RUN = 'lastcontact.run';

export const lastContactRoutes: FastifyPluginAsyncZod = async (app) => {
  const deps = (): SyncDeps => ({ db: app.db, crm: app.adapters.system().crm, config: app.config, now: app.ctx.now, log: app.ctx.log });

  app.get('/status', { config: requireRoles('admin') }, async (): Promise<LastContactStatus> => getStatus(deps()));

  // «Abgleich jetzt»: delta since the last run (before the first start: only the start point, nothing is read).
  app.post('/runs', { config: requireRoles('admin') }, async (request): Promise<LastContactRun> => {
    const auth = request.auth!;
    if (!auth.isRealAdmin) throw forbidden();
    if (!(await lastDoneRun(app.db))) return ensureStartPoint(deps(), auth.user.id);
    const run = await startRun(deps(), auth.user.id);
    await enqueueJob(app.db, JOB_LAST_CONTACT_RUN, { runId: run.id }, { dedupeKey: `last-contact:${run.id}` });
    return run;
  });
};
