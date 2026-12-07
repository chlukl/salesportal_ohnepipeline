/** «Letzter Kontakt» (INTENT V2.5): push writes the field, nightly delta from a start point (no backfill), filter – mock CRM. */
import { matchesLastContactFilter, RESULT_GROUP_CODES, type ChangeSet, type LastContactRun, type LastContactStatus } from '@sales-portal/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lastContactLog, lastContactRuns, mockCrmActivities, mockCrmLeads } from '../src/db/schema';
import { executeRun, isNightlyDue, maybeRunNightly, startRun, type SyncDeps } from '../src/modules/lastcontact/service';
import { createTestApp, type TestApp } from './helpers';

let t: TestApp;
let clock = new Date();
const deps = (): SyncDeps => ({ db: t.ctx.db, crm: t.ctx.adapters.system().crm, config: t.ctx.config, now: () => clock });

beforeAll(async () => {
  t = await createTestApp({ demoCrm: true });
});
afterAll(async () => {
  await t?.close();
});

async function field(leadId: string): Promise<string | null> {
  const [row] = await t.ctx.db.select({ v: mockCrmLeads.kls_letzter_kontakt }).from(mockCrmLeads).where(eq(mockCrmLeads.leadid, leadId));
  return row?.v?.toISOString() ?? null;
}

async function openLead(offset = 0) {
  const rows = await t.ctx.db.select().from(mockCrmLeads).where(eq(mockCrmLeads.statecode, 0));
  return rows.filter((r) => r.emailaddress1)[offset];
}

let n = 0;
async function addActivity(values: Partial<typeof mockCrmActivities.$inferInsert>) {
  const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  await t.ctx.db.insert(mockCrmActivities).values({ activityid: id, activitytype: 'note', statecode: 1, modifiedon: clock, createdon: clock, ...values });
  return id;
}

async function run(): Promise<LastContactRun> {
  const started = await startRun(deps());
  return executeRun(deps(), started.id);
}

describe('start point (no backfill)', () => {
  it('the first job tick only records the start point; nothing is written', async () => {
    clock = new Date(Date.now() + 60 * 60_000); // portal introduced an hour after the demo data
    const start = await maybeRunNightly(deps());
    expect(start).toMatchObject({ mode: 'start', status: 'done' });
    expect(await t.ctx.db.select().from(lastContactLog)).toHaveLength(0);
    const set = (await t.ctx.db.select({ v: mockCrmLeads.kls_letzter_kontakt }).from(mockCrmLeads)).filter((r) => r.v);
    expect(set).toHaveLength(0);
    // Demo activities before the start point are not backfilled by the next delta either.
    const r = await run();
    expect(r.stats?.written).toBe(0);
  });
});

describe('nightly delta', () => {
  it('due once per night after 02:00 Zurich', () => {
    const night = new Date('2026-12-02T01:30:00Z'); // 02:30 Zurich
    expect(isNightlyDue(night, new Date('2026-12-01T01:30:00Z'))).toBe(true);
    expect(isNightlyDue(night, new Date('2026-12-02T01:15:00Z'))).toBe(false);
    expect(isNightlyDue(new Date('2026-12-02T00:30:00Z'), new Date('2026-12-01T01:30:00Z'))).toBe(false); // 01:30 Zurich
  });

  it('reply without «Bezug» sets the field; campaign mail, «Nicht erreicht» and older contacts do not', async () => {
    clock = new Date(Date.now() + 2 * 86_400_000);
    const replied = await openLead(0);
    const campaign = await openLead(1);
    const notReached = await openLead(2);
    const before = { campaign: await field(campaign.leadid), notReached: await field(notReached.leadid) };

    const replyAt = new Date(clock.getTime() - 60 * 60_000);
    const mailId = await addActivity({
      activitytype: 'email',
      regardingLeadId: null,
      direction: 'incoming',
      fromText: `${replied.firstname ?? ''} <${replied.emailaddress1!.toUpperCase()}>`,
      subject: 'AW: Ihre Anfrage',
      actualstart: replyAt,
    });
    await addActivity({ activitytype: 'email', regardingLeadId: campaign.leadid, direction: 'outgoing', isCampaign: true, actualstart: replyAt });
    await addActivity({ activitytype: 'phonecall', regardingLeadId: notReached.leadid, direction: 'outgoing', kls_anrufergebnis: RESULT_GROUP_CODES.not_reached, actualstart: replyAt, actualend: replyAt });

    const r = await run();
    expect(r.status).toBe('done');
    expect(r.since).not.toBeNull();
    expect(await field(replied.leadid)).toBe(replyAt.toISOString());
    expect(await field(campaign.leadid)).toBe(before.campaign);
    expect(await field(notReached.leadid)).toBe(before.notReached);
    const [log] = await t.ctx.db.select().from(lastContactLog).where(eq(lastContactLog.leadId, replied.leadid));
    expect(log).toMatchObject({ activityId: mailId, activityKind: 'email', runId: r.id });

    // Older contact recorded afterwards → the newer value stays.
    clock = new Date(clock.getTime() + 86_400_000);
    await addActivity({ regardingLeadId: replied.leadid, description: 'Nachtrag: Telefonat von letzter Woche', createdon: new Date(replyAt.getTime() - 7 * 86_400_000) });
    await run();
    expect(await field(replied.leadid)).toBe(replyAt.toISOString());
  });

  it('closed leads are no longer maintained', async () => {
    clock = new Date(clock.getTime() + 86_400_000);
    const [closed] = await t.ctx.db.select().from(mockCrmLeads).where(eq(mockCrmLeads.statecode, 2)).limit(1);
    const before = await field(closed.leadid);
    await addActivity({ regardingLeadId: closed.leadid, description: 'GL: vielleicht später', createdon: new Date(clock.getTime() - 60_000) });
    await run();
    expect(await field(closed.leadid)).toBe(before);
  });
});

