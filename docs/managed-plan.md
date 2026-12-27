# Plan: impossible travel on Dynatrace Managed

> **Status: plan only.** Nothing here is built. The queries and API calls follow the Dynatrace Managed documentation of December 2026 and have not been run on a Managed cluster.

**Contents:** [Recommendation](#recommendation) · [How it works](#how-it-works-without-appengine) · [Results in Managed](#how-results-look-in-managed) · [What is kept](#what-is-kept-and-what-is-dropped) · [USQL queries](#usql-queries) · [Build steps](#build-steps) · [Limits](#limits-to-accept) · [What you need](#what-you-need) · [Open questions](#open-questions)

## Recommendation

Run the detection in a small service on your own server, next to the Managed cluster. It reads finished user sessions with USQL, applies the travel rules, and sends its findings back to Dynatrace. The same server hosts the case page with the globe.

USQL cannot do the detection alone. It [has no joins and cannot compare two fields][usql], so it cannot measure the distance or time between two sessions.

| Option | What you get | What you give up | Verdict |
|---|---|---|---|
| USQL dashboard only | A list of users seen in more than one country. No server needed | No distance, speed, score or alert, and frequent travellers look the same as attackers | Useful as a first look |
| **External service** | The scoring from the current app, alerts and a globe | One small server to run and secure | **Recommended** |
| Python extension on an ActiveGate | Dynatrace runs and schedules it | The rules must be rewritten in Python, and there is no case page or globe | Fallback if no server is allowed |

## How it works without AppEngine

```mermaid
flowchart TB
  subgraph M[Dynatrace Managed cluster]
    S[RUM Classic sessions<br/>finished sessions only]
    P[Problems<br/>one per high or critical case]
    B[Dashboard<br/>case table, risk and map]
  end
  subgraph V[Your server]
    C[Collector<br/>every 5 minutes] --> D[Detection and scoring<br/>same code as the current app]
    D --> G[Case page with globe<br/>behind company sign-in]
    D <--> L[(Local database<br/>history, cases, settings)]
  end
  S -- USQL API --> C
  D -- Events API --> P
  D -- Logs and Metrics APIs --> B
```

| Job | Current app | On Managed |
|---|---|---|
| Read sessions | DQL on Grail | [USQL table API](https://docs.dynatrace.com/managed/reference/api-environment-v1/rum/user-session-query-language-table-get), directly or through an ActiveGate |
| Run the rules | In the browser, when someone opens the app | In the service, every 5 minutes, so it works with nobody watching |
| Alert | Not built yet | The [Events API][events] sends a `CUSTOM_ALERT`, then the normal [problem notifications](https://docs.dynatrace.com/managed/operate/problem-notifications) take over |
| Show trends | App pages | A dashboard with [USQL tiles][tiles], plus logs and metrics sent by the service |
| Show the globe | App page | The service's own web page, linked from the dashboard and from each problem |
| Keep settings and verdicts | App settings and app state | A settings file and a local database |

The rules can be reused as they are. The current detection code was run in plain Node.js over six invented sessions laid out like a USQL answer. It found both planted trips and ignored a normal one.

## How results look in Managed

The service writes each case to Managed once as a log record, and a Managed dashboard reads it. People who only need the overview never have to leave Dynatrace.

![Mock-up of a Managed dashboard with case counts, a trip map, risk by application, a case table and two USQL tables](images/managed-dashboard.png)

This is a mock-up with invented data. The coloured tags show the source of each tile and are not part of the dashboard.

| Sent by the service | Through | Shown in Managed as |
|---|---|---|
| One record per case, all risk levels | [Logs API](https://docs.dynatrace.com/managed/reference/api-environment-v2/logs/logs-ingest-post) | The case table, in a [log query table tile][tiles] |
| High and critical cases | [Events API][events] | A problem, with email, chat or webhook notification |
| Case counts per level and risk per application | [Metrics API](https://docs.dynatrace.com/managed/reference/api-environment-v2/metrics/metrics-ingest-post) | Number and bar tiles |
| A picture of the trips | Image address on the service | An image tile. It updates only when the dashboard is refreshed by hand |

A log record for one case:

```json
{
  "timestamp": "2026-12-27T08:51:00Z",
  "status": "error",
  "content": "Impossible travel: Sydney to Frankfurt, 16483 km in 95 min",
  "log.source": "impossible-travel",
  "travel.case_id": "1tzgv3maaog",
  "travel.risk": "85",
  "travel.band": "critical",
  "travel.rule": "account",
  "travel.user": "j***@example.com",
  "travel.application": "Retail Banking Web"
}
```

- **Search:** the case table filters on `log.source="impossible-travel"`. The `travel.` fields probably have to be registered as custom attributes before they can be searched. This is to be confirmed on the cluster.
- **Alerts from the log instead:** a [log event rule](https://docs.dynatrace.com/managed/observe/log-monitoring-classic/analyze-log-data/log-events) can open the problem when a critical record arrives. Use either this or the Events API, because both together would raise two problems per case.
- **Size:** Managed keeps [250 bytes per attribute and 50 attributes per record](https://docs.dynatrace.com/managed/ingest/log-monitoring-classic/log-monitoring-limits), which is enough for a case.
- **Names:** anyone who can read logs can read these records, so the user is masked. The full name stays on the case page.
- **No Log Monitoring on the cluster:** problems and number tiles still work, and the case table is only on the service's page.

## What is kept and what is dropped

Account travel, the main rule, carries over in full. The session rule does not, because a RUM Classic session has only one location.

| Feature | On Managed | Reason |
|---|---|---|
| Account travel: one user, two distant places | Kept | Uses `userId`, `city` and the session times |
| Device jump: one browser, two distant places | Kept | Uses `internalUserId`. On web this needs [persistent cookies](https://docs.dynatrace.com/managed/administer/data-privacy/rum-cookies-and-web-storage) |
| Unidentified sessions in their own list | Kept | Sessions where `userId` is empty |
| Risk, confidence and application scores | Kept | Same code and weights |
| New country or provider, known VPN exits | Kept | History starts from stored sessions, [35 days by default](https://docs.dynatrace.com/managed/administer/data-privacy/data-retention-periods) |
| Failed logins | Partly | Works where a failed login shows in the page address or reloads the login page |
| Exit shared by many users | Partly | Managed [masks the last part of IP addresses](https://docs.dynatrace.com/managed/observe/digital-experience/rum-concepts/detection-of-ip-addresses-locations-and-user-agents) by default, so neighbours look like one address |
| Session jump: one session, two places | Dropped | One city, region and country per session |
| Login and transaction logs | Left for later | Needs a separate reader for Managed logs |

USQL returns no coordinates, for web or mobile. The [city list](../README.md#city-list) already in the current app turns the city into a map point, so there is nothing to upload.

## USQL queries

**1. Sessions for detection.** Runs every 5 minutes and looks back 2 hours. The API time window must start 8 hours back, because a session can last 6 hours and the default window is only 2.

```sql
SELECT userSessionId, partNumber, userId, internalUserId, startTime, endTime,
       country, region, city, isp, ip, browserFamily, osFamily, device,
       rootedOrJailbroken, useraction.application
FROM usersession
WHERE userType = "REAL_USER"
  AND endTime BETWEEN $NOW - DURATION("2h") AND $NOW
LIMIT 5000
```

**2. Login page visits.** The service puts them in order and counts repeats and error addresses. The page address is set per application.

```sql
SELECT usersession.userSessionId, usersession.userId, usersession.internalUserId,
       application, startTime, name, targetUrl
FROM useraction
WHERE usersession.userType = "REAL_USER"
  AND targetUrl LIKE "*/login*"
LIMIT 5000
```

**3. Share of sessions with a user ID, per application.** Feeds the application score and shows where identification is missing.

```sql
SELECT useraction.application, COUNT(*), COUNT(userId), COUNT(DISTINCT userId)
FROM usersession
WHERE userType = "REAL_USER"
GROUP BY useraction.application
```

**4. First look, for a dashboard tile.** Users seen in more than one country. It works without the service, and shows full user IDs.

```sql
SELECT userId, COUNT(DISTINCT country) FILTER > 1, COUNT(*)
FROM usersession
WHERE userType = "REAL_USER" AND userId IS NOT NULL
GROUP BY userId
LIMIT 100
```

The service must not use query 4 to choose whom to check. Distinct counts are approximate and [an aggregation returns at most 1,000 values][usql], so users would be missed on a busy system.

## Build steps

Each step is usable on its own.

1. **Check the data.** Run the four queries on the cluster and add query 4 to a dashboard. Done when sessions show a user, a city and a device ID.
2. **Detect.** Build the collector and connect the existing rules. Done when two test logins through VPN exits in different countries produce one case.
3. **Alert.** Send high and critical cases as problems, every case as a log record, and risk per application as metrics. Then build the Managed dashboard. Done when a test case reaches the chosen channel once, without repeats.
4. **Show.** Add the case page with the globe, the score breakdown and a USQL tab for each widget. Done when a problem links to its case.
5. **Extend.** Add login logs if the cluster stores them. Done when a failed login in a log raises the score of a case.

The service would be Node.js in a container with a small SQLite database, in a `managed/` folder of this repository. Both versions would then share one set of rules and tests.

## Limits to accept

- **Alerts come late.** USQL sees only finished sessions, and a web session ends [after 30 minutes without activity, when the browser closes, or after 6 hours](https://docs.dynatrace.com/managed/observe/digital-experience/rum-concepts/user-session). Expect a case about 35 to 45 minutes after the last click, which is an estimate. If the user stays active, it can take hours.
- **It detects and does not block.** Blocking a login stays with the identity provider.
- **A query returns at most 5,000 rows.** The service counts first and splits the time window until each part fits. It also splits when the answer's `extrapolationLevel` is above 1, because Dynatrace then used only a sample.
- **Problems must be recent.** The Events API refuses a problem that started more than 6 hours ago. The service sends the current time as the start and puts the real session times in the details.
- **Metrics can cost money.** Sending custom metrics [counts towards the licence](https://docs.dynatrace.com/managed/reference/api-basics/access-limit), so the service sends totals per application and never one metric per user.

## What you need

- User tagging turned on for each application, by [`identifyUser` or a user tag rule](https://docs.dynatrace.com/managed/observe/web-applications/configure/identify-individual-users-for-session-analysis).
- One small server or container host that can reach the cluster or an ActiveGate on port 9999.
- An API token with `DTAQLAccess`, `events.ingest`, `logs.ingest` and `metrics.ingest`. It can read every user session, so keep it in a secret store.
- [Locations for internal IP ranges](https://docs.dynatrace.com/managed/observe/web-applications/configure/map-internal-ip-addresses-to-locations-web), if staff connect from private addresses.
- Agreement from your privacy team. Problems and notifications show a case number and not the user's name.

## Open questions

1. Which Managed cluster can be used for testing, and which version does it run?
2. May the service run on its own server, or must it live on an ActiveGate?
3. Is a delay of about 45 minutes acceptable for the first release?
4. How many user sessions a day does the cluster record?
5. Is Log Monitoring turned on? The case table on the dashboard needs it.

[usql]: https://docs.dynatrace.com/managed/observe/digital-experience/session-segmentation/custom-queries-segmentation-and-aggregation-of-session-data
[events]: https://docs.dynatrace.com/managed/reference/api-environment-v2/events/events-ingest-post
[tiles]: https://docs.dynatrace.com/managed/observe/dashboards/concepts-and-reference/available-tiles
