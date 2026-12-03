/**
 * Login (split screen, always dark): brand side with the «sales.» wordmark and a rotating example of what the portal
 * does; sign-in side with a time-of-day greeting and «Mit Microsoft anmelden» (Entra SSO). In dev mode the sign-in side
 * lists the seeded demo users instead.
 */
import { formatZurich, ROLE_LABELS, type AuthConfigResponse, type DevUser } from '@sales-portal/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { cn } from '@/components/ui';
import { api, errorMessage } from './api';
import { ME_QUERY_KEY } from './auth';
import { toast } from './toast';

const ROLE_HINT: Record<string, string> = {
  admin: 'Alle Rollen, Admin und «Ansicht als»',
  coldcaller: 'Anrufliste, Anruf, Ergebnis, Termin',
  sales: 'Termine, Briefings, Dashboard',
  ai_specialist: 'Erstgespräche, Briefings, Dashboard',
};

/** Examples on the brand side (rotate every few seconds; static with reduced motion). */
const EXAMPLES = [
  { time: '09:31', company: 'Example AG', grade: 'B', title: 'Rückruf nächste Woche vereinbart.', detail: 'Telefonaktivität abgeschlossen, Aufgabe erstellt.' },
  { time: '10:48', company: 'Muster Treuhand AG', grade: 'A', title: 'Erstgespräch am Dienstag, 14:00 gebucht.', detail: 'Termin im Kalender, Briefing für Sales folgt.' },
  { time: '14:05', company: 'Beispiel Bau GmbH', grade: 'C', title: 'Unterlagen per Mail gewünscht.', detail: 'Use-Case-Mail gesendet, Nachfassen in 3 Tagen.' },
];

function safeReturnTo(value: string | null): string {
  return value && value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/login') ? value : '/';
}

function greeting(now: Date): string {
  const h = Number(formatZurich(now, 'H'));
  if (h >= 5 && h < 11) return 'Guten Morgen';
  if (h >= 11 && h < 18) return 'Guten Tag';
  return 'Guten Abend';
}

function useRotation(length: number, ms: number): number {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const t = window.setInterval(() => setI((x) => (x + 1) % length), ms);
    return () => window.clearInterval(t);
  }, [length, ms]);
  return i;
}

/** Microsoft logo (four squares). */
function MicrosoftLogo() {
  return (
    <svg viewBox="0 0 21 21" className="size-[18px]" aria-hidden>
      <rect x="1" y="1" width="9" height="9" fill="#f25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
      <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
      <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
    </svg>
  );
}

const ENV_STYLE: Record<string, string> = {
  Prod: 'border-red-400/40 text-red-300',
  Sandbox: 'border-amber-400/40 text-amber-300',
  Demo: 'border-sky-400/40 text-sky-300',
};