describe('push and display', () => {
  it('a later CRM value is kept by the push (only forward, no conflict)', async () => {
    const lead = await openLead(3);
    const crm = t.ctx.adapters.system().crm;
    const later = new Date(clock.getTime() + 3_600_000).toISOString();
    await crm.writeLastContact(lead.leadid, later, { kind: 'system', userId: null, displayName: 'test', crmUserId: null, email: null });
    const cs = {
      id: 'cs-lc',
      leadId: lead.leadid,
      kind: 'manual',
      ruleVersion: null,
      operations: [{ id: 'f1', entity: 'lead', entityId: lead.leadid, field: 'kls_letzter_kontakt', label: 'Letzter Kontakt', oldValue: null, newValue: clock.toISOString(), mode: 'set_if_later' }],
      activities: [],
      tasks: [],
      notes: [],
      stateChanges: [],
      leadCreates: [],
      baseSnapshot: {},
      status: 'pending',
      conflicts: [],
      results: [],
      createdBy: '00000000-0000-4000-8000-000000000000',
      createdAt: clock.toISOString(),
      updatedAt: clock.toISOString(),
    } as ChangeSet;
    const res = await crm.applyChangeSet(cs, { kind: 'system', userId: null, displayName: 'test', crmUserId: null, email: null });
    expect(res.ok).toBe(true);
    expect(await field(lead.leadid)).toBe(later);
  });

  it('filter «älter als 90 Tage» / «nie» on the field, sort by the field', async () => {
    const crm = t.ctx.adapters.system().crm;
    const now = new Date();
    const all = (await t.ctx.db.select({ v: mockCrmLeads.kls_letzter_kontakt }).from(mockCrmLeads)).map((r) => r.v?.toISOString() ?? null);
    expect(all.some((v) => v)).toBe(true);
    for (const filter of ['older_30', 'older_90', 'never', 'within_30'] as const) {
      const page = await crm.listLeads({ lastContact: filter, pageSize: 200, includeHidden: true, campaign: 'all' });
      for (const l of page.items) expect(matchesLastContactFilter(l.kls_letzter_kontakt, filter, now)).toBe(true);
      expect(page.total).toBe(all.filter((v) => matchesLastContactFilter(v, filter, now)).length);
    }
    const sorted = await crm.listLeads({ sort: 'lastRealContact', direction: 'desc', pageSize: 50, includeHidden: true, campaign: 'all' });
    const values = sorted.items.map((l) => l.kls_letzter_kontakt).filter((v): v is string => !!v);
    expect([...values].sort((a, b) => Date.parse(b) - Date.parse(a))).toEqual(values);
  });

  it('contact pause from the field: < 3 months and no next step', async () => {
    const crm = t.ctx.adapters.system().crm;
    const all = await crm.listLeads({ pageSize: 200, includeHidden: true, campaign: 'all' });
    const paused = all.items.filter((l) => l.contactPauseUntil);
    expect(paused.length).toBeGreaterThan(0);
    for (const l of paused) {
      expect(l.nextDueAt).toBeNull();
      expect(Date.parse((l.kls_letzter_kontakt ?? l.lastRealContact?.at)!)).toBeGreaterThan(Date.now() - 200 * 86_400_000);
    }
  });
});

describe('admin API', () => {
  it('coldcaller has no access; admin starts «Abgleich jetzt» as a background job', async () => {
    const markus = await t.login('markus');
    expect((await t.app.inject({ method: 'GET', url: '/api/last-contact/status', headers: { cookie: markus.cookie } })).statusCode).toBe(403);
    const lukas = await t.login('lukas');
    const res = await t.app.inject({ method: 'POST', url: '/api/last-contact/runs', headers: lukas.headers, payload: {} });
    expect(res.statusCode).toBe(200);
    const runRow = res.json() as LastContactRun;
    expect(runRow.mode).toBe('nightly');
    await executeRun(deps(), runRow.id);
    const status = (await t.app.inject({ method: 'GET', url: '/api/last-contact/status', headers: { cookie: lukas.cookie } })).json() as LastContactStatus;
    expect(status.startedAt).not.toBeNull();
    expect(status.runs.find((r) => r.id === runRow.id)).toMatchObject({ status: 'done' });
    expect(status.log.length).toBeGreaterThan(0);
  });

  it('only one run at a time', async () => {
    const first = await startRun(deps());
    await expect(startRun(deps())).rejects.toThrow(/läuft bereits/);
    await executeRun(deps(), first.id);
    await t.ctx.db.delete(lastContactRuns).where(eq(lastContactRuns.id, first.id));
  });
});
