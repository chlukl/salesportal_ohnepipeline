/**
 * Several persons of one company («Zweitkontakt», INTENT 6.2 V2.4): rate every person as contact for the coldcaller and
 * pick the better one, so Markus sees at a glance that there is more than one lead and whom he should call.
 *
 * The rating is a plain sum of transparent signals – every point comes with a short German reason:
 * - position (Geschäftsleitung > IT > Finanzen/Betrieb > others), decision maker flag
 * - notes and call texts of the person («zuständig», «richtige Ansprechperson» / «nicht zuständig», «nicht mehr in der Firma»)
 * - hints in notes of OTHER persons that name this person («verweist an Frau Muster»)
 * - a dialable number, an earlier real contact
 * Closed leads, «nicht mehr kontaktieren» and persons who left the company are never recommended.
 */
import { CALL_STATUS, CONTACT_ROLE_LABELS, STATE, STATUS } from './i18n';
import type { CompanyContactsSummary, ContactRating, ContactRole, CrmId, RealContact } from './types';

export interface ContactRatingInput {
  contactRole: ContactRole;
  jobtitle: string | null;
  decisionmaker: boolean | null;
  hasPhone: boolean;
  /** null for CRM contacts (no lead status). */
  statecode: number | null;
  statuscode: number | null;
  donotphone?: boolean;
  callStatus?: number | null;
  lastRealContact: RealContact | null;
  /** Texts of notes and calls of this person (newest first is not required). */
  notes: string[];
  /** Hints found in notes of other persons of the company («verweist an …»). */
  referredBy?: string[];
}

const ROLE_POINTS: Record<ContactRole, number> = {
  management: 3,
  it: 2,
  finance_operations: 1,
  sales_marketing: 0,
  production: 0,
  other: 0,
  unknown: 0,
};

/** Note patterns. Negative ones are checked first so «nicht zuständig» never counts as «zuständig». */
const LEFT_COMPANY = /(nicht mehr (im|in der|bei der|beim) (unternehmen|firma|betrieb)|hat (das unternehmen|die firma) verlassen|ausgetreten|pensioniert|in pension|nicht mehr tätig|arbeitet nicht mehr)/i;
const NEGATIVE = /(nicht (mehr )?zuständig|nicht (die |der )?richtige|falsche (ansprech)?person|keine entscheidungs|kann nicht entscheiden|entscheidet nicht|verweist (an|auf)|weitergeleitet an|nicht verantwortlich)/i;
const POSITIVE = /(\bist zuständig|\bsei zuständig|zuständig für|richtige (ansprech)?person|entscheidet (über|selbst|alleine?)|entscheidungsträger|verantwortlich für|hauptansprech|will (einen )?termin)/i;
/** A note of person A that points to someone else («verweist an Frau Muster», «zuständig ist Herr Meier»). */
const REFERRAL = /(verweist|verwiesen|weitergeleitet|weiterverbunden|zuständig|ansprechperson (ist|sei|wäre)|richtige person (ist|sei|wäre)|bitte (an|bei)|an (herrn?|frau)\s)/i;
const NOT_RESPONSIBLE = /nicht (mehr )?zuständig/i;

/** Does this note point to someone else as the right contact («Für IT ist Beat Keller zuständig», «verweist an Frau X»)? */
function isReferral(note: string): boolean {
  if (!REFERRAL.test(note)) return false;
  // «Herr Keller ist nicht zuständig» names someone, but not as the right contact.
  return !(NOT_RESPONSIBLE.test(note) && !/(verweist|verwiesen|weitergeleitet|weiterverbunden|an (herrn?|frau)\s)/i.test(note));
}

function firstMatchSnippet(text: string, re: RegExp): string {
  const m = re.exec(text);
  if (!m) return '';
  const start = Math.max(0, m.index - 20);
  const snippet = text.slice(start, m.index + m[0].length + 25).replace(/\s+/g, ' ').trim();
  return snippet.length > 60 ? `${snippet.slice(0, 57)}…` : snippet;
}

export function rateContact(input: ContactRatingInput): ContactRating {
  const reasons: string[] = [];
  const warnings: string[] = [];
  let score = 0;
  let callable = true;

  if (input.statecode != null && input.statecode !== STATE.OPEN) {
    callable = false;
    warnings.push('Lead geschlossen');
  }
  if (input.donotphone || input.callStatus === CALL_STATUS.DO_NOT_CONTACT) {
    callable = false;
    warnings.push('nicht mehr kontaktieren');
  }

  const rolePoints = ROLE_POINTS[input.contactRole];
  if (rolePoints > 0) {
    score += rolePoints;
    reasons.push(CONTACT_ROLE_LABELS[input.contactRole]);
  } else if (input.contactRole === 'unknown') {
    warnings.push('Funktion unbekannt');
  }
  if (input.decisionmaker === true) {
    score += 3;
    reasons.push('Entscheider');
  } else if (input.decisionmaker === false) {
    score -= 1;
  }

  // Notes: each kind counts once (many notes must not outweigh the position).
  let negativeNote = '';
  let positiveNote = '';
  for (const raw of input.notes) {
    const text = raw ?? '';
    if (!text.trim()) continue;
    if (LEFT_COMPANY.test(text)) {
      callable = false;
      warnings.push(`Notiz: ${firstMatchSnippet(text, LEFT_COMPANY)}`);
      continue;
    }
    if (!negativeNote && NEGATIVE.test(text)) {
      negativeNote = firstMatchSnippet(text, NEGATIVE);
      continue;
    }
    if (!positiveNote && POSITIVE.test(text)) positiveNote = firstMatchSnippet(text, POSITIVE);
  }
  if (negativeNote) {
    score -= 4;
    warnings.push(`Notiz: ${negativeNote}`);
  }
  if (positiveNote) {
    score += 3;
    reasons.push(`Notiz: ${positiveNote}`);
  }
  for (const hint of input.referredBy ?? []) {
    score += 3;
    reasons.push(hint);
  }

  if (input.hasPhone) score += 1;
  else {
    score -= 2;
    warnings.push('keine Nummer');
  }
  if (input.lastRealContact) {
    score += 1;
    reasons.push('schon erreicht');
  }

  return { score, reasons: [...new Set(reasons)], warnings: [...new Set(warnings)], callable };
}