export function LoginPage() {
  const [params] = useSearchParams();
  const returnTo = safeReturnTo(params.get('returnTo'));
  const error = params.get('fehler');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const example = EXAMPLES[useRotation(EXAMPLES.length, 4500)];

  const config = useQuery({ queryKey: ['auth-config'], queryFn: () => api.get<AuthConfigResponse>('/api/auth/config') });
  const devUsers = useQuery({
    queryKey: ['dev-users'],
    queryFn: () => api.get<DevUser[]>('/api/auth/dev-users'),
    enabled: config.data?.authMode === 'dev',
  });

  const loginAs = async (user: DevUser) => {
    setPending(user.id);
    try {
      await api.post('/api/auth/dev-login', { userId: user.id });
      await queryClient.resetQueries({ queryKey: ME_QUERY_KEY });
      navigate(returnTo, { replace: true });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setPending(null);
    }
  };

  const order = ['coldcaller', 'sales', 'ai_specialist', 'admin'];
  const users = [...(devUsers.data ?? [])].sort(
    (a, b) => Math.min(...a.roles.map((r) => order.indexOf(r)), 9) - Math.min(...b.roles.map((r) => order.indexOf(r)), 9) || a.roles.length - b.roles.length,
  );
  const env = config.data?.environmentLabel;

  return (
    <div className="relative min-h-full overflow-hidden bg-[#111214] text-[#f2f2f3] [color-scheme:dark]">
      {/* Brand surface: lighter grey, cut diagonally (desktop); full width on top on small screens. */}
      <div
        aria-hidden
        className="absolute inset-0 hidden bg-[#323336] lg:block"
        style={{ clipPath: 'polygon(0 0, 78% 0, 29% 100%, 0 100%)' }}
      />
      {/* Fine dot grid on the sign-in side. */}
      <div
        aria-hidden
        className="absolute inset-0 opacity-[0.35]"
        style={{ backgroundImage: 'radial-gradient(rgba(255,255,255,0.09) 1px, transparent 1px)', backgroundSize: '22px 22px' }}
      />

      <div className="relative mx-auto grid min-h-screen max-w-[1600px] grid-cols-1 lg:grid-cols-[1fr_minmax(380px,520px)]">
        {/* ---------------------------------------------------------------- brand */}
        <section className="flex flex-col justify-between bg-[#323336] px-6 py-10 sm:px-12 lg:bg-transparent lg:py-14">
          <div />
          <div className="max-w-[520px]">
            <h1 className="flex items-end leading-none font-black tracking-[-0.06em] text-white select-none" aria-label="sales">
              <span className="text-[88px] sm:text-[128px] lg:text-[148px]">sales</span>
              <span aria-hidden className="mb-[0.45em] ml-1.5 inline-block size-5 rounded-full border-2 border-white/45 sm:size-7 lg:size-8" />
            </h1>
            <p className="mt-6 text-[11px] font-medium tracking-[0.22em] text-white/55 uppercase">Vom Lead zum Termin</p>
            <p className="mt-2 text-xl font-medium tracking-[-0.01em] text-white sm:text-[22px]">In einem Durchgang zum gebuchten Termin.</p>
            <p className="mt-5 text-[14px] leading-relaxed text-white/60">
              Listen bewerten, anrufen, Termin buchen und alles sauber ins CRM.
              <br />
              Für Coldcaller, Sales und Leitung.
            </p>

            <div className="mt-8 hidden max-w-[460px] rounded-xl border border-white/10 bg-[#1d1e20] px-5 py-4 shadow-[0_20px_50px_-20px_rgba(0,0,0,0.6)] sm:block" aria-hidden>
              <div key={example.company} className="animate-[kls-fade-up_400ms_ease-out] motion-reduce:animate-none">
                <div className="flex items-center gap-2.5 text-xs">
                  <span className="font-mono text-white/45">{example.time}</span>
                  <span className="font-semibold text-white">{example.company}</span>
                  <span className="rounded border border-white/25 px-1 text-[10px] leading-4 font-semibold text-white/75">{example.grade}</span>
                </div>
                <p className="mt-2.5 text-[17px] font-medium text-white">{example.title}</p>
                <p className="mt-7 text-xs text-white/50">{example.detail}</p>
              </div>
            </div>
          </div>
          <p className="mt-10 flex items-center gap-2 text-xs text-white/50">
            powered by
            {/* White logo on transparent background (1177 × 286). */}
            <img src="/kallysoft-logo.png" alt="kallysoft" width={1177} height={286} className="h-[22px] w-auto opacity-80" />
          </p>
        </section>

        {/* ---------------------------------------------------------------- sign-in */}
        <section className="flex items-center px-6 py-12 sm:px-12">
          <div className="w-full max-w-[360px]">
            <div className="mb-6 flex items-center justify-between">
              <span className="flex size-12 items-center justify-center rounded-full bg-gradient-to-br from-[#475adf] to-[#2a3596] text-[15px] font-bold tracking-[-0.02em] text-white shadow-lg">
                KS:
              </span>
              {env && (
                <span className={cn('rounded-full border px-2.5 py-0.5 text-[11px] font-medium', ENV_STYLE[env] ?? ENV_STYLE.Demo)}>{env}</span>
              )}
            </div>
            <h2 className="text-[28px] font-bold tracking-[-0.02em] text-white">{greeting(new Date())}</h2>

            {error && (
              <div role="alert" className="mt-4 rounded-lg border border-red-400/30 bg-red-500/10 px-3.5 py-2.5 text-[13px] text-red-200">
                {error === 'microsoft'
                  ? 'Microsoft-Anmeldung gerade nicht erreichbar. Bitte nochmals versuchen; falls es bleibt, beim Admin melden.'
                  : 'Die Anmeldung hat nicht geklappt. Bitte nochmals versuchen.'}
              </div>
            )}

            {config.isLoading && <div className="mt-6 h-11 animate-pulse rounded-lg bg-white/10" />}

            {config.data?.authMode === 'entra' && (
              <>
                <p className="mt-2 text-[14px] text-white/60">Melde dich mit deinem Microsoft-365-Konto an.</p>
                <button
                  type="button"
                  onClick={() => window.location.assign(`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`)}
                  className="mt-6 flex h-11 w-full items-center justify-center gap-3 rounded-lg bg-white text-[14px] font-semibold text-[#1b1b1b] shadow-sm transition hover:bg-[#ececec] focus-visible:ring-2 focus-visible:ring-[#475adf] focus-visible:ring-offset-2 focus-visible:ring-offset-[#111214] focus-visible:outline-none"
                >
                  <MicrosoftLogo />
                  Mit Microsoft anmelden
                </button>
                <p className="mt-4 text-[12px] text-white/45">Kein Zugang? Bitte beim Admin melden.</p>
              </>
            )}

            {config.data?.authMode === 'dev' && (
              <>
                <p className="mt-2 text-[14px] text-white/60">Als wer möchtest du arbeiten?</p>
                <ul className="mt-5 space-y-2">
                  {devUsers.isLoading && [0, 1, 2, 3].map((i) => <li key={i} className="h-[62px] animate-pulse rounded-lg bg-white/[0.06]" />)}
                  {users.map((u) => (
                    <li key={u.id}>
                      <button
                        type="button"
                        onClick={() => void loginAs(u)}
                        disabled={pending !== null}
                        className="group flex w-full items-center gap-3 rounded-lg border border-white/10 bg-white/[0.04] px-3.5 py-2.5 text-left transition hover:border-[#6b7cf0]/60 hover:bg-white/[0.07] focus-visible:ring-2 focus-visible:ring-[#475adf] focus-visible:outline-none disabled:opacity-60"
                      >
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-sm font-semibold text-white">{u.displayName.slice(0, 1)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="text-[14px] font-semibold text-white">{u.displayName}</span>
                            <span className="truncate text-[11px] text-white/45">{u.roles.map((r) => ROLE_LABELS[r]).join(' · ')}</span>
                          </span>
                          <span className="block truncate text-[12px] text-white/55">{u.roles.includes('admin') ? ROLE_HINT.admin : (ROLE_HINT[u.roles[0]] ?? '')}</span>
                        </span>
                        <ArrowRight className="size-4 shrink-0 text-white/35 transition group-hover:translate-x-0.5 group-hover:text-white" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="mt-4 flex items-center gap-1.5 text-[12px] text-white/45">
                  <ShieldCheck className="size-3.5" aria-hidden />
                  Entwicklungs-Login mit Demo-Daten – im Betrieb «Mit Microsoft anmelden».
                </p>
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
