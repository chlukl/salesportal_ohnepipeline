import { describe, expect, it } from 'vitest';
import { companyContactSummaries, rateCompanyPersons, rateContact, type ContactRatingInput, type SummaryLeadInput } from './contacts';
import { CALL_STATUS, STATUS } from './i18n';
import { callListExclusions, computeDivendoStatus } from './realContact';

const base: ContactRatingInput = {
  contactRole: 'other',
  jobtitle: 'Sachbearbeiter',
  decisionmaker: null,
  hasPhone: true,
  statecode: 0,
  statuscode: STATUS.NEW,
  lastRealContact: null,
  notes: [],
};

describe('rateContact', () => {
  it('position and decision maker count, each with a reason', () => {
    const gl = rateContact({ ...base, contactRole: 'management', jobtitle: 'Geschäftsführer', decisionmaker: true });
    const other = rateContact(base);
    expect(gl.score).toBeGreaterThan(other.score);
    expect(gl.reasons).toEqual(expect.arrayContaining(['Geschäftsleitung', 'Entscheider']));
  });

  it('«nicht zuständig» in a note is negative, never positive', () => {
    const r = rateContact({ ...base, notes: ['Ist nicht zuständig, verweist an die IT.'] });
    expect(r.warnings.join(' ')).toMatch(/nicht zuständig/);
    expect(r.reasons.join(' ')).not.toMatch(/zuständig/);
    expect(r.score).toBeLessThan(rateContact(base).score);
  });

  it('«zuständig für» in a note is positive', () => {
    const r = rateContact({ ...base, notes: ['Laut Zentrale zuständig für Digitalisierung.'] });
    expect(r.reasons.join(' ')).toMatch(/Notiz: .*zuständig/);
  });

  it('left the company / do not contact / closed → not callable', () => {
    expect(rateContact({ ...base, notes: ['Hat die Firma verlassen.'] }).callable).toBe(false);
    expect(rateContact({ ...base, callStatus: CALL_STATUS.DO_NOT_CONTACT }).callable).toBe(false);
    expect(rateContact({ ...base, statecode: 2 }).callable).toBe(false);
  });

  it('no number is a warning', () => {
    const r = rateContact({ ...base, hasPhone: false });
    expect(r.warnings).toContain('keine Nummer');
  });
});

describe('rateCompanyPersons', () => {
  it('a note of another person that names someone raises that person («empfohlen in Notiz»)', () => {
    const { ratings, bestId } = rateCompanyPersons([
      { ...base, id: 'a', fullName: 'Anna Muster', contactRole: 'management', notes: ['Zentrale: zuständig ist Beat Keller, bitte direkt anrufen.'] },
      { ...base, id: 'b', fullName: 'Beat Keller', statuscode: STATUS.SECOND_CONTACT },
    ]);
    expect(ratings.get('b')!.reasons.join(' ')).toMatch(/empfohlen in Notiz bei Anna Muster/);
    expect(bestId).toBe('b');
  });

  it('«Für IT ist Beat Keller zuständig» counts as referral; «Herr Keller ist nicht zuständig» does not', () => {
    const persons = (note: string) =>
      rateCompanyPersons([
        { ...base, id: 'a', fullName: 'Anna Muster', contactRole: 'management', notes: [note] },
        { ...base, id: 'b', fullName: 'Beat Keller' },
      ]);
    expect(persons('Zentrale: Für IT und Digitalisierung ist Beat Keller zuständig, bitte direkt anrufen.').bestId).toBe('b');
    const no = persons('Herr Keller ist nicht zuständig.');
    expect(no.ratings.get('b')!.reasons.join(' ')).not.toMatch(/empfohlen/);
  });

  it('never recommends a person who cannot be called', () => {
    const { bestId } = rateCompanyPersons([
      { ...base, id: 'a', fullName: 'Anna Muster', contactRole: 'management', decisionmaker: true, notes: ['Ist pensioniert.'] },
      { ...base, id: 'b', fullName: 'Beat Keller' },
    ]);
    expect(bestId).toBe('b');
  });
});

describe('companyContactSummaries', () => {
  const lead = (p: Partial<SummaryLeadInput> & { id: string }): SummaryLeadInput => ({
    ...base,
    fullName: p.id,
    domain: 'muster.example',
    companyname: 'Muster AG',
    leadscore: 50,
    ...p,
  });

  it('groups by domain, marks the best and points the others to it (incl. a Zweitkontakt)', () => {
    const map = companyContactSummaries([
      lead({ id: 'main', fullName: 'Anna Muster' }),
      lead({ id: 'second', fullName: 'Beat Keller', contactRole: 'it', decisionmaker: true, statuscode: STATUS.SECOND_CONTACT }),
      lead({ id: 'alone', domain: 'andere.example', companyname: 'Andere AG' }),
    ]);
    expect(map.get('alone')).toBeNull();
    expect(map.get('main')).toMatchObject({ count: 2, isBest: false, best: { leadId: 'second', isSecondContact: true } });
    expect(map.get('second')).toMatchObject({ count: 2, isBest: true });
  });

  it('ignores closed leads', () => {
    const map = companyContactSummaries([lead({ id: 'a' }), lead({ id: 'b', statecode: 2 })]);
    expect(map.get('a')).toBeNull();
  });
});

describe('Divendo lock', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  const call = (at: string) => ({ id: at, type: 'phonecall' as const, at, direction: 'outgoing' as const, resultCode: null, durationSec: 60, text: null, isCampaign: false, statecode: 1 });

  it('locked until N months after the last activity, then «von Divendo»', () => {
    const recent = computeDivendoStatus({ isDivendo: true, activities: [call('2026-10-15T10:00:00Z')], now, lockMonths: 3 });
    expect(recent).toMatchObject({ locked: true, fromDivendo: false });
    expect(recent.lockedUntil?.slice(0, 10)).toBe('2027-01-15');
    const old = computeDivendoStatus({ isDivendo: true, activities: [call('2026-07-01T10:00:00Z')], now, lockMonths: 3 });
    expect(old).toMatchObject({ locked: false, fromDivendo: true });
    // 2 months instead of 3 (admin setting)
    expect(computeDivendoStatus({ isDivendo: true, activities: [call('2026-09-15T10:00:00Z')], now, lockMonths: 2 }).locked).toBe(false);
  });

  it('without activity the lead creation is the baseline', () => {
    expect(computeDivendoStatus({ isDivendo: true, activities: [], createdOn: '2026-11-20T08:00:00Z', now }).locked).toBe(true);
    expect(computeDivendoStatus({ isDivendo: true, activities: [], createdOn: '2026-05-20T08:00:00Z', now }).locked).toBe(false);
  });

  it('exclusion «divendo» only while locked', () => {
    const lead = { statecode: 0, statuscode: STATUS.NEW, kls_lead_support: 845140001, donotphone: false, kls_callstatus: null };
    expect(callListExclusions(lead, { locked: false }, null, { locked: true })).toEqual(['divendo']);
    expect(callListExclusions(lead, { locked: false }, null, { locked: false })).toEqual([]);
  });
});