export interface RatedPersonInput extends ContactRatingInput {
  id: CrmId;
  fullName: string;
  /** Lead score as tie-breaker (higher first). */
  leadscore?: number | null;
}

function lastNameOf(fullName: string): string | null {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  const last = parts[parts.length - 1];
  return last && last.length >= 3 ? last : null;
}

/**
 * Rate all persons of a company. Notes of one person that point to another («verweist an Frau Muster») raise the
 * person named. Returns the ratings by id and the id of the best callable person (null if none).
 */
export function rateCompanyPersons(persons: RatedPersonInput[]): { ratings: Map<CrmId, ContactRating>; bestId: CrmId | null } {
  const referredBy = new Map<CrmId, string[]>();
  /** Person whose own note points to someone else («zuständig ist Herr Keller») → probably not the right contact. */
  const referredAway = new Map<CrmId, string>();
  for (const from of persons) {
    for (const note of from.notes) {
      if (!note || !isReferral(note)) continue;
      for (const to of persons) {
        if (to.id === from.id) continue;
        const last = lastNameOf(to.fullName);
        if (last && new RegExp(`\\b${last.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(note)) {
          const list = referredBy.get(to.id) ?? [];
          const hint = `empfohlen in Notiz bei ${from.fullName}`;
          if (!list.includes(hint)) list.push(hint);
          referredBy.set(to.id, list);
          if (!referredAway.has(from.id)) referredAway.set(from.id, to.fullName);
        }
      }
    }
  }
  const ratings = new Map<CrmId, ContactRating>();
  for (const p of persons) {
    const r = rateContact({ ...p, referredBy: [...(p.referredBy ?? []), ...(referredBy.get(p.id) ?? [])] });
    const away = referredAway.get(p.id);
    if (away) {
      r.score -= 2;
      r.warnings = [...new Set([...r.warnings, `Notiz verweist auf ${away}`])];
    }
    ratings.set(p.id, r);
  }

  let bestId: CrmId | null = null;
  let best: { score: number; leadscore: number } | null = null;
  for (const p of persons) {
    const r = ratings.get(p.id)!;
    if (!r.callable) continue;
    const cand = { score: r.score, leadscore: p.leadscore ?? -1 };
    if (!best || cand.score > best.score || (cand.score === best.score && cand.leadscore > best.leadscore)) {
      best = cand;
      bestId = p.id;
    }
  }
  return { ratings, bestId };
}

/** Company key for grouping leads: domain, else the normalized company name. */
export function companyKey(lead: { domain: string | null; companyname: string }): string {
  if (lead.domain) return `d:${lead.domain.toLowerCase()}`;
  return `n:${lead.companyname
    .toLowerCase()
    .replace(/\b(ag|gmbh|sa|sàrl|sarl|kmg|klg|genossenschaft)\b/g, '')
    .replace(/[^a-z0-9äöü]+/g, ' ')
    .trim()}`;
}

/** Minimal lead shape for the call-list summary. */
export interface SummaryLeadInput extends RatedPersonInput {
  domain: string | null;
  companyname: string;
}

/**
 * Call-list summary per lead: open leads of the same company (incl. «Zweitkontakt»), the best contact and whether this
 * lead is it. Leads of companies with one open lead get null.
 */
export function companyContactSummaries(leads: SummaryLeadInput[]): Map<CrmId, CompanyContactsSummary | null> {
  const groups = new Map<string, SummaryLeadInput[]>();
  for (const l of leads) {
    if (l.statecode != null && l.statecode !== STATE.OPEN) continue;
    const key = companyKey(l);
    const list = groups.get(key) ?? [];
    list.push(l);
    groups.set(key, list);
  }
  const out = new Map<CrmId, CompanyContactsSummary | null>();
  for (const l of leads) out.set(l.id, null);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const { ratings, bestId } = rateCompanyPersons(group);
    const bestLead = group.find((g) => g.id === bestId) ?? null;
    for (const l of group) {
      out.set(l.id, {
        count: group.length,
        isBest: l.id === bestId,
        best: bestLead
          ? {
              leadId: bestLead.id,
              fullName: bestLead.fullName,
              jobtitle: bestLead.jobtitle,
              reasons: ratings.get(bestLead.id)?.reasons ?? [],
              isSecondContact: bestLead.statuscode === STATUS.SECOND_CONTACT,
            }
          : null,
      });
    }
  }
  return out;
}
