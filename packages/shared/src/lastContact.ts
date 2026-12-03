/**
 * Lead field «Letzter Kontakt» (`kls_letzter_kontakt`, INTENT V2.5, decision Lukas 01.12.2026).
 *
 * - Only the portal writes it: right with the CRM push (same update, visible in the preview) and in the nightly sync
 *   (delta of calls, mails, appointments, notes since the last run). No backfill: it fills up from the introduction on.
 * - Only forward: an older value never replaces a newer one. Empty = no real contact since the introduction.
 * - The definition of «echter Kontakt» is the one of `realContact.ts` (one function everywhere).
 * - Filter, sorting, the «Vorgeschichte» date and the contact pause read the field (the workspace falls back to the
 *   activities while it is empty).
 */
import { addMonths } from 'date-fns';
import { CALL_STATUS, NOT_REACHED_RESULT_CODES, RESULT_GROUP_CODES } from './i18n';
import { activityTime, isRealContactActivity, normalizeEmail, type ContactActivity } from './realContact';
import { formatZurich } from './time';
import type { CrmId, FieldOp, IsoDateTime, RealContactKind } from './types';

export const LAST_CONTACT_FIELD = 'kls_letzter_kontakt';
export const LAST_CONTACT_LABEL = 'Letzter Kontakt';

// ---------------------------------------------------------------------------------------------------------------------
// Forward-only rule
// ---------------------------------------------------------------------------------------------------------------------

function time(v: unknown): number {
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'string' && v) return Date.parse(v);
  return Number.NaN;
}

/** Is `candidate` later than `current` (empty current → yes)? Invalid candidate → no. */
export function isLaterContact(candidate: unknown, current: unknown): boolean {
  const c = time(candidate);
  if (Number.isNaN(c)) return false;
  const cur = time(current);
  return Number.isNaN(cur) || c > cur;
}

/** Does a call with this `kls_anrufergebnis` set the field («Nicht erreicht» / «Falsche Nummer» never)? */
export function callResultSetsLastContact(resultCode: number | null | undefined): boolean {
  return resultCode != null && !NOT_REACHED_RESULT_CODES.includes(resultCode);
}

/** «dd.MM.yyyy HH:mm» (Zurich) for the preview, null when empty. */
export function lastContactDisplay(value: unknown): string | null {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? formatZurich(value) : null;
}

/**
 * Field op «Letzter Kontakt» for a change set that creates a real contact outside the result engine (sent mail).
 * null when the lead already has the same or a later value.
 */
