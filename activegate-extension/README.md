# Impossible travel extension for an ActiveGate

> **Status: first test version.** On 28 December 2026 it ran on an ActiveGate 1.351 connected to Dynatrace SaaS. It found a real test trip and sent one log record, one problem and the metric. It has not run on Dynatrace Managed or with many sessions yet.

This extension finds impossible travel without AppEngine or Grail, so it also suits Dynatrace Managed. It runs on an Environment ActiveGate, reads finished RUM Classic sessions with USQL every 5 minutes, and applies the same rules and scores as the app. See the [plan for Managed](../docs/managed-plan.md) for the wider design.

| It sends | When |
|---|---|
| A log record with `log.source="impossible-travel"` | Once for each new case, or again if its risk rises |
| A problem | When the risk score reaches the limit in the settings, 60 by default |
| The metric `custom.impossible_travel.cases`, by band | Every run |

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

The status of the configuration shows how many sessions were read, how many have a user, and how many cases were found.

## Limits

- A case appears only after both sessions have closed, usually 30 minutes after the last click.
- It remembers reported cases in a file on the ActiveGate, without names. After a failover to another ActiveGate, cases of the last day can be reported again.
- Failed logins, login logs and application scores are not included yet.
- A session has one location in RUM Classic, so a jump inside one session cannot be seen.

## Develop

```bash
pip install -e '.[dev]'
python -m pytest tests                      # rules, reading, restarts and outages
dt-sdk gencerts -o ~/impossible-travel-keys # once, and keep the keys out of the repository
./build.sh ~/impossible-travel-keys         # writes the signed package to dist/
```

The rules exist twice: in TypeScript for the app and in Python here. `npm test` in the main folder writes the app's results for 60 made-up scenarios to `tests/parity.json`, and the Python tests must reproduce them. After a change to the app's rules, run `npm test -- -u`, then correct the Python rules until their tests pass.
