# Impossible travel and failed login extension for an ActiveGate

> **Status.** On 29 December 2026, version 0.5.0 ran on an ActiveGate 1.351 connected to Dynatrace SaaS. It found a real test trip and real failed logins, and sent the problems, log records and metrics. Version 1.0.0 reads large environments much faster and has passed local tests, load tests and a security scan. The extension has not run on Dynatrace Managed yet.

This extension finds impossible travel and repeated failed logins without AppEngine or Grail, so it also suits Dynatrace Managed. It runs on an Environment ActiveGate, reads finished RUM Classic sessions with USQL every 5 minutes by default, and applies the same travel rules and scores as the app. The two detectors work independently, and each can be switched off. See the [plan for Managed](../docs/managed-plan.md) for the wider design.

| It sends | When | What it holds |
|---|---|---|
| A log record with `log.source="impossible-travel"` | Once for each new case, or again if its risk rises | User, application, risk and reasons, and for each side the place, coordinates, times, browser, system, provider and IP address, as `travel.*` attributes |
| A problem (alert) | Once for each trip whose risk score reaches the limit, 60 by default. See the settings below | The same attributes and a readable description |
| A log record with `log.source="failed-logins"` | Once for each user or device over the limit, and again when the attempts double | User, anonymous ID, attempts, application, login page, location, provider, IP address, browser, system and session, as `login.*` attributes |
| A problem for repeated failed logins | The same. See the settings below | The same attributes and a readable description with up to 5 sessions |
| Metrics | Every scan | See below |

| Metric `custom.impossible_travel.…` | Meaning | Dimensions |
|---|---|---|
| `cases` | Cases now in memory | `band` |
| `new_cases.count` | Cases found in this run | `band` |
| `case.risk`, `case.distance_km`, `case.gap_minutes` | Details of the 100 riskiest cases | `case`, `user`, `from`, `to`, `to_country`, `application`, `rule` |
| `sessions` | Sessions now in memory | `state`: `with_user`, `without_user` or `without_known_city` |
| `failed_logins.cases` | Users and devices now over the limit | `kind`: `user` or `device` |
| `failed_logins.new_cases.count` | Those found in this run | `kind` |
| `failed_logins.attempts` | All failed logins in memory | None |
| `failed_logins.case.attempts` | The 100 with the most attempts | `case`, `user`, `anonymous_id`, `place`, `country`, `client`, `network`, `application`, `kind` |

Custom metrics count towards the licence. Sixteen values are sent on every scan, three more for each trip and one more for each case of failed logins, until the case leaves the memory after 24 hours.

User IDs are written in full, so everyone who can read these problems, logs and metrics can see them, and so can every notification or workflow that the problem starts. Turn off **Show full user IDs** to write only the first letter. The anonymous ID, which Dynatrace gives a browser or app as `internalUserId`, is always written for failed logins.

It uses RUM Classic, USQL, custom metrics, events and Log Monitoring Classic, and works with classic licensing. It needs no Grail, DQL, AppEngine or Dynatrace Platform Subscription. Custom metrics and log records consume Davis data units.

## Scan and alert settings

| Setting | Choices | Default |
|---|---|---|
| Scan interval | 5, 15, 30 or 60 minutes. A longer interval misses nothing, but reports later | 5 minutes |
| Impossible travel: detector | On or off | On |
| Impossible travel: alerts | Once for each trip, and again only if its risk rises. On every scan. Off, which opens no problems. Logs and metrics are always sent | Once for each trip |
| Impossible travel: alert from this risk score | 0 to 100 | 60 |
| Failed logins: detector | On or off | On |
| Failed logins: attempts | 2 to 1,000, within the hours to remember | 5 |
| Failed logins: alerts | Once for each user or device, and again when the attempts double. On every scan. Off | Once |
| Failed logins: Login Keyword | Part of the login page address. See below | Common names |
| Failed logins: Failed Login Keyword | Part of the address after a failed login. See below | Common words |

A repeated alert keeps the same problem open while the trip is remembered. It normally does not open a new problem each time. One scan opens or repeats at most 100 problems of each kind, the riskiest first, and the rest follow in the next scans. Each case is logged once, whatever these settings say.

## Failed logins

