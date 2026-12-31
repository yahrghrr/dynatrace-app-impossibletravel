# Impossible Travel for Dynatrace

A Dynatrace app that finds accounts used from two places too far apart for one person to travel between in the time available. It combines Real User Monitoring (RUM) with login and transaction logs, scores each case and each application, and shows how it reached every score.

> **Status: first version.** Demo mode, live RUM, live logs and case verdicts work when someone opens the app. Scheduled runs and alerts are not built yet. The app's queries were run on a real environment over invented rows, which found every planted trip and no others. Real RUM sessions have only been tried in small numbers. The pictures show demo mode, with invented data.

![A globe with user locations and suspicious trips drawn as arcs, next to application risk and a list of cases](docs/images/overview.png)

**Contents:** [Install](#install) · [Requirements](#requirements) · [Use cases](#use-cases) · [Screens](#screens) · [Data types](#data-types) · [Detection](#detection) · [Scoring](#scoring) · [DQL tabs](#dql-tabs) · [Architecture](#architecture) · [Privacy and permissions](#privacy-and-permissions) · [Demo mode](#demo-mode) · [Build plan](#build-plan) · [Future releases](#future-releases) · [Open questions](#open-questions)

## Install

You need Node.js 20.19 or newer (the App Toolkit recommends 26) and permission to install apps in a Dynatrace environment.

```bash
npm install
export DT_APP_ENVIRONMENT_URL=https://<environment-id>.apps.dynatrace.com
npm start            # local preview with live reload
npm run deploy       # installs or updates the app
```

Raise `version` in `app.config.json` before each deploy, because an environment refuses a changed app with an old version. The app opens in demo mode. Turn that off to use your own data, then follow the [setup checklist](#setup-checklist-for-live-mode).

| Command | What it does |
|---|---|
| `npm test` | Unit tests. With `DT_APP_ENVIRONMENT_URL` and `DT_APP_PLATFORM_TOKEN` set, it also runs the app's queries on that environment over inline rows. It writes nothing there |
| `npm run lint`, `npm run typecheck` | Code checks |
| `npm run docs:queries` | Updates [`docs/queries`](docs/queries) from the code |
| `npm run build:places` | Rebuilds the city list from GeoNames |

Behind a proxy, Node.js needs `NODE_USE_ENV_PROXY=1` for the tests that reach an environment.

## Requirements

**RUM must know who the user is.** RUM does not collect login IDs by itself, so each application has to send one. Without it, the app cannot tell that two sessions belong to one account.

| Requirement | How | Without it |
|---|---|---|
| **User ID in RUM (required)** | After login, call `identifyUser` on web or its mobile equivalent, or fill `user.identifier` with an [OpenPipeline rule](https://docs.dynatrace.com/docs/observe/digital-experience/rum/concepts/data-model) | Sessions go to a separate [Unidentified](#sessions-without-a-user-id) section and are left out of application risk |
| Persistent RUM cookies on web (recommended) | Turn on [cookies for user tracking](https://docs.dynatrace.com/docs/observe/digital-experience/new-rum-experience/web-frontends/additional-configuration/data-privacy-web), if your privacy rules allow it. It is off by default | A browser gets a new device ID when it restarts, so the device rule finds much less |
| Log sources (optional) | Two queries per source | Activity outside your frontends is missed, and so are failed logins that RUM cannot see |

## Use cases

Impossible travel is the main detection. The other signals use the same data, and some of them add evidence to a travel case.

| Use case | Question it answers | RUM | Logs | Status |
|---|---|:-:|:-:|:-:|
| **Impossible travel** | Was one account active in two places that do not fit one traveller? | ✓ | ✓ | Built |
| Repeated failed logins | Is someone guessing passwords for a user, from one address or on one device? | ✓ | ✓ | Built |
| Too many places in a day | Did an account appear in more cities or countries than is normal? | ✓ | ✓ | Built |
| Backend activity without a frontend | Are there API calls with no matching RUM session, as a script would make? | ✓ | ✓ | Built, needs RUM |
| Outdated app version | How many users run a version below the minimum you support? | ✓ | | Planned |
| Unusual transactions | Are there repeated transfers to one recipient, or to one on a watch list? | | ✓ | Planned |
| Staff activity out of hours | Did a staff account act outside its site's working hours? | ✓ | ✓ | Planned |
| Staff away from assigned site | Does the session location differ from the site the person works at? | ✓ | ✓ | Planned |

Staff rules need a site list with each site's time zone, opening hours and exceptions such as weekend opening. They use the site's local time, and they must ignore scheduled batch jobs.

## Screens

### Overview

Every widget that shows data has a **View** and a **DQL** tab, described under [DQL tabs](#dql-tabs).

The globe turns slowly and shows where users are, unless the browser asks for reduced motion. Arcs are open cases, coloured by risk. Selecting an arc or a table row stops the globe and turns it to that trip.

The picture at the top of this page shows it.

### Case

The two points, labelled A and B, with the inputs and every part of the score.

![One case from Singapore to São Paulo with its score breakdown and evidence](docs/images/case.png)

### Unidentified

Sessions without a user ID, kept apart from the main results, with any device or session jumps found among them.

![Sessions without a user ID per application, and three jumps with no known user](docs/images/unidentified.png)

### Signals

The supporting use cases and the health of the data sources behind them. Planned signals are listed, without numbers.

![Four measured signals, two data sources and four planned signals](docs/images/signals.png)

### Recommendations

Actions to take, ordered by risk. Each one follows from a finding in the data. Some respond to a case, and others close a gap in the data.

![Recommendations and the share of usable sessions per application](docs/images/recommendations.png)

### Data setup

Where an admin enters the queries for each log source, the limits, known VPN exits and accounts to leave out. See [Log sources](#log-sources).

![Two DQL editors for log records and location, with the login pages and limits below](docs/images/setup.png)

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
| City list, inside the app | Turning a city name into a point | City centre | None |

### City list

The [field reference](https://docs.dynatrace.com/docs/semantic-dictionary/model/rum/user-events) lists latitude and longitude for mobile only, so web RUM gives a city, region and country by name. The app turns those names into a point by itself, with nothing to upload:

- It carries every place above 1,000 people from [GeoNames](https://www.geonames.org/) (112,320 places, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). The list is read in the browser, so no user location leaves Dynatrace.
- It matches country, region and city, and ignores accents and letter case. Common other names, such as Bangalore for Bengaluru, are known too.
- If a name could mean two places far apart and the region does not settle it, the sighting gets **no point**. A guess could place a user in the wrong city and invent a trip. Without a usable region, a city counts only if it is the only one of that name, ten times larger than the next, or within 50 km of the others.
- Signals lists the names that could not be placed. How well the names in real RUM data match is still to be measured.

### Log sources

Log formats differ, so the app does not guess. For each source an admin fills in two DQL fields:

| Field | Must return | May return |
|---|---|---|
| **1. Log records** | `time`, `user`, `join_key` | `result`, `app`, `ip` |
| **2. Location** | `join_key`, `country` as a two-letter code or an English name | `region`, `city`, `latitude`, `longitude` |

`join_key` links the two results. It can be a request ID when both come from the same log, or an IP address when the location is held elsewhere, such as in another log or a lookup table.

The app picks the best location each row has:

| The location query returns | Result |
|---|---|
| Latitude and longitude | Used as they are |
| City and country | Matched in the city list |
| Country only, or no row | Shown as context. The record can still add failed logins or a sensitive action, but opens no case |

**Test both queries** shows joined sample rows, and reports how many records have a user, a country, a point and a match in RUM. It also shows the most users behind one address, which exposes a load balancer. Each query can hold 5,000 characters. The app sets the time window and a read limit, so the queries should not set their own. Every run uses the permissions of the person who has the app open. A record with a failed `result` counts as a failed login and never places the user.

Example queries for logins written as JSON: [log records](docs/queries/example-log-records.dql) and [location](docs/queries/example-log-location.dql). The app combines the two like this:

```text
<log records query>
| append [ data record(result = "", app = "", ip = "") | limit 0 ]
| lookup [
    <location query>
    | append [ data record(join_key = "", country = "", region = "", ...) | limit 0 ]
  ], sourceField: join_key, lookupField: join_key, prefix: "loc."
```

The empty rows declare the optional columns. Without them, DQL rejects a query that leaves one out.

### Fields

| Purpose | RUM field | Log column |
|---|---|---|
| User | `user.identifier` (on the session, or on events of an open session) | `user` |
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

### Failed logins in RUM

RUM has no event for a failed login, so the app watches the login page. It counts a failed login when that page:

- opens with an error in its address, such as `/login?failed` or `/signin?error=1`, or
- comes back after itself, as it does when a rejected form returns to the same page.

A plain reload, or a visit from another page, does not count.

**Login pages** in Data setup shows the page found for each application, which is the most used address that looks like a login page. Enter another one where none was found or the wrong one was.

- The attempts belong to the user who logs in later in the same session. If nobody does, they are counted per device, because RUM does not know which name was tried.
- An application that shows the error without loading the page again needs a login log instead.
- If RUM and a log report failures for the same user, the app uses the larger count, not the sum.

### Internal model

Every source becomes a **sighting**: one user, in one place, for one stretch of time. Detection only sees sightings, so a new source needs an adapter and no change to the rules.

The types are in [`types.ts`](ui/app/model/types.ts).

### Queries

The app shows the same text in its DQL tabs, and a test keeps these files equal to the code:

| Query | Returns |
|---|---|
| [`rum-sightings.dql`](docs/queries/rum-sightings.dql) | One row per session, client and place, with the user |
| [`coverage.dql`](docs/queries/coverage.dql) | Identified users, usable sessions and sessions without a user ID, per application |
| [`people-by-place.dql`](docs/queries/people-by-place.dql) | Sessions per city, for the dots on the globe |
| [`login-pages.dql`](docs/queries/login-pages.dql) | Addresses that look like a login page, per application |
| [`rum-failed-logins.dql`](docs/queries/rum-failed-logins.dql) | Failed logins seen on the login page, with the user or device |
| [`rum-history.dql`](docs/queries/rum-history.dql) | Places, providers and devices of each user before the window |
| [`example-log-records.dql`](docs/queries/example-log-records.dql) | Example for the first log field |
| [`example-log-location.dql`](docs/queries/example-log-location.dql) | Example for the second log field |

## Polling and query consumption

The app has no server part. Its queries run in the browser of the person who has it open, and nothing runs when nobody does. One load runs six RUM queries, plus two for each log source. Their cost depends on how much data they read, so check your own [rate card](https://docs.dynatrace.com/docs/license) for how your environment charges it.

An admin tunes this under **Data setup**, **Polling**:

| Setting | Default | Effect |
|---|---|---|
| Interval, minutes | 15 | Results are used again for this long. Opening the app again in the same tab, or going back to an earlier timeframe, runs no queries |
| Refresh at every interval | Off | When on, the page updates itself at the interval. Only a visible tab does so, and only for a timeframe that ends now. Each open tab adds its own reads |
| Days of history | 30 | How far back the app looks to tell what is new for a user. 0 turns that evidence off |
| Read the history again after, hours | 6 | The history was about 90% of the data read for a 24-hour timeframe on the test environment, so it has its own, longer interval |

**Refresh** always runs the queries, except the history while it is within its own interval. The card shows how much data the last load read, and an estimate for an eight-hour day.

### Timeframe

The selector goes from the last 30 minutes to the last 30 days, or any custom period. A shorter timeframe reads less, with one catch: **both places of a trip have to fall within it**. A login in one country eight hours ago and another now are missed with a two-hour timeframe. The app shows a note below 12 hours.

A session that began before the timeframe still finds its user, because the user lookup starts six hours earlier.

## Detection

```mermaid
flowchart LR
  A[RUM events] --> S[Sightings]
  B[RUM sessions] --> S
  C[Login and transaction logs] --> S
  P[City list in the app] --> D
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
3. **Locate** each sighting with GPS, then log coordinates, then the city list.
4. **Merge** records of one client in one place into a single stay, as long as the user was nowhere else in between.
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
| City list, for RUM or logs | 50 km | 0.8 |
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

All weights are starting assumptions. The app shows them on Technical design. An admin can change the limits, but not the weights yet.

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

"New" means not seen in the earlier history of that user, or of that device if there is no user. With no history, the app claims nothing is new. It looks back 30 days in RUM and 14 days in logs, or less if an admin sets fewer days under [Polling](#polling-and-query-consumption). RUM data is kept for [35 days](https://docs.dynatrace.com/docs/manage/data-privacy-and-security/data-privacy/data-retention-periods) by default, which limits how far back the app can look.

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

This is the first case in demo mode: a web session in Singapore, then a login log from São Paulo 42 minutes later.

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
- Cases from the Unidentified section are left out, and so are cases marked as expected.
- An application with fewer than 100 identified users is "not scored".
- Coverage always appears next to the score. A low score with low coverage does not mean that an application is safe.

The rules are in [`scoring.ts`](ui/app/model/scoring.ts) and [`detect.ts`](ui/app/model/detect.ts). Demo mode, live mode and the tests all use them.

### How accuracy is checked

- **Unit tests** for each rule, distance, date line, overlap, missing data and every weight.
- **Planted trips on a real environment:** the app's own queries read invented logins and RUM sessions, inline and without storing them. All three login trips and both RUM jumps were found, and none of the lookalikes: a short trip, a slow one, failed logins only, and an ambiguous city name.
- **Next, real use:** test accounts used through exits in known places.
- **Review:** analysts mark cases as confirmed or expected. A report of the share confirmed in each band is planned.
- **Tuning on past data** before any alert is switched on.

## DQL tabs

Every widget that shows data has two tabs: **View**, and **DQL** with the query behind it.

![The same widget on its View tab and its DQL tab](docs/images/dql.png)

- The tab shows the exact query text, time window, time of the last run and how much data it read. The text can be copied or opened in Notebooks.
- A widget that uses RUM and logs shows one query per source, including the log queries an admin entered.
- Scores are calculated in the app after the query. For those widgets, the tab also lists the steps that follow and links to Technical design, because the query alone would not reproduce the score.
- In demo mode the tab shows the query that live mode would run, marked as not run.

Explanations, such as the Technical design page, have no data and no DQL tab.

## Architecture

```mermaid
flowchart TB
  R[RUM web and mobile] --> G[(Grail)]
  L[Login and transaction logs] --> G
  G -- the viewer's own permissions --> D[Detection and scoring<br/>in the browser]
  P[City list in the app] --> D
  C[App settings<br/>log queries, limits, exits] --> D
  M[Demo data] --> D
  D --> UI[Screens]
  UI <--> ST[(App state<br/>verdicts, without identities)]
```

| Part | Choice | Reason |
|---|---|---|
| App | Dynatrace App Toolkit, React, TypeScript, Strato components | Standard for Dynatrace apps |
| Globe | `three-globe`, bundled with land shapes | Strato's `MapView` is a flat map. Apps [cannot fetch from other domains](https://developer.dynatrace.com/develop/guides/security/configure-csp-rules/) in the browser, so no map tiles |
| Globe fallback | A 2D canvas globe | For browsers without WebGL |
| Detection | A pure TypeScript module | The same code serves live mode, demo mode and tests |
| When it runs | When someone opens the app or refreshes, or at an interval while it is open. See [Polling](#polling-and-query-consumption) | A scheduled run in an app function is planned. Functions [stop after 120 seconds](https://developer.dynatrace.com/develop/reference/javascript-runtime/) and have 256 MB of memory |
| Storage | App state holds a hashed case ID and its verdict for 60 days | Raw data stays in Grail |

> **Timing of RUM cases.** Dynatrace writes the session record only after a session has ended, which takes about 30 minutes without activity. The app therefore also reads the user ID from the events of open sessions. If an application's events do not carry it, for example because the ID is only added to the session, the case appears after the session has ended.

The app does not block logins. That remains the job of the identity provider.

## Privacy and permissions

The app processes personal data: identities, IP addresses and locations. Agree the purpose, retention and access with your privacy team before a pilot, especially for the staff use cases.

- **Identities are not stored in app state.** Every user of an app can read its state, so stored names would bypass Grail permissions. Only a hashed case ID and its verdict are kept.
- **Recent results stay in the viewer's browser tab.** They name users, are kept apart per viewer, are used again only within the polling interval, and go away when the tab closes.
- **Viewers without access to sensitive fields** get no user from Grail, so for them RUM sessions land in Unidentified. A warning in the app says so and names the missing permission.
- **Logs are masked at ingest.** Drop passwords, tokens, full account numbers and unneeded payloads in OpenPipeline.
- **Log queries are entered by admins only.** Grant `app-settings:objects:write` to admins only. The queries run with the viewer's permissions, so they cannot reveal logs that person could not read. Everyone who can open the app can read the query text.
- **A case is a reason to look**, and never proof about a person.

| Permission | Why |
|---|---|
| `storage:user.events:read`, `storage:user.sessions:read` | RUM data |
| `storage:logs:read` | Login and transaction logs |
| `storage:buckets:read` | The buckets that hold them |
| `storage:fieldsets:read` for `builtin-sensitive-user-events-and-sessions` | User identifiers, IP addresses and coordinates, which are [hidden by default](https://docs.dynatrace.com/docs/observe/digital-experience/rum/permissions) |
| `state:app-states:read`, `state:app-states:write`, `state:app-states:delete` | Verdicts on cases |
| `storage:files:read` | Lookup tables that a location query may use |
| `app-settings:objects:read` | Log queries, login pages, limits and known exits |
| `app-settings:objects:write`, admins only | Changing them |

### Setup checklist for live mode

1. Meet the [requirements](#requirements). For the user ID, use a stable internal ID instead of an email address if you can.
2. Check the Unidentified section to confirm that IDs arrive.
3. Ingest login logs with the original client IP address, the user, the result and a timestamp.
4. Enter and test the two queries for each log source.
5. Use the same user identifier in RUM and logs, or supply a mapping.
6. List VPN, proxy and office exits.

## Demo mode

Demo mode lets someone explore the whole app without RUM, logs or special permissions.

- A switch at the top turns it on, and a visible label stays on every screen.
- It runs no queries, and shows the same invented users and trips each time.
- Its sightings go through the real detection module, so demo scores follow the same rules.
- It covers all three rules, false alarms, a low-coverage application and one whose sessions have no user ID.
- All names are invented and use `example.com`.

## Build plan

| Phase | Deliverable | Status |
|---|---|---|
| 0. Prove the risky parts | Globe, queries and city list on a real environment | Queries and city list done. The globe is checked in a local preview only, and the match rate of real RUM city names is unknown |
| 1. Demo app | All seven screens and the DQL tabs | Done |
| 2. Detection | Three rules, scoring, city list, unit tests | Done |
| 3. Live RUM | RUM adapter, Unidentified section, coverage, application scores | Built. Needs a test with real sessions |
| 4. Live logs | Data setup screen, log adapter, failed logins | Built. Needs a test with real logs |
| 5. Operations | Verdicts and settings are built. Schedule and alerts are next | Partly built |
| 6. More signals | The planned rows under [Use cases](#use-cases) | Two of six built |

## Future releases

**GeoIP lookup for logs.** Dynatrace has a [GeoIP lookup processor](https://docs.dynatrace.com/docs/platform/openpipeline/concepts/processing-stage) for OpenPipeline that adds a city, country, coordinates and accuracy radius to records that hold an IP address. It is in Early Access, so this plan does not depend on it. Once it is generally available:

- Logs that hold only an IP address can open travel cases.
- Data setup can offer a ready-made location query, so many sources would need only the first field.
- The record's own accuracy radius can replace the fixed 50 km.

Until then, a log source needs a location in its records, or in another table that the location query can reach.

**Dynatrace Managed.** A smaller version for Managed clusters, which have no AppEngine or Grail, is planned in [docs/managed-plan.md](docs/managed-plan.md). A first test version of the ActiveGate option is in [activegate-extension](activegate-extension/README.md).

**More signals.** The planned rows under [Use cases](#use-cases).

## Open questions

1. Which applications already send a user identifier, and does it match the one in the logs?
2. Do the login logs already hold a city, country or coordinates? If they hold only an IP address, is there a table that maps it to a place?
3. Who may edit log queries?
4. How many events and log records a day must a run process?
5. Who reviews cases, and where should alerts go?
6. Are the staff use cases in scope for the first live release?

## Credits

Land shapes are from [world-atlas](https://github.com/topojson/world-atlas), which is based on Natural Earth. City data is from [GeoNames](https://www.geonames.org/), under CC BY 4.0, through the `all-the-cities` and `cities.json` packages.
