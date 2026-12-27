# Impossible Travel for Dynatrace

A planned Dynatrace app that finds accounts used from two places too far apart for one person to travel between in the time available. It combines Real User Monitoring (RUM) with login and transaction logs, scores each case and each application, and shows how it reached every score.

> **Status: plan.** There is no app code yet. The pictures are mockups with invented data, and the queries have not been run against an environment.

![A rotating globe with user locations and suspicious trips drawn as arcs](docs/images/globe.gif)

**Contents:** [Requirements](#requirements) · [Use cases](#use-cases) · [Screens](#screens) · [Data types](#data-types) · [Detection](#detection) · [Scoring](#scoring) · [DQL tabs](#dql-tabs) · [Architecture](#architecture) · [Privacy and permissions](#privacy-and-permissions) · [Demo mode](#demo-mode) · [Build plan](#build-plan) · [Future releases](#future-releases) · [Open questions](#open-questions)

## Requirements

**RUM must know who the user is.** RUM does not collect login IDs by itself, so each application has to send one. Without it, the app cannot tell that two sessions belong to one account.

| Requirement | How | Without it |
|---|---|---|
| **User ID in RUM (required)** | After login, call `identifyUser` on web or its mobile equivalent, or fill `user.identifier` with an [OpenPipeline rule](https://docs.dynatrace.com/docs/observe/digital-experience/rum/concepts/data-model) | Sessions go to a separate [Unidentified](#sessions-without-a-user-id) section and are left out of application risk |
| Persistent RUM cookies on web (recommended) | Turn on [cookies for user tracking](https://docs.dynatrace.com/docs/observe/digital-experience/new-rum-experience/web-frontends/additional-configuration/data-privacy-web), if your privacy rules allow it. It is off by default | A browser gets a new device ID when it restarts, so the device rule finds much less |
| City lookup (required for web) | An admin uploads it once | Web sessions have no point on the globe |
| Log sources (optional) | Two queries per source | No failed logins, and activity outside your frontends is missed |

## Use cases

Impossible travel is the main detection. The other signals use the same data, and some of them add evidence to a travel case.

| Use case | Question it answers | RUM | Logs | Release |
|---|---|:-:|:-:|:-:|
| **Impossible travel** | Was one account active in two places that do not fit one traveller? | ✓ | ✓ | 1 |
| Repeated failed logins | Is someone guessing passwords for a user, or from one address? | | ✓ | 1, as evidence |
| Too many places in a day | Did an account appear in more cities or countries than is normal? | ✓ | ✓ | 2 |
| Backend activity without a frontend | Are there API calls with no matching RUM session, as a script would make? | ✓ | ✓ | 2 |
| Outdated app version | How many users run a version below the minimum you support? | ✓ | | 2 |
| Unusual transactions | Are there repeated transfers to one recipient, or to one on a watch list? | | ✓ | 3 |
| Staff activity out of hours | Did a staff account act outside its site's working hours? | ✓ | ✓ | 3 |
| Staff away from assigned site | Does the session location differ from the site the person works at? | ✓ | ✓ | 3 |

All limits are settings. Staff rules need a site list with each site's time zone, opening hours and exceptions such as weekend opening. They use the site's local time, and they must ignore scheduled batch jobs.

## Screens

### Overview

Every widget that shows data has a **View** and a **DQL** tab, described under [DQL tabs](#dql-tabs).

The globe turns slowly and shows where users are. Arcs are open cases, coloured by risk. Selecting an arc or a table row stops the globe and turns it to that trip.

![Overview with key figures, the globe, application risk and a list of cases](docs/images/overview.png)

### Case

The two points, labelled A and B, with the inputs and every part of the score.

![One case from Singapore to São Paulo with its score breakdown and evidence](docs/images/case.png)

### Unidentified

Sessions without a user ID, kept apart from the main results, with any device or session jumps found among them.

![Sessions without a user ID per application, and three jumps with no known user](docs/images/unidentified.png)

### Signals

The supporting use cases and the health of the data sources behind them.

![Eight risk signals and three data sources](docs/images/signals.png)

### Recommendations

Actions to take, ordered by risk. Some respond to a case, and others close a gap in the data.

![Six recommendations and the share of usable sessions per application](docs/images/recommendations.png)

### Data setup

Where an admin enters the queries for each log source. See [Log sources](#log-sources).

![Two DQL editors for log records and location, with a test result and preview](docs/images/setup.png)

### Technical design

The method, weights and data fields inside the app, so that a reviewer can check an assessment without reading code.

![The five detection steps, a worked example, weights and data sources](docs/images/technical.png)

## Data types

### What Dynatrace can provide

| Source | Used for | Location detail | Setup needed |
|---|---|---|---|
| `user.events`, mobile | Sightings | Coordinates where the app has location permission, otherwise a city from the IP address | Mobile RUM and user identification |
| `user.events`, web | Sightings | City, region and country names, **without coordinates** | Web RUM and user identification |
| `user.sessions` | The user behind each session | Country only | None beyond RUM |
| `logs`: logins | Sightings, failed logins | Whatever the log holds: coordinates, or a city and country | Log ingest and two queries in the app |
| `logs`: transactions | Sensitive actions, sightings | As for logins | Log ingest and two queries in the app. Keep payloads out unless they are needed |
| Lookup table of places | Turning a city name into a point | City centre | The app uploads it once |

### City lookup

The [field reference](https://docs.dynatrace.com/docs/semantic-dictionary/model/rum/user-events) lists latitude and longitude for mobile only, so web RUM gives a city, region and country by name. A [Grail lookup table](https://docs.dynatrace.com/docs/platform/grail/lookup-data) turns those names into a point:

- The table is `/lookups/impossible_travel/places`, with the columns `key`, `latitude` and `longitude`. An admin uploads it from the app during setup, and DQL joins it to RUM or log rows.
- It holds two kinds of key: `country|region|city`, and `country||city` for cities whose name is unique in their country. The first match wins.
- If a city name is ambiguous and its region does not match, the sighting gets **no point**. A guess could place a user in the wrong city and invent a trip.
- Lookup tables need a Dynatrace Platform Subscription, and reading them counts as query use.
- Unmatched places are listed in the app, so an admin can add them.
- The data will come from an open city list such as GeoNames, with its attribution. Its region names may not always match Dynatrace's, so the first build phase measures the match rate.

Demo mode uses its own small list and needs no upload.

### Log sources

Log formats differ, so the app does not guess. For each source an admin fills in two DQL fields:

| Field | Must return | May return |
|---|---|---|
| **1. Log records** | `time`, `user`, `join_key` | `result`, `app`, `ip` |
| **2. Location** | `join_key`, `country` as a two-letter code | `region`, `city`, `latitude`, `longitude` |

`join_key` links the two results. It can be a request ID when both come from the same log, or an IP address when the location is held elsewhere, such as in another log or a lookup table.

The app picks the best location each row has:

| The location query returns | Result |
|---|---|
| Latitude and longitude | Used as they are |
| City and country | Matched in the city lookup |
| Country only, or no row | Shown as context. The record can still add failed logins or a sensitive action, but opens no case |

Before saving, **Test both queries** checks the columns, shows joined sample rows, and reports how many records have a user, a location and a match in RUM. The app sets the time window and a read limit, so the queries should not set their own. Every run uses the permissions of the person or workflow that runs it.

Example queries for logins written as JSON: [log records](docs/queries/example-log-records.dql) and [location](docs/queries/example-log-location.dql). The app combines the two like this:

```text
<log records query>
| lookup [ <location query> ], sourceField: join_key, lookupField: join_key,
    fields: { country, region, city, latitude, longitude }
```

### Fields

| Purpose | RUM field | Log column |
|---|---|---|
| User | `user.identifier` (on the session) | `user` |
| Session or record | `dt.rum.session.id` | `join_key` |
| Device | `dt.rum.instance.id`, `device.model.identifier`, `os.name`, `browser.name` | None |
| Time | `start_time`, `end_time` | `time` |
| Place | `geo.city.name`, `geo.region.name`, `geo.country.iso_code` | `city`, `region`, `country` |
| Coordinates | `geo.location.latitude`, `geo.location.longitude` (mobile) | `latitude`, `longitude` |
| Network | `client.isp` | `ip` |
| Application | `frontend.name` | `app` |
| Outcome | `user_action.name` | `result` |
| Tampering | `device.is_rooted`, `browser.is_webdriver` | None |

`client.isp` and `browser.is_webdriver` are marked experimental in Dynatrace, so the app reads fields through one mapping layer.

### Internal model

Every source becomes a **sighting**: one user, in one place, for one stretch of time. Detection only sees sightings, so a new source needs an adapter and no change to the rules.

```ts
type LocationSource = 'gps' | 'log-coordinates' | 'city-lookup' | 'country';

interface Sighting {
  userKey: string | null;          // normalised identifier, used in memory only; null means unidentified
  identityMatch: 'same' | 'mapped' | 'device';
  source: 'rum-web' | 'rum-mobile' | 'log-login' | 'log-transaction';
  application: string;
  firstSeen: string;               // UTC
  lastSeen: string;                // UTC
  place: { city?: string; region?: string; country: string };
  coordinates?: { lat: number; lon: number; radiusKm: number; from: LocationSource };
  client: { instanceId?: string; os?: string; browser?: string; rooted?: boolean; automated?: boolean };
  network: { isp?: string; knownExit?: boolean };
  sessionId?: string;              // dt.rum.session.id
}

interface TravelCase {
  id: string;
  rule: 'session' | 'device' | 'account';
  identified: boolean;             // false puts the case in the Unidentified section
  from: Sighting;
  to: Sighting;
  distanceKm: number;
  minDistanceKm: number;           // after subtracting both error radii
  gapMinutes: number;              // last seen at A to first seen at B
  minSpeedKmh: number | null;      // null when the sightings overlap
  parts: { rule: string; points: number }[];
  risk: number;                    // 0 to 100
  confidence: number;              // 0 to 100
  status: 'open' | 'expected' | 'confirmed';
}

interface ApplicationScore {
  application: string;
  risk: number | null;             // null when there is too little data
  identifiedUsers: number;
  coverage: number;                // share of sessions with a user and a location
}
```

### Draft queries

The queries are kept as files, and the mockups display the same files:

| Query | Returns |
|---|---|
| [`rum-sightings.dql`](docs/queries/rum-sightings.dql) | One row per session, client and place, with the user and coordinates |
| [`unidentified-sessions.dql`](docs/queries/unidentified-sessions.dql) | Sessions without a user ID, per application |
| [`people-by-place.dql`](docs/queries/people-by-place.dql) | Sessions per city, for the dots on the globe |
| [`coverage.dql`](docs/queries/coverage.dql) | Identified users and usable sessions per application |
| [`example-log-records.dql`](docs/queries/example-log-records.dql) | Example for the first log field |
| [`example-log-location.dql`](docs/queries/example-log-location.dql) | Example for the second log field |

## Detection

```mermaid
flowchart LR
  A[RUM events] --> S[Sightings]
  B[RUM sessions] --> S
  C[Login and transaction logs] --> S
  P[City lookup] --> D
  S --> D[Give each a point and an error radius]
  D --> E[Pair by session, device or user]
  E --> F{Possible within<br/>airliner speed?}
  F -- yes --> G[No case]
  F -- no --> H[Add evidence for and against]
  H --> I[Risk and confidence]
  I --> J{User ID known?}
  J -- yes --> K[Main results]
  J -- no --> L[Unidentified section]
```

1. **Collect** RUM and log records for the time window. Leave out synthetic tests and robots.
2. **Identify.** Match RUM and log users on the same identifier, or on a mapping you supply. RUM sessions without a user are kept, but only the session and device rules can use them.
3. **Locate** each sighting with GPS, then log coordinates, then the city lookup.
4. **Merge** nearby records from the same session and place into one sighting.
5. **Compare** each sighting with the next one that shares its session, device or user ID, and with any it overlaps. See [Rules](#rules).
6. **Test the trip.** Subtract both error radii from the great-circle distance, then divide by the time between leaving A and appearing at B. The result is the slowest speed that could explain both sightings.
7. **Open a case** if the shortest distance is at least 300 km and that speed is at least 900 km/h, roughly the cruising speed of an airliner. Sightings that overlap, or are within 5 minutes, count as simultaneous. This also absorbs small clock differences between RUM and logs.

### Rules

Three rules look for one thing in two places. They are checked in this order, and a pair of sightings opens at most one case.

| Rule | What must match | What it can mean | Needs a user ID |
|---|---|---|:-:|
| **Session jump** | `dt.rum.session.id` | A stolen session, or a VPN switched on partway through | No |
| **Device jump** | `dt.rum.instance.id` | A copied browser profile, or a VPN | No |
| **Account travel** | `user.identifier`, or `user` from the logs | A stolen password, or a shared account | Yes |

A device or session that appears to jump is often one person switching on a VPN. The test that separates the two is whether **the browser or operating system changed as well**:

- **Changed:** +20 points. One RUM session or device ID should not appear in a different browser or system, so its cookies may have been copied.
- **Unchanged:** −30 points. The case stays visible, usually as low or medium. A known VPN exit lowers it further.

A new browser version does not count as a change, because browsers update themselves.

### Sessions without a user ID

These sessions go into their own **Unidentified** section:

- Account travel cannot be checked, but session and device jumps can.
- Their cases say "no known user" and never count towards application risk.
- The section shows how many sessions lack an ID in each application, so the gap is visible and can be closed.
- Sending an ID later affects new sessions only.

### Location sources

| Source | Error radius | Quality |
|---|--:|--:|
| Mobile GPS | 10 km, the rounding Dynatrace applies when masking is on | 0.95 |
| Coordinates from a log query | 50 km | 0.9 |
| City lookup, for RUM or logs | 50 km | 0.8 |
| Region or country only, or an ambiguous city | Too coarse | Shown as context, opens no case |

The radii without a source and the quality values are starting assumptions to tune with real data.

### Known causes of false alarms

| Cause | How the app handles it |
|---|---|
| VPN, proxy or cloud desktop | A list of known exits, a check for exits shared by many users, and points off when the same device shows no other change |
| Mobile networks that route through another city | The error radius and the 300 km minimum |
| Load balancer address in the logs | The test step in Data setup shows sample rows, so a single repeated place stands out |
| Shared or service accounts | An exclusion list, and a recommendation to stop sharing |
| Masked IP addresses | Dynatrace runs its RUM lookup on the masked address. The effect on accuracy has to be measured in the pilot |
| Deleted or missing persistent cookie | The device looks new, so the device rule cannot apply. Account travel still works |

## Scoring

All weights are starting assumptions. The app will show them, let an admin change them, and record which version produced a score.

### Case risk, 0 to 100

All three rules use the same score.

**Travel speed gives 40 to 60 points.** Here `ratio` is the slowest possible speed divided by 900 km/h. Simultaneous sightings get 60.

```text
speed points = 40 + 20 × min(1, log2(ratio) / 3)
```

Evidence then adds or removes points, and the total is kept between 0 and 100:

| Evidence for | Points | Evidence against | Points |
|---|--:|---|--:|
| Browser or system changed within one session or device | +20 | Same session or device, nothing changed | −30 |
| Unfamiliar client: a new device, or log activity with no RUM session. Account travel only | +10 | Known VPN or proxy exit | −30 |
| Country new for this user or device | +10 | Exit shared by many users | −15 |
| Network provider new for this user or device | +5 | User often alternates between these places | −15 |
| Failed logins just before | +5 | | |
| Sensitive action afterwards | +5 | | |
| Rooted device or automated browser | +5 | | |

"New" means not seen in the earlier history of that user, or of that device if there is no user. RUM data is kept for [35 days](https://docs.dynatrace.com/docs/manage/data-privacy-and-security/data-privacy/data-retention-periods) by default, which limits how far back the app can look.

| Band | Critical | High | Medium | Low |
|---|:-:|:-:|:-:|:-:|
| Risk | 80 to 100 | 60 to 79 | 40 to 59 | 0 to 39 |

### Confidence, 0 to 100%

Risk says how bad a case looks. Confidence says how far to trust its inputs. They stay separate so that weak data cannot hide inside a single number.

```text
confidence = lower location quality × identity match × (1 − both radii ÷ distance)
```

The identity match is 1.0 for the same identifier, 0.9 for a user mapped between systems, and 0.6 for a device without a user.

### Worked example

This is the case in the mockups: a web session in Singapore, then a login log from São Paulo 42 minutes later.

| Step | Result |
|---|--:|
| Distance | 15,987 km |
| Shortest distance, minus 50 + 50 km | 15,887 km |
| Slowest possible speed | 22,695 km/h, or 25 times the limit |
| Speed points | 60 |
| Unfamiliar client, new country, new provider, failed logins, sensitive action | +35 |
| **Risk** | **95, critical** |
| **Confidence:** 0.8 × 0.9 × 0.99 | **72%** |

### Application risk

Each user's worst case counts once, as risk × confidence. Dividing by identified users keeps a large application from looking worse because of its size.

```text
exposure = sum of (risk × confidence) for each affected user, both as 0 to 1
rate     = 1000 × exposure ÷ identified users
score    = 100 × (1 − e^(−rate))
```

- The score uses the same bands as cases, and higher is worse.
- Cases from the Unidentified section are left out.
- An application with fewer than 100 identified users is "not scored".
- Coverage always appears next to the score. A low score with low coverage does not mean that an application is safe.

The rules are in [`scoring.mjs`](docs/mockups/src/scoring.mjs), which also produces the numbers in the mockups.

### How we will check accuracy

- **Unit tests** for each rule, distance, date line, overlap, missing data and every weight.
- **Planted cases:** test accounts used through exits in known places, with a known answer.
- **Review:** analysts mark cases as confirmed or expected, and the app reports the share confirmed in each band.
- **Tuning on past data** before any alert is switched on.

## DQL tabs

Every widget that shows data has two tabs: **View**, and **DQL** with the query behind it.

![The same widget on its View tab and its DQL tab](docs/images/dql.png)

- The tab shows the exact query text, time window and time of the last run. The text can be copied or opened in Notebooks.
- A widget that uses RUM and logs shows one query per source, including the log queries an admin entered.
- Scores are calculated in the app after the query. For those widgets, the tab also lists the steps that follow and links to Technical design, because the query alone would not reproduce the score.
- Cases are found by a scheduled run, so each run stores the queries it used. A later edit to a log source does not change what an older case shows.
- In demo mode the tab shows the query that live mode would run, marked as not run.

| Widget | Query |
|---|---|
| Globe: people | `people-by-place` |
| Globe: arcs, case list, case details, case counts | `rum-sightings` and each log source |
| Application risk | `rum-sightings`, each log source, and `coverage` |
| Identified users, trust in the scores | `coverage` |
| Unidentified: session counts | `unidentified-sessions` |
| Unidentified: jumps | `rum-sightings` |
| Signals | One query per signal, written when that signal is built |
| Recommendations | The query behind the finding that triggered it |

Explanations, such as the Technical design page, have no data and no DQL tab.

## Architecture

```mermaid
flowchart TB
  subgraph Sources
    R[RUM web and mobile]
    L[Login and transaction logs]
  end
  R --> G[(Grail)]
  L --> G
  K[City lookup table] --> G
  G --> F[App function<br/>detect and score]
  W[Workflow schedule] --> F
  C[App settings<br/>log queries, limits, exits, sites] --> F
  F --> ST[(App state<br/>cases without identities)]
  ST --> UI[App UI]
  G -- the viewer's own permissions --> UI
  M[Demo data] --> UI
  W --> N[Alerts]
```

| Part | Choice | Reason |
|---|---|---|
| App | Dynatrace App Toolkit, React, TypeScript, Strato components | Standard for Dynatrace apps |
| Globe | `three-globe`, bundled with land shapes | Strato's `MapView` is a flat map. Apps [cannot fetch from other domains](https://developer.dynatrace.com/develop/guides/security/configure-csp-rules/) in the browser, so no map tiles |
| Globe fallback | A 2D canvas globe, as in the mockups | For browsers without WebGL, and for reduced motion |
| Detection | A pure TypeScript module | The same code serves live mode, demo mode and tests |
| Schedule | A workflow that calls the app function | Functions [stop after 120 seconds](https://developer.dynatrace.com/develop/reference/javascript-runtime/) and have 256 MB of memory, so queries aggregate first and run in slices |
| Case storage | App state, up to [10 MB per value and 50 MB per app](https://developer.dynatrace.com/develop/platform-services/services/state-service/) | Enough for case records. Raw data stays in Grail |

> **Accepted limit: RUM cases are not instant.** The user comes from the session record. A web session ends after 30 minutes without activity and can last 6 hours, so a RUM case can appear well after the event. The app shows when RUM data was last complete. Login logs can shorten the delay.

The app does not block logins. That remains the job of the identity provider.

## Privacy and permissions

The app processes personal data: identities, IP addresses and locations. Agree the purpose, retention and access with your privacy team before a pilot, especially for the staff use cases.

- **Identities are not stored in app state.** Every user of an app can read its state, so stored names would bypass Grail permissions. Cases keep session or log record references, and the app looks up the user with the viewer's own permissions.
- **Viewers without access to sensitive fields** see city-level cases without the user's name.
- **Logs are masked at ingest.** Drop passwords, tokens, full account numbers and unneeded payloads in OpenPipeline.
- **Log queries are entered by admins only.** They run with the permissions of the viewer or the workflow, so a query cannot reveal logs that person or workflow could not read.
- **A case is a reason to look**, and never proof about a person.

| Permission | Why |
|---|---|
| `storage:user.events:read`, `storage:user.sessions:read` | RUM data |
| `storage:logs:read` | Login and transaction logs |
| `storage:buckets:read` | The buckets that hold them |
| `storage:fieldsets:read` for `builtin-sensitive-user-events-and-sessions` | User identifiers, IP addresses and coordinates, which are [hidden by default](https://docs.dynatrace.com/docs/observe/digital-experience/rum/permissions) |
| `state:app-states:read`, `state:app-states:write` | Cases and review status |
| `storage:files:read` | The city lookup |
| `storage:files:write`, admins only | Uploading the city lookup |
| `app-settings:objects:read` | Log queries, limits, exits and sites |
| `app-settings:objects:write`, admins only | Changing them |

### Setup checklist for live mode

1. Meet the [requirements](#requirements). For the user ID, use a stable internal ID instead of an email address if you can.
2. Check the Unidentified section to confirm that IDs arrive.
3. Ingest login logs with the original client IP address, the user, the result and a timestamp.
4. Upload the city lookup from Data setup.
5. Enter and test the two queries for each log source.
6. Use the same user identifier in RUM and logs, or supply a mapping.
7. List VPN, proxy and office exits.

## Demo mode

Demo mode lets someone explore the whole app without RUM, logs or special permissions.

- A switch in the header turns it on, and a visible label stays on every screen.
- It runs no queries. A fixed seed creates the same users, trips and signals each time.
- Its sightings go through the real detection module, so demo scores follow the same rules.
- It covers all three rules, false alarms, a low-coverage application and one whose sessions have no user ID.
- All names are invented and use `example.com`.

## Build plan

| Phase | Deliverable | Done when |
|---|---|---|
| 0. Prove the risky parts | A bare app with a globe, plus the draft queries and city lookup run on a real environment | The globe runs inside Dynatrace, the required fields hold data, a session that changes place shows both places, and the city match rate is known |
| 1. Demo app | All seven screens and the DQL tabs on demo data | Selecting any case turns the globe to its two points |
| 2. Detection | Three rules, scoring module, city lookup, unit tests | The worked example and edge cases pass |
| 3. Live RUM | RUM adapter, Unidentified section, coverage, application scores | Planted RUM cases are found |
| 4. Live logs | Data setup screen, log adapter, failed logins | A case can join a RUM session and a login log |
| 5. Operations | Schedule, case review, settings, alerts | Analysts can work through a day of cases |
| 6. More signals | The release 2 and 3 use cases | Each has its own limits and tests |

## Future releases

**GeoIP lookup for logs.** Dynatrace has a [GeoIP lookup processor](https://docs.dynatrace.com/docs/platform/openpipeline/concepts/processing-stage) for OpenPipeline that adds a city, country, coordinates and accuracy radius to records that hold an IP address. It is in Early Access, so this plan does not depend on it. Once it is generally available:

- Logs that hold only an IP address can open travel cases.
- Data setup can offer a ready-made location query, so many sources would need only the first field.
- The record's own accuracy radius can replace the fixed 50 km.

Until then, a log source needs a location in its records, or in another table that the location query can reach.

**More signals.** The release 2 and 3 rows under [Use cases](#use-cases).

## Open questions

1. Which applications already send a user identifier, and does it match the one in the logs?
2. Do the login logs already hold a city, country or coordinates? If they hold only an IP address, is there a table that maps it to a place?
3. Who may upload the city lookup and edit log queries?
4. How many events and log records a day must a run process?
5. Who reviews cases, and where should alerts go?
6. Are the staff use cases in scope for the first live release?

## Mockups

The images come from [`docs/mockups/src`](docs/mockups/src). The DQL tab and Data setup images show the files in [`docs/queries`](docs/queries). To change and rebuild them you need Node.js, Playwright and ffmpeg:

```bash
cd docs/mockups/src
npm install
npm run render
```

Land shapes are from [world-atlas](https://github.com/topojson/world-atlas), which is based on Natural Earth.