RUM has no event for a failed login, so the extension watches the login page. A page load counts as a failed login when:

- the login page has fail, error, invalid, denied or incorrect after the `?` in its address, such as `/login?failed`, or
- the login page comes back right after itself, as it does when a rejected form returns to the same page.

If a session has at least as many loads with an error in the address as repeated ones, only those with an error count.

**Login Keyword.** Without it, addresses with login, logon, log-in, signin, sign-in or sign_in are login pages. If the login page has another address, enter a part of it, such as `/account/enter`. The query then uses `targetUrl LIKE "%/account/enter%"`, so upper and lower case must match. Separate several keywords with commas.

**Failed Login Keyword.** If a failed login leads to an address of its own, enter a part that appears only then, such as `status=2` or `/access-refused`. Then nothing else counts as a failed login. If only values after an `=` differ, check that **Mask personal data in URIs** is off, because it hides them.

To see the addresses, run this in **Query user sessions** after a failed login, once the session has closed:

```sql
SELECT startTime, type, targetUrl FROM useraction WHERE type = "Load" ORDER BY startTime DESC LIMIT 50
```

The attempts belong to the user who signs in during the same session. If nobody does, they are counted for the anonymous ID of the device, because RUM does not know which name was tried. The problem then lists other users who signed in on that device. A failed login in the hour before the second session of a trip, or inside that session, adds 5 to the risk of the trip.

## What you need

