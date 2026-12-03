import { describe, expect, it } from 'vitest';
import { CALL_STATUS, RESULT_GROUP_CODES } from './i18n';
import {
  callResultSetsLastContact,
  contactPauseUntil,
  isLaterContact,
  lastContactFieldOp,
  matchesLastContactFilter,
  newestContactPerLead,
  planLastContactUpdates,
  type LeadContactState,
  type SyncActivity,
} from './lastContact';
import { detectConflicts, snapshotKey } from './resultGroups';

const now = new Date('2026-12-01T10:00:00Z');
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();

function act(p: Partial<SyncActivity>): SyncActivity {
  return {
    id: p.id ?? Math.random().toString(36).slice(2),
    leadId: 'lead-1',
    type: 'phonecall',
    at: daysAgo(1),
    direction: 'outgoing',
    resultCode: null,
    durationSec: null,
    text: null,
    isCampaign: false,
    statecode: 1,
    ...p,
  };
}

const lead = (p: Partial<LeadContactState> = {}): LeadContactState => ({
  leadid: 'lead-1',
  emailaddress1: 'anna@muster.example',
  statecode: 0,
  kls_letzter_kontakt: null,
  ...p,
});

describe('forward-only rule', () => {
  it('later or first value wins, older never', () => {
    expect(isLaterContact(daysAgo(1), null)).toBe(true);
    expect(isLaterContact(daysAgo(1), daysAgo(2))).toBe(true);
    expect(isLaterContact(daysAgo(3), daysAgo(2))).toBe(false);
    expect(isLaterContact(daysAgo(2), daysAgo(2))).toBe(false);
    expect(isLaterContact(null, daysAgo(2))).toBe(false);
  });
  it('«Nicht erreicht» and «Falsche Nummer» never set the field', () => {
    expect(callResultSetsLastContact(RESULT_GROUP_CODES.not_reached)).toBe(false);
    expect(callResultSetsLastContact(RESULT_GROUP_CODES.wrong_number)).toBe(false);
    expect(callResultSetsLastContact(RESULT_GROUP_CODES.callback)).toBe(true);
    expect(callResultSetsLastContact(null)).toBe(false);
  });
});

describe('filter «Letzter Kontakt»', () => {
  it('older than N days excludes empty values (same as the CRM column filter)', () => {
    expect(matchesLastContactFilter(daysAgo(100), 'older_90', now)).toBe(true);
    expect(matchesLastContactFilter(daysAgo(80), 'older_90', now)).toBe(false);
    expect(matchesLastContactFilter(null, 'older_90', now)).toBe(false);
    expect(matchesLastContactFilter(null, 'never', now)).toBe(true);
    expect(matchesLastContactFilter(daysAgo(5), 'never', now)).toBe(false);
    expect(matchesLastContactFilter(daysAgo(5), 'within_30', now)).toBe(true);
    expect(matchesLastContactFilter(daysAgo(31), 'within_30', now)).toBe(false);
    expect(matchesLastContactFilter(daysAgo(200), 'older_180', now)).toBe(true);
  });
});

describe('contact pause', () => {
  it('3 months after the last contact when no next step is agreed', () => {
    expect(contactPauseUntil({ lastContactAt: daysAgo(10) }, now)?.slice(0, 7)).toBe('2027-02');
    expect(contactPauseUntil({ lastContactAt: daysAgo(100) }, now)).toBeNull();
    expect(contactPauseUntil({ lastContactAt: null }, now)).toBeNull();
  });
  it('no pause with an open task or a callback / appointment status', () => {
    expect(contactPauseUntil({ lastContactAt: daysAgo(10), nextDueAt: daysAgo(-3) }, now)).toBeNull();
    expect(contactPauseUntil({ lastContactAt: daysAgo(10), kls_callstatus: CALL_STATUS.CALLBACK_7_DAYS }, now)).toBeNull();
    expect(contactPauseUntil({ lastContactAt: daysAgo(10), kls_callstatus: CALL_STATUS.MEETING_BOOKED }, now)).toBeNull();
  });
  it('«Hat Partner»: 6 months', () => {
    expect(contactPauseUntil({ lastContactAt: daysAgo(100), lastResultCode: RESULT_GROUP_CODES.has_partner }, now)).not.toBeNull();
  });
});

describe('sync planning', () => {
  it('reply without «Bezug» is assigned via the sender address', () => {
    const leads = [lead(), lead({ leadid: 'lead-2', emailaddress1: 'other@x.example' })];
    const c = newestContactPerLead([act({ id: 'm1', leadId: null, type: 'email', direction: 'incoming', senderEmail: 'ANNA@muster.example', at: daysAgo(2) })], leads, now);
    expect(c.get('lead-1')).toMatchObject({ activityId: 'm1', kind: 'email' });
    expect(c.has('lead-2')).toBe(false);
  });
  it('campaign mails, «Nicht erreicht», portal notes and future appointments do not count', () => {
    const c = newestContactPerLead(
      [
        act({ type: 'email', direction: 'outgoing', isCampaign: true, at: daysAgo(1) }),
        act({ resultCode: RESULT_GROUP_CODES.not_reached, at: daysAgo(1) }),
        act({ type: 'note', text: 'Sales-Portal: Nicht qualifiziert', at: daysAgo(1) }),
        act({ type: 'appointment', scheduledStart: daysAgo(-2), at: daysAgo(5) }),
      ],
      [lead()],
      now,
    );
    expect(c.size).toBe(0);
  });
  it('newest wins, only forward, closed leads are not maintained', () => {
    const acts = [
      act({ id: 'old', resultCode: RESULT_GROUP_CODES.callback, at: daysAgo(40) }),
      act({ id: 'new', type: 'appointment', scheduledStart: daysAgo(3) }),
      act({ id: 'c', leadId: 'lead-closed', type: 'note', text: 'GL: kein Budget', at: daysAgo(5) }),
      act({ id: 'x', leadId: 'lead-newer', type: 'note', text: 'Notiz', at: daysAgo(20) }),
    ];
    const leads = [lead(), lead({ leadid: 'lead-closed', statecode: 2 }), lead({ leadid: 'lead-newer', kls_letzter_kontakt: daysAgo(10) })];
    const candidates = newestContactPerLead(acts, leads, now);
    expect(candidates.get('lead-1')?.activityId).toBe('new');
    expect(planLastContactUpdates(candidates, leads).map((u) => u.leadId)).toEqual(['lead-1']);
  });
});

describe('push op', () => {
  it('only when later, never a conflict (a later CRM value is kept by the adapter)', () => {
    expect(lastContactFieldOp({ leadid: 'l', kls_letzter_kontakt: daysAgo(1) }, daysAgo(2))).toBeNull();
    const op = lastContactFieldOp({ leadid: 'l', kls_letzter_kontakt: daysAgo(5) }, daysAgo(0))!;
    expect(op).toMatchObject({ field: 'kls_letzter_kontakt', mode: 'set_if_later' });
    const conflicts = detectConflicts({ operations: [op], baseSnapshot: { [snapshotKey('lead', 'l', 'kls_letzter_kontakt')]: daysAgo(5) } }, { [snapshotKey('lead', 'l', 'kls_letzter_kontakt')]: daysAgo(1) });
    expect(conflicts).toEqual([]);
  });
});
