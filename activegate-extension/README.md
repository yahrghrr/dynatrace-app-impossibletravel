# Impossible travel extension for an ActiveGate

> **Status: test version.** On 28 December 2026, version 0.2.0 ran on an ActiveGate 1.351 connected to Dynatrace SaaS. It found a real test trip and sent the problem, the log record and the metrics, and the dashboard showed them. Version 0.4 adds the scan and alert settings and the diagnostics, and has passed only local tests. The extension has not run on Dynatrace Managed or with many sessions yet.

This extension finds impossible travel without AppEngine or Grail, so it also suits Dynatrace Managed. It runs on an Environment ActiveGate, reads finished RUM Classic sessions with USQL every 5 minutes by default, and applies the same rules and scores as the app. See the [plan for Managed](../docs/managed-plan.md) for the wider design.

| It sends | When | What it holds |
|---|---|---|
| A log record with `log.source="impossible-travel"` | Once for each new case, or again if its risk rises | User, application, risk and reasons, and for each side the place, coordinates, times, browser, system, provider and IP address, as `travel.*` attributes |
| A problem (alert) | Once for each trip whose risk score reaches the limit, 60 by default. See the settings below | The same attributes and a readable description |
| Metrics | Every scan | See below |

| Metric `custom.impossible_travel.…` | Meaning | Dimensions |
|---|---|---|
| `cases` | Cases now in memory | `band` |
| `new_cases.count` | Cases found in this run | `band` |
| `case.risk`, `case.distance_km`, `case.gap_minutes` | Details of the 100 riskiest cases | `case`, `user`, `from`, `to`, `to_country`, `application`, `rule` |
| `sessions` | Sessions now in memory | `state`: `with_user`, `without_user` or `without_known_city` |

Custom metrics count towards the licence. Eleven values are sent on every scan, and three more for each case, until the case leaves the memory after 24 hours.

User IDs are written in full, so everyone who can read these problems, logs and metrics can see them, and so can every notification or workflow that the problem starts. Turn off **Show full user IDs** to write only the first letter.

## Scan and alert settings

| Setting | Choices | Default |
|---|---|---|
| Scan interval | 5, 15, 30 or 60 minutes. A longer interval misses nothing, but reports later | 5 minutes |
| Alerts | Once for each trip, and again only if its risk rises. On every scan. Off, which opens no problems. Logs and metrics are always sent | Once for each trip |
| Alert from this risk score | 0 to 100 | 60 |

A repeated alert keeps the same problem open while the trip is remembered. It normally does not open a new problem each time. The 100 riskiest trips are repeated. Each case is logged once, whatever these settings say.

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

It shows current and new trips, a table of trips by user, trips by destination country, and two USQL tables. It needs only the metrics and RUM data, not Log Monitoring. The USQL tables always show full user IDs. To add a list of log records, add a **Log query table** tile with the query `log.source="impossible-travel"`.

## Troubleshooting

Each scan writes diagnostics that say what was read, which sessions could not be used, and which pairs of sessions were or were not a trip, with the reason. Every line starts with `IMPOSSIBLE-TRAVEL-DIAGNOSTICS`. They are meant to be sent to whoever supports the extension.

**What they hold.** Counts, settings, versions, error codes, cities, times to the minute, and for a traced user also the browser and system. **What they do not hold.** User IDs, device and session IDs, IP addresses, provider names, the environment address or the token. A user gets a code such as `user-1a2b3c4d`, which changes at every restart. Cities and times can still point to a person, so ask the customer before you take the file out.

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

## Limits

- A case appears only after both sessions have closed, usually 30 minutes after the last click.
- It remembers reported cases in a file on the ActiveGate, without names. After a failover to another ActiveGate, cases of the last day can be reported again.
- Failed logins, login logs and application scores are not included yet.
- A session has one location in RUM Classic, so a jump inside one session cannot be seen.

## Develop

A new setting must be optional (`"nullable": true`, without a default). Dynatrace leaves new settings empty when it updates a saved configuration, and refuses the update if one is required.

```bash
pip install -e '.[dev]'
python -m pytest tests                      # rules, reading, restarts and outages
dt-sdk gencerts -o ~/impossible-travel-keys # once, and keep the keys out of the repository
./build.sh ~/impossible-travel-keys         # writes the signed package to dist/
```

The rules exist twice: in TypeScript for the app and in Python here. `npm test` in the main folder writes the app's results for 60 made-up scenarios to `tests/parity.json`, and the Python tests must reproduce them. After a change to the app's rules, run `npm test -- -u`, then correct the Python rules until their tests pass.