- An **Environment ActiveGate**, version 1.333 or newer, in an [ActiveGate group](https://docs.dynatrace.com/latest/ingest/dynatrace-activegate/activegate-group). It must be able to reach the environment address on HTTPS.
- An **access token** with the scope `DTAQLAccess`. It can read every user session, so use it for nothing else.
- RUM with a user ID for each session. On SaaS, the new RUM can stay on, because RUM Classic [keeps running beside it](https://docs.dynatrace.com/latest/best-practices/upgrade-digital-experience-monitoring/upgrade-rum).

## Install

1. In Dynatrace, open the credential vault and add `root.pem` as a **public certificate** with the scope **Extension validation**.
2. Copy `root.pem` to every ActiveGate in the group. The user that runs the ActiveGate must be able to read it (`dtuserag` on Linux, `LOCAL_SERVICE` on Windows).
   - Linux: `/var/lib/dynatrace/remotepluginmodule/agent/conf/certificates/`
   - Windows: `%PROGRAMDATA%\dynatrace\remotepluginmodule\agent\conf\certificates`
3. Open **Extensions**, choose **Upload custom extension** and pick the zip file. Do not unpack it.
4. Add a monitoring configuration, choose the ActiveGate group, and enter the environment address and the token.

If the status says **checking signature failed**, `root.pem` is missing on the ActiveGate, or `dtuserag` cannot read it. Correct step 2 and restart the `extensionsmodule` service. Dynatrace then tries again by itself within a few minutes.

To update, upload the new zip and activate that version. The certificate stays as it is. In **Monitoring configurations**, choose **Update** to move a saved configuration to the new version. Open cases are then reported once more if the new version has new fields.

The status of the configuration shows how many sessions were read, how many have a user, and how many cases were found.

## Dashboard

[`dashboard/impossible-travel-managed.json`](dashboard/impossible-travel-managed.json) is a classic dashboard. In Dynatrace Managed, open **Dashboards**, choose **Import dashboard** and select the file. It does not work in the new Dashboards app of Dynatrace SaaS.

It shows trips and failed logins now and over time, tables by user and by anonymous ID, and three USQL tables. If you use a Login Keyword, also change `*ogin*` in the **Login page visits** tile to it. It needs only the metrics and RUM data, not Log Monitoring. The USQL tables always show full user IDs. To add a list of log records, add a **Log query table** tile with the query `log.source="impossible-travel"` or `log.source="failed-logins"`.

## Troubleshooting

Each scan writes diagnostics that say what was read, which sessions could not be used, and which pairs of sessions were or were not a trip, with the reason. Every line starts with `IMPOSSIBLE-TRAVEL-DIAGNOSTICS`. They are meant to be sent to whoever supports the extension.

**What they hold.** Counts, settings, versions, error codes, cities, times to the minute, paths of login pages without the part after the `?`, and for a traced user also the browser and system. **What they do not hold.** User IDs, device and session IDs, IP addresses, provider names, the environment address or the token. A user gets a code such as `user-1a2b3c4d`, which changes at every restart. Cities and times can still point to a person, so ask the customer before you take the file out.

**Get them from Dynatrace.** Set **Send diagnostics to Dynatrace** to On. After the next scan, open the log viewer, search for `log.source="impossible-travel-diagnostics"` and download the result. This needs Log Monitoring. Switch it off afterwards.

**Get them from the ActiveGate.** The lines are always in the extension's own log. On Linux:

```bash
sudo grep -rh IMPOSSIBLE-TRAVEL-DIAGNOSTICS /var/lib/dynatrace/remotepluginmodule/log/extensions/ > diagnostics.txt
```

If the extension does not start or writes nothing, use an [ActiveGate support archive](https://docs.dynatrace.com/latest/ingest/dynatrace-activegate/activegate-diagnostics) instead. That archive holds much more about the customer, so treat it as confidential.

**A trip is missing.** Enter the user in **User ID to trace**. After the next scan, the diagnostics list each finished session of that user and give the reason for each pair:

| Reason | Meaning |
|---|---|
| `slow_enough` | The trip is possible at the maximum speed in the settings |
| `too_near` | The places are closer than the minimum distance |
| `same_place` | Both sessions are in the same city |

Each session also says whether its city was found. If there is no session at all, it may still be open.

**A failed login is missing.** The `failed_logins` part of each scan lists the login pages that were found, without their query, and how many loads had an error in the address. If the list is empty, the Login Keyword does not match. `sessions_waiting` counts sessions that will be checked in the next scan.

## Speed

Load test of the package against a stand-in for USQL, with the default settings. The memory of an ActiveGate extension is limited to 500 MB by default.

| Sessions a day | USQL answers in | First scan | Later scans | Memory |
|---|---|---|---|---|
| 10,000 | 0.5 s | 5 s | 1 s | 91 MB |
| 100,000 | 0.5 s | 18 s | 2 s | 204 MB |
| 100,000 | 2 s | 52 s | 5 s | 191 MB |
| 250,000 | 0.5 s | 38 s | 9 s | 342 MB |

The first scan reads the last 24 hours, and later ones only what is new. Earlier history is read only for users and devices with a trip. The extension sends at most 6 USQL queries at the same time, and waits when Dynatrace answers that it is too busy. More **Hours of sessions to remember** need more time and memory.

## Security

- It only reads user sessions. The token needs one scope, is sent only over HTTPS, and is never sent on to another address or written to a log.
- Values from browsers and settings cannot change a query, a metric or the links in a problem.
- Two libraries are included: Dynatrace's own extension SDK and `certifi`. Neither had a known vulnerability on 29 December 2026.
- It keeps the codes and times of reported cases in a file that only its own user can read. It holds no names.

## Limits

- A case appears only after both sessions have closed, usually 30 minutes after the last click.
- It remembers reported cases in a file on the ActiveGate, without names. After a failover to another ActiveGate, cases of the last day can be reported again.
- An application that shows the login error without loading the page again gives RUM nothing to count.
- USQL cannot tell a reload from a form that came back, so someone who reloads the login page five times is reported, unless the address shows errors.
- Failed logins are counted per user and per device, not per IP address.
- Login logs and application scores are not included yet.
- A session has one location in RUM Classic, so a jump inside one session cannot be seen.

## Develop

A new setting must be optional (`"nullable": true`, without a default). Dynatrace leaves new settings empty when it updates a saved configuration, and refuses the update if one is required.

```bash
pip install -e '.[dev]'
python -m pytest tests                      # rules, reading, restarts and outages
dt-sdk gencerts -o ~/impossible-travel-keys # once. Keep the keys safe and out of the repository: customers trust only this certificate
./build.sh ~/impossible-travel-keys         # writes the signed package to dist/
```

The rules exist twice: in TypeScript for the app and in Python here. `npm test` in the main folder writes the app's results for 60 made-up scenarios to `tests/parity.json`, and the Python tests must reproduce them. After a change to the app's rules, run `npm test -- -u`, then correct the Python rules until their tests pass.
