# Sales-Portal in Docker

Ein Image für App und Worker, dazu Postgres 16. Für den ersten Test reicht **eine** Entra-App («Sales-Portal Dev»)
mit **einem** Zertifikat:

| Teil | Wie |
|---|---|
| Microsoft-Anmeldung (SSO) | Entra-App, Redirect-URI + delegierte Berechtigungen |
| CRM als angemeldete Person | Entra-App, Dynamics CRM `user_impersonation` – Änderungen stehen unter dem eigenen Namen |
| CRM im Hintergrund (nächtlicher Abgleich «Letzter Kontakt») | Entra-App als Anwendungsbenutzer in Dataverse |
| Anrufen | Teams-Link mit der Nummer, keine Entra-Berechtigung |
| Kalender, Mail, KI, Vera | im ersten Test simuliert |

## 1. Einmalig in Entra (App «Sales-Portal Dev»)

Wie [TESTEN-LOKAL.md](TESTEN-LOKAL.md) Stufe 2 und 3, zusätzlich diese **Redirect-URI** (Plattform *Web*):

```
http://localhost:3000/api/auth/callback
```

Entra erlaubt `http` nur für `localhost`. Auf einem Server: `https://<portal-adresse>/api/auth/callback`.

## 2. Lokal starten (dieser PC)

```powershell
node scripts/docker-secrets.mjs
```

Legt in `secrets/` (nicht im Git) Session-Schlüssel, Token-Schlüssel und DB-Passwort an. Bestehende Dateien bleiben.
`anthropic_api_key.txt` und `vera_api_key.txt` sind leer, bis die Schlüssel da sind.

`.env.docker` anlegen (Vorlage `.env.docker.example`, wird nicht committet) und ausfüllen:

- `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID` (Entra → App-Registrierungen → Sales-Portal Dev → Übersicht)
- `ENTRA_CLIENT_CERT_PATH`, `ENTRA_CLIENT_KEY_PATH`: `cert.pem` / `key.pem`, ausserhalb des Projekts
- `DATAVERSE_URL`: zuerst die Sandbox
- `BOOTSTRAP_ADMIN_EMAILS`: dein Anmeldename, wird beim ersten Login Admin

```powershell
docker compose --env-file .env.docker up -d --build
```

Dann `http://localhost:3000` öffnen → «Mit Microsoft anmelden».

Port 3000 ist auch der Port von `npm run dev`. Nicht beides gleichzeitig starten, oder in `.env.docker` `APP_PORT` und
`PUBLIC_URL` anpassen (dann auch die Redirect-URI in Entra).

| Befehl | Zweck |
|---|---|
| `docker compose --env-file .env.docker ps` | Status (app, worker, db sollen «healthy» sein) |
| `docker compose --env-file .env.docker logs -f app worker` | Protokoll |
| `docker compose --env-file .env.docker down` | stoppen (Daten bleiben im Volume) |
| `docker compose --env-file .env.docker up -d --build` | nach Code-Änderungen neu bauen und starten |
| `docker compose --env-file .env.docker down -v` | stoppen **und Datenbank löschen** (Portal-Daten, nicht das CRM) |

## 3. Was der Docker-Betrieb anders macht als `npm run dev`

- Produktionsmodus: Der Server startet nur mit sicherer Konfiguration und meldet sonst, was fehlt (`docker compose logs app`).
- Postgres statt PGlite; Migrationen laufen beim Start.
- Der Worker ist ein eigener Container (Hintergrundjobs, nächtlicher Abgleich ab 02:00).
- Dev-Login gibt es nicht, nur «Mit Microsoft anmelden».
- `http` ist nur für `localhost` erlaubt, sonst verlangt der Server `https`.
- Simulierte Adapter (Kalender, Mail, KI, Vera) brauchen `ALLOW_MOCK_IN_PRODUCTION=true` (steht in der Vorlage).

## 4. Später auf einem Server

- Eigene Entra-App «Sales-Portal Prod» mit eigenem Zertifikat (Tests berühren nie den Prod-Zugang).
- TLS-Reverse-Proxy (z. B. Caddy, nginx) vor Port 3000; `PUBLIC_URL=https://…`;
  `TRUST_PROXY` = Adresse des Proxy aus Sicht des Containers (`docker network inspect kls-sales-portal_internal` → Gateway).
- Port bleibt an `127.0.0.1` gebunden (`APP_BIND`), Zugang nur intern/VPN.
- `secrets/` und die Zertifikatsdateien nur für den Betriebsbenutzer lesbar; der Container-Benutzer (`node`, uid 1000)
  muss sie lesen können.
- Kalender und Mail live: Graph `Calendars.ReadWrite.Shared`, `Mail.Send`, `MAIL_TEST_RECIPIENT` ausserhalb Prod.
- Claude: Schlüssel in `secrets/anthropic_api_key.txt`, `AI_ADAPTER=live`.
- Vera: Schlüssel in `secrets/vera_api_key.txt`, `VERA_API_URL`, `TRANSCRIPT_ADAPTER=live`.
