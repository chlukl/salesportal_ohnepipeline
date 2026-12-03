import { z } from 'zod';
import { defineModule } from '../registry';
import { JOB_LAST_CONTACT_RUN, lastContactRoutes } from './routes';
import { executeRun, maybeRunNightly, type SyncDeps } from './service';

const runPayload = z.object({ runId: z.string().uuid() });

export default defineModule({
  name: 'last-contact',
  routes: lastContactRoutes,
  jobs(registry) {
    const deps = (ctx: Parameters<Parameters<typeof registry.registerRecurring>[2]>[0]): SyncDeps => ({
      db: ctx.db,
      crm: ctx.adapters.crm,
      config: ctx.config,
      now: () => ctx.now(),
      log: ctx.log,
    });
    // «Abgleich jetzt» from Admin (one run at a time, idempotent: a finished run is skipped).
    registry.register(JOB_LAST_CONTACT_RUN, async (payload, ctx) => {
      await executeRun(deps(ctx), runPayload.parse(payload).runId);
    }, { maxAttempts: 1 });
    // Start point on the first tick (no backfill), then the nightly delta from 02:00 Zurich (checked every 15 min).
    registry.registerRecurring('lastcontact.nightly', 15 * 60_000, async (ctx) => {
      await maybeRunNightly(deps(ctx));
    });
  },
});
