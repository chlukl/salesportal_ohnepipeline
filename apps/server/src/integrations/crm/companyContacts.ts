/**
 * Several persons of one company («Zweitkontakt», INTENT 6.2 V2.4) – adapter-independent glue around the shared rating
 * (packages/shared/src/contacts.ts): which texts count as notes, the call-list summary per lead, the rated person list.
 * Used by the mock and the live CRM adapter so both show the same recommendation.
 */
import { companyContactSummaries, rateCompanyPersons, type CompanyPerson, type Lead, type TimelineItem } from '@sales-portal/shared';

/** Texts that say something about the person: notes (incl. portal notes) and call texts. */
export function contactNotesOf(activities: TimelineItem[] | undefined): string[] {
  return (activities ?? [])
    .filter((a) => (a.type === 'note' || a.type === 'phonecall') && a.statecode !== 2)
    .map((a) => [a.subject, a.text].filter(Boolean).join(' – '))
    .filter((t) => t.trim().length > 0);
}

/** Attach `companyContacts` to every lead (groups by domain / company name over the given leads). */
export function withCompanyContacts(leads: Lead[], activitiesByLead: Map<string, TimelineItem[]>): Lead[] {
  const summaries = companyContactSummaries(
    leads.map((l) => ({
      id: l.leadid,
      fullName: l.fullname ?? l.companyname,
      jobtitle: l.jobtitle,
      contactRole: l.contactRole,
      decisionmaker: l.decisionmaker,
      hasPhone: !!l.primaryPhone,
      statecode: l.statecode,
      statuscode: l.statuscode,
      donotphone: l.donotphone,
      callStatus: l.kls_callstatus,
      lastRealContact: l.lastRealContact,
      notes: contactNotesOf(activitiesByLead.get(l.leadid)),
      leadscore: l.kls_leadscore,
      domain: l.domain,
      companyname: l.companyname,
    })),
  );
  return leads.map((l) => ({ ...l, companyContacts: summaries.get(l.leadid) ?? null }));
}

/**
 * Rate the persons of a company and order them: best contact first, then by rating; CRM contacts (no lead) after the
 * leads with the same rating. `isCurrent` stays as delivered.
 */
export function rankCompanyPersons(
  persons: CompanyPerson[],
  extra: Map<string, { notes: string[]; leadscore?: number | null; donotphone?: boolean; callStatus?: number | null }>,
): CompanyPerson[] {
  const key = (p: CompanyPerson) => `${p.source}:${p.id}`;
  const { ratings, bestId } = rateCompanyPersons(
    persons.map((p) => {
      const x = extra.get(key(p));
      return {
        id: key(p),
        fullName: p.fullName,
        jobtitle: p.jobtitle,
        contactRole: p.contactRole,
        decisionmaker: p.decisionmaker,
        hasPhone: p.phones.some((ph) => ph.status === 'ok'),
        statecode: p.statecode,
        statuscode: p.statuscode,
        donotphone: x?.donotphone,
        callStatus: x?.callStatus,
        lastRealContact: p.lastRealContact,
        notes: x?.notes ?? [],
        leadscore: x?.leadscore ?? null,
      };
    }),
  );
  const rated = persons.map((p) => ({ ...p, rating: ratings.get(key(p)), isBest: key(p) === bestId }));
  return rated.sort((a, b) => {
    if (a.isBest !== b.isBest) return a.isBest ? -1 : 1;
    const ra = a.rating?.callable ? (a.rating?.score ?? 0) : -100;
    const rb = b.rating?.callable ? (b.rating?.score ?? 0) : -100;
    if (ra !== rb) return rb - ra;
    if (a.source !== b.source) return a.source === 'lead' ? -1 : 1;
    return Number(b.isCurrent) - Number(a.isCurrent);
  });
}