export function lastContactFieldOp(lead: { leadid: CrmId; kls_letzter_kontakt?: IsoDateTime | null }, at: string, id = 'field-last-contact'): FieldOp | null {
  if (!isLaterContact(at, lead.kls_letzter_kontakt)) return null;
  return {
    id,
    entity: 'lead',
    entityId: lead.leadid,
    field: LAST_CONTACT_FIELD,
    label: LAST_CONTACT_LABEL,
    oldValue: lead.kls_letzter_kontakt ?? null,
    newValue: at,
    mode: 'set_if_later',
    oldDisplay: lastContactDisplay(lead.kls_letzter_kontakt ?? null),
    newDisplay: lastContactDisplay(at),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Filter «Letzter Kontakt» (6.1)
// ---------------------------------------------------------------------------------------------------------------------

export const LAST_CONTACT_FILTERS = ['never', 'older_30', 'older_90', 'older_180', 'within_30'] as const;
export type LastContactFilter = (typeof LAST_CONTACT_FILTERS)[number];

export const LAST_CONTACT_FILTER_LABELS: Record<LastContactFilter, string> = {
  never: 'leer (seit Einführung kein Kontakt)',
  older_30: 'älter als 30 Tage',
  older_90: 'älter als 90 Tage',
  older_180: 'älter als 180 Tage',
  within_30: 'in den letzten 30 Tagen',
};

/** Days of an «älter als» filter, or null. */
export function lastContactFilterDays(filter: LastContactFilter): number | null {
  const m = /^older_(\d+)$/.exec(filter);
  return m ? Number(m[1]) : null;
}

/**
 * Same meaning as the column filter of the CRM view: «älter als N Tage» = a value older than N days (empty does not
 * match, that is «nie»); «in den letzten 30 Tagen» = between 30 days ago and now.
 */
export function matchesLastContactFilter(value: IsoDateTime | null | undefined, filter: LastContactFilter, now: Date): boolean {
  const t = time(value);
  if (filter === 'never') return Number.isNaN(t);
  if (Number.isNaN(t)) return false;
  if (filter === 'within_30') return t >= now.getTime() - 30 * 86_400_000 && t <= now.getTime();
  const days = lastContactFilterDays(filter);
  return days != null && t < now.getTime() - days * 86_400_000;
}

// ---------------------------------------------------------------------------------------------------------------------
// Kontaktpause
// ---------------------------------------------------------------------------------------------------------------------

export const CONTACT_PAUSE_MONTHS = 3;
/** «Hat Partner»: frühestens nach 6 Monaten (REGEL_AUFGABEN). */
const HAS_PARTNER_PAUSE_MONTHS = 6;

/** Call statuses that are an agreed next step (callback date, appointment booked / proposed). */
const NEXT_STEP_CALL_STATUSES: number[] = [
  CALL_STATUS.CALLBACK_TODAY,
  CALL_STATUS.CALLBACK_TOMORROW,
  CALL_STATUS.CALLBACK_7_DAYS,
  CALL_STATUS.CALLBACK_31_DAYS,
  CALL_STATUS.CALLBACK_3_6_MONTHS,
  CALL_STATUS.MEETING_BOOKED,
  CALL_STATUS.MEETING_PROPOSED,
];

export interface ContactPauseInput {
  /** `kls_letzter_kontakt`. */
  lastContactAt: IsoDateTime | null;
  /** Result of the last reached call (from the activities), for the longer «Hat Partner» pause. */
  lastResultCode?: number | null;
  /** Open task / callback of the lead. */
  nextDueAt?: IsoDateTime | null;
  kls_callstatus?: number | null;
}

/** Is there an agreed next step (open task, callback date, appointment)? */
export function hasAgreedNextStep(input: Pick<ContactPauseInput, 'nextDueAt' | 'kls_callstatus'>): boolean {
  return !!input.nextDueAt || (input.kls_callstatus != null && NEXT_STEP_CALL_STATUSES.includes(input.kls_callstatus));
}

/**
 * Contact pause: last real contact less than 3 months ago and no agreed next step → pause until 3 months after the
 * contact («Hat Partner»: 6 months). Returns the end of the pause, or null (no pause / already over).
 */
export function contactPauseUntil(input: ContactPauseInput, now: Date): IsoDateTime | null {
  const at = time(input.lastContactAt);
  if (Number.isNaN(at) || hasAgreedNextStep(input)) return null;
  const months = input.lastResultCode === RESULT_GROUP_CODES.has_partner ? HAS_PARTNER_PAUSE_MONTHS : CONTACT_PAUSE_MONTHS;
  const until = addMonths(new Date(at), months);
  return until.getTime() > now.getTime() ? until.toISOString() : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Sync planning (nightly delta and first run)
// ---------------------------------------------------------------------------------------------------------------------

/** Activity as loaded for the sync: the lead it belongs to (regarding) or, for mails without one, the sender. */
export interface SyncActivity extends ContactActivity {
  /** Regarding lead (lower-case GUID), null for mails without «Bezug». */
  leadId: CrmId | null;
}

export interface LeadContactState {
  leadid: CrmId;
  companyname?: string | null;
  fullname?: string | null;
  emailaddress1: string | null;
  /** 0 open, 1 qualified, 2 disqualified. */
  statecode: number;
  kls_letzter_kontakt: IsoDateTime | null;
}

export interface LastContactCandidate {
  leadId: CrmId;
  at: IsoDateTime;
  activityId: CrmId;
  kind: RealContactKind;
}

export interface LastContactUpdate {
  leadId: CrmId;
  oldValue: IsoDateTime | null;
  newValue: IsoDateTime;
  activityId: CrmId;
  kind: RealContactKind;
}

const KIND: Record<string, RealContactKind> = { phonecall: 'call', email: 'email', appointment: 'appointment', note: 'note' };

/**
 * Newest real contact per lead from a set of activities. Mails without regarding lead are assigned via the sender
 * address = `emailaddress1` of the lead (every lead with that address). Future activities are ignored.
 */
export function newestContactPerLead(activities: SyncActivity[], leads: LeadContactState[], now: Date): Map<CrmId, LastContactCandidate> {
  const byId = new Map(leads.map((l) => [l.leadid.toLowerCase(), l]));
  const byEmail = new Map<string, LeadContactState[]>();
  for (const l of leads) {
    const e = normalizeEmail(l.emailaddress1);
    if (e) byEmail.set(e, [...(byEmail.get(e) ?? []), l]);
  }
  const out = new Map<CrmId, LastContactCandidate>();
  const consider = (lead: LeadContactState, a: SyncActivity) => {
    if (!isRealContactActivity(a, now, { leadEmail: lead.emailaddress1 })) return;
    const t = activityTime(a);
    if (Number.isNaN(t) || t > now.getTime()) return;
    const prev = out.get(lead.leadid);
    if (prev && Date.parse(prev.at) >= t) return;
    out.set(lead.leadid, { leadId: lead.leadid, at: new Date(t).toISOString(), activityId: a.id, kind: KIND[a.type] ?? 'note' });
  };
  for (const a of activities) {
    if (a.leadId) {
      const lead = byId.get(a.leadId.toLowerCase());
      if (lead) consider(lead, a);
      continue;
    }
    // Mail without «Bezug»: only incoming replies, matched by sender address.
    if (a.type !== 'email' || a.direction !== 'incoming') continue;
    const sender = normalizeEmail(a.senderEmail);
    for (const lead of (sender && byEmail.get(sender)) || []) consider(lead, a);
  }
  return out;
}

/** Updates to write: only forward (candidate later than the stored value), open leads only. Sorted by lead id. */
export function planLastContactUpdates(candidates: Map<CrmId, LastContactCandidate>, leads: LeadContactState[]): LastContactUpdate[] {
  const out: LastContactUpdate[] = [];
  for (const lead of leads) {
    if (lead.statecode !== 0) continue;
    const c = candidates.get(lead.leadid);
    if (!c || !isLaterContact(c.at, lead.kls_letzter_kontakt)) continue;
    out.push({ leadId: lead.leadid, oldValue: lead.kls_letzter_kontakt ?? null, newValue: c.at, activityId: c.activityId, kind: c.kind });
  }
  return out.sort((a, b) => a.leadId.localeCompare(b.leadId));
}

// ---------------------------------------------------------------------------------------------------------------------
// API shapes (Admin › «Letzter Kontakt»)
// ---------------------------------------------------------------------------------------------------------------------

export interface LastContactRunStats {
  /** Open leads touched by the delta. */
  leads: number;
  /** Activities read. */
  activities: number;
  /** Leads with a newer real contact. */
  toSet: number;
  written: number;
  /** CRM had a later value at write time → kept. */
  keptNewer: number;
  /** Stored value already current. */
  unchanged: number;
  errors: number;
}

export interface LastContactRun {
  id: string;
  /** `start`: start point of the sync (no backfill, nothing read); `nightly`: delta since the previous run. */
  mode: 'start' | 'nightly';
  status: 'running' | 'done' | 'failed';
  since: IsoDateTime | null;
  startedAt: IsoDateTime;
  finishedAt: IsoDateTime | null;
  stats: Partial<LastContactRunStats> | null;
  error: string | null;
}

export interface LastContactLogEntry {
  id: number;
  runId: string | null;
  leadId: CrmId;
  oldValue: IsoDateTime | null;
  newValue: IsoDateTime;
  activityId: CrmId;
  activityKind: RealContactKind;
  at: IsoDateTime;
}

export interface LastContactStatus {
  environment: string;
  /** Start point of the sync (the field fills up from then on), null = not started yet. */
  startedAt: IsoDateTime | null;
  runs: LastContactRun[];
  log: LastContactLogEntry[];
}
