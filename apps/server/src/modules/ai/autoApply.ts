/**
 * Vera-Analyse automatisch ergänzen (INTENT 6.4, V2.4 – Wunsch Lukas 01.12.2026: «so wenig Aufwand für den Coldcaller,
 * mehr Konsistenz»).
 *
 * When the admin setting `ai.autoApplyAnalysis` is on, a ready call analysis is applied WITHOUT a click if it is «safe»:
 * - the call result is already in the CRM (Markus approved it),
 * - the AI agrees with Markus' result group (or proposes none),
 * - every proposal is one of the low-risk fields (Bewertung, Entscheider) – no contact data, no new person,
 * - no «Vorbereitung nötig» for an upcoming booking (that is the sales' call).
 * Then summary + Interesse go to the phone call and the low-risk fields to the lead, through the normal push (re-read,
 * conflict check, audit as «Vera (automatisch)»). Everything else stays under «Analysen zur Freigabe» with the
 * proposals pre-ticked. A conflict or failure also falls back to the manual review – nothing is overwritten silently.
 */
import type { Actor, CallAnalysis } from '@sales-portal/shared';
import { and, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { RequestAuth } from '../../auth/rbac';
import { analyses, bookings, callSessions, changeSets, users } from '../../db/schema';
import { getSetting } from '../../lib/settings';
import { approveAnalysis, refreshDraft } from './analysis';
import type { AiDeps } from './common';

export const VERA_ACTOR_NAME = 'Vera (automatisch)';

/** Lead fields Vera may set on her own (everything else needs a look by Markus). */
/** «Letzter Kontakt» only moves forward and comes from the call itself (V2.5). */
const SAFE_FIELDS = new Set(['kls_rating_category', 'decisionmaker', 'kls_letzter_kontakt']);

export type AutoApplyOutcome = { status: 'applied' } | { status: 'manual'; reason: string } | { status: 'skipped' };

/** Why an analysis needs Markus (null = safe to apply automatically). Pure, exported for tests and the UI note. */
export function manualReason(input: {
  analysis: CallAnalysis;
  callResultGroup: string | null;
  operations: { entity: string; field: string }[];
  leadCreates: number;
  hasUpcomingBooking: boolean;
}): string | null {
  const suggested = input.analysis.suggestion.resultGroup;
  if (suggested && suggested !== input.callResultGroup) return 'Vera schlägt ein anderes Ergebnis vor';
  if (input.leadCreates > 0) return 'Vera hat eine neue Ansprechperson erkannt';
  const unsafe = input.operations.find((op) => op.entity !== 'lead' || !SAFE_FIELDS.has(op.field));
  if (unsafe) return 'Vera schlägt neue Kontaktdaten oder Felder vor';
  if (input.analysis.suggestion.preparationNeeded && input.hasUpcomingBooking) return 'Vorbereitung für den Termin vorgeschlagen';
  return null;
}

/** Synthetic auth of the call's owner, acting as «Vera (automatisch)» (audit, push). */
async function veraAuth(deps: AiDeps, ownerUserId: string): Promise<RequestAuth | null> {
  const [u] = await deps.db.select().from(users).where(eq(users.id, ownerUserId));
  if (!u) return null;
  const actor: Actor = { kind: 'system', userId: null, displayName: VERA_ACTOR_NAME, crmUserId: null, email: null };
  return {
    sessionIdHash: '',
    csrfToken: '',
    user: { id: u.id, email: u.email, displayName: u.displayName, crmUserId: u.crmUserId ?? null },
    roles: ['coldcaller'],
    effectiveRoles: ['coldcaller'],
    viewAs: null,
    isRealAdmin: false,
    actor,
  };
}

async function mark(deps: AiDeps, analysisId: string, value: 'applied' | 'manual', note: string | null): Promise<void> {
  await deps.db.update(analyses).set({ autoApply: value, autoApplyNote: note, updatedAt: deps.now() }).where(eq(analyses.id, analysisId));
}

/** Try to apply one ready analysis automatically. Idempotent: each analysis is decided once (`autoApply` column). */
export async function tryAutoApply(deps: AiDeps, analysisId: string): Promise<AutoApplyOutcome> {
  if (!(await getSetting(deps.db, 'ai.autoApplyAnalysis'))) return { status: 'skipped' };
  const [a] = await deps.db.select().from(analyses).where(eq(analyses.id, analysisId));
  if (!a || a.kind !== 'call' || a.status !== 'ready' || a.autoApply || !a.result || !a.callSessionId || !a.changeSetId || !a.ownerUserId) {
    return { status: 'skipped' };
  }
  const [call] = await deps.db.select().from(callSessions).where(eq(callSessions.id, a.callSessionId));
  // Call result not in the CRM yet → try again once Markus approved it (sweep).
  if (!call?.crmPhonecallId) return { status: 'skipped' };
  // Proposals relative to the result Markus actually approved (not the state when Vera finished).
  const draft = (await refreshDraft(deps, a, call)) ?? (await deps.db.select().from(changeSets).where(eq(changeSets.id, a.changeSetId)))[0];
  if (!draft) return { status: 'skipped' };
  const upcoming = await deps.db
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.leadId, a.leadId), gt(bookings.startAt, deps.now()), inArray(bookings.status, ['booked', 'rescheduled'])));

  const reason = manualReason({
    analysis: a.result as CallAnalysis,
    callResultGroup: call.resultGroup,
    operations: draft.operations,
    leadCreates: draft.leadCreates.length,
    hasUpcomingBooking: upcoming.length > 0,
  });
  if (reason) {
    await mark(deps, analysisId, 'manual', reason);
    return { status: 'manual', reason };
  }

  const auth = await veraAuth(deps, a.ownerUserId);
  if (!auth) {
    await mark(deps, analysisId, 'manual', 'Benutzer nicht gefunden');
    return { status: 'manual', reason: 'Benutzer nicht gefunden' };
  }
  try {
    const res = await approveAnalysis(deps, auth, analysisId, {
      acceptOpIds: draft.operations.map((op) => op.id),
      acceptLeadCreate: false,
      applyPreparation: false,
    });
    if (res.status === 'conflict') {
      await mark(deps, analysisId, 'manual', 'Im CRM wurde inzwischen etwas geändert');
      return { status: 'manual', reason: 'Im CRM wurde inzwischen etwas geändert' };
    }
    await mark(deps, analysisId, 'applied', null);
    deps.log.info({ analysisId }, 'call analysis applied automatically');
    return { status: 'applied' };
  } catch (err) {
    const message = err instanceof Error && err.message.length < 200 ? err.message : 'Ergänzen hat nicht geklappt';
    deps.log.warn({ analysisId, err: { message } }, 'automatic analysis apply failed');
    await mark(deps, analysisId, 'manual', message);
    return { status: 'manual', reason: message };
  }
}

/** Recurring sweep: ready analyses not decided yet whose call result is in the CRM (Markus approved after Vera finished). */
export async function sweepAutoApply(deps: AiDeps): Promise<number> {
  if (!(await getSetting(deps.db, 'ai.autoApplyAnalysis'))) return 0;
  const rows = await deps.db
    .select({ id: analyses.id })
    .from(analyses)
    .innerJoin(callSessions, eq(callSessions.id, analyses.callSessionId))
    .where(and(eq(analyses.kind, 'call'), eq(analyses.status, 'ready'), isNull(analyses.autoApply), isNotNull(callSessions.crmPhonecallId)))
    .limit(50);
  let applied = 0;
  for (const r of rows) if ((await tryAutoApply(deps, r.id)).status === 'applied') applied++;
  return applied;
}
