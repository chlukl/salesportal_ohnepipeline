/**
 * Admin › «Letzter Kontakt» (INTENT V2.5): status of the nightly sync, «Abgleich jetzt», runs and protocol.
 * The field `kls_letzter_kontakt` is written only by the portal: with the CRM push and in the nightly delta.
 * No backfill (decision Lukas 01.12.2026): it fills up from the start point on.
 */
import { formatZurich, type LastContactRun, type LastContactStatus, type RealContactKind } from '@sales-portal/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useNavigate } from 'react-router';
import { api, errorMessage } from '@/app/api';
import { toast } from '@/app/toast';
import { Badge, Button, Card, CardBody, CardHeader, EmptyState, SkeletonText, Table, TBody, TD, TH, THead, TR, type BadgeTone } from '@/components/ui';

const KIND: Record<RealContactKind, string> = { call: 'Anruf', email: 'Mail', appointment: 'Termin', note: 'Notiz' };
const STATUS: Record<LastContactRun['status'], { tone: BadgeTone; label: string }> = {
  running: { tone: 'info', label: 'läuft' },
  done: { tone: 'success', label: 'fertig' },
  failed: { tone: 'danger', label: 'fehlgeschlagen' },
};

const date = (iso: string | null | undefined) => (iso ? formatZurich(iso, 'dd.MM.yyyy HH:mm') : '–');

export function LastContactTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const status = useQuery({
    queryKey: ['admin', 'last-contact'],
    queryFn: () => api.get<LastContactStatus>('/api/last-contact/status'),
    refetchInterval: (q) => (q.state.data?.runs.some((r) => r.status === 'running') ? 3000 : false),
  });
  const now = useMutation({
    mutationFn: () => api.post<LastContactRun>('/api/last-contact/runs', {}),
    onSuccess: (run) => {
      toast.success(run.mode === 'start' ? 'Startpunkt gesetzt' : 'Abgleich gestartet');
      void qc.invalidateQueries({ queryKey: ['admin', 'last-contact'] });
    },
    onError: (err) => toast.error('Nicht gestartet', { description: errorMessage(err), duration: 10_000 }),
  });

  if (status.isLoading || !status.data) return <SkeletonText lines={8} />;
  const s = status.data;
  const running = s.runs.some((r) => r.status === 'running');

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title="Letzter Kontakt im CRM"
          description="Das Feld «Letzter Kontakt» setzt nur das Portal: sofort beim CRM-Push (Anruf mit Ergebnis, gesendete Mail) und jede Nacht ab 02:00 für Kontakte ausserhalb des Portals (Outlook-Mails, Antworten von Kunden, Termine, Notizen). Nur vorwärts, ohne Notiz, jeder Wert im Protokoll. Ältere Kontakte werden nicht nachgetragen – das Feld füllt sich ab dem Startpunkt."
          actions={
            <Button icon={RefreshCw} disabled={running} loading={now.isPending} onClick={() => now.mutate()}>
              Abgleich jetzt
            </Button>
          }
        />
        <CardBody className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-fg-muted">Nächtlicher Abgleich:</span>
          {s.startedAt ? <Badge tone="success">aktiv seit {date(s.startedAt)}</Badge> : <Badge tone="warning">startet mit dem nächsten Hintergrundlauf</Badge>}
          <span className="text-fg-muted">· Umgebung</span>
          <Badge tone={s.environment === 'Prod' ? 'danger' : s.environment === 'Sandbox' ? 'warning' : 'info'}>{s.environment}</Badge>
        </CardBody>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="Läufe" />
        {s.runs.length === 0 ? (
          <EmptyState compact title="Noch kein Lauf" />
        ) : (
          <Table dense>
            <THead>
              <tr>
                <TH>Lauf</TH>
                <TH>Start</TH>
                <TH>Status</TH>
                <TH align="right">Aktivitäten</TH>
                <TH align="right">Leads</TH>
                <TH align="right">gesetzt</TH>
                <TH align="right">CRM jünger</TH>
                <TH align="right">Fehler</TH>
              </tr>
            </THead>
            <TBody>
              {s.runs.map((r) => (
                <TR key={r.id}>
                  <TD className="font-medium" title={r.error ?? undefined}>
                    {r.mode === 'start' ? 'Startpunkt (nichts nachgetragen)' : `Abgleich seit ${date(r.since)}`}
                  </TD>
                  <TD>{date(r.startedAt)}</TD>
                  <TD>
                    <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
                  </TD>
                  <TD align="right">{r.mode === 'start' ? '–' : (r.stats?.activities ?? '–')}</TD>
                  <TD align="right">{r.mode === 'start' ? '–' : (r.stats?.leads ?? '–')}</TD>
                  <TD align="right">{r.mode === 'start' ? '–' : (r.stats?.written ?? '–')}</TD>
                  <TD align="right">{r.mode === 'start' ? '–' : (r.stats?.keptNewer ?? '–')}</TD>
                  <TD align="right">{r.mode === 'start' ? '–' : (r.stats?.errors ?? '–')}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="Protokoll" description="Jeder vom Abgleich geschriebene Wert: Lead, alt → neu, Quelle. Werte aus dem CRM-Push stehen im allgemeinen Protokoll." />
        {s.log.length === 0 ? (
          <EmptyState compact title="Noch nichts geschrieben" />
        ) : (
          <Table dense>
            <THead>
              <tr>
                <TH>Zeitpunkt</TH>
                <TH>Lead</TH>
                <TH>alt</TH>
                <TH>neu</TH>
                <TH>Quelle</TH>
              </tr>
            </THead>
            <TBody>
              {s.log.map((l) => (
                <TR key={l.id} interactive onClick={() => navigate(`/lead/${l.leadId}`)}>
                  <TD>{date(l.at)}</TD>
                  <TD className="font-mono text-xs">{l.leadId.slice(0, 8)}</TD>
                  <TD className="text-fg-muted">{date(l.oldValue)}</TD>
                  <TD>{date(l.newValue)}</TD>
                  <TD className="text-fg-muted">
                    {KIND[l.activityKind]} <span className="font-mono text-xs text-fg-subtle">{l.activityId.slice(0, 8)}</span>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </div>
  );
}
