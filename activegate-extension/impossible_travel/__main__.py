import tempfile
import time
from datetime import timedelta

from dynatrace_extension import DtEventType, Extension, Status, StatusValue

from .detect import Case, Settings
from .monitor import Monitor, state_path
from .places import PlaceIndex
from .usql import UsqlClient, UsqlError

EVERY = timedelta(minutes=5)
BANDS = {"critical": "error", "high": "error", "medium": "warn", "low": "info"}


def _now() -> int:
    return int(time.time() * 1000)


def _failed(e: UsqlError) -> Status:
    return Status(StatusValue.AUTHENTICATION_ERROR if e.code in (401, 403) else StatusValue.DEVICE_CONNECTION_ERROR, str(e))


def title(c: Case) -> str:
    gap = "at the same time" if c.min_speed_kmh is None and c.gap_minutes == 0 else f"in {c.gap_minutes:.0f} min"
    return f"Impossible travel: {c.start.city} to {c.end.city}, {c.distance_km:.0f} km {gap}"


def fields(c: Case, show_user: bool) -> dict[str, str]:
    user = c.end.user or c.start.user
    if user and not show_user:
        user = f"{user[0]}***"
    return {
        "travel.case_id": c.key, "travel.risk": str(c.risk), "travel.band": c.band, "travel.confidence": str(c.confidence),
        "travel.rule": c.rule, "travel.user": user or "unidentified", "travel.application": c.end.application,
        "travel.from": f"{c.start.city}, {c.start.country}", "travel.to": f"{c.end.city}, {c.end.country}",
        "travel.distance_km": f"{c.distance_km:.0f}", "travel.gap_minutes": f"{c.gap_minutes:.0f}",
        "travel.from_session": c.start.id, "travel.to_session": c.end.id, "travel.reasons": c.reasons[:250],
    }  # fmt: skip


class ImpossibleTravel(Extension):
    def initialize(self):
        config = self.activation_config["endpoints"][0]
        self.alert_from = int(config.get("alertFromRisk", 60))
        self.show_users = bool(config.get("showUserIds", False))
        self.monitor = Monitor(
            UsqlClient(config["url"], config["token"]),
            PlaceIndex(),
            Settings(
                max_speed_kmh=int(config.get("maxSpeedKmh", 900)),
                min_distance_km=int(config.get("minDistanceKm", 300)),
                known_exits=list(config.get("knownExits") or []),
                excluded_users=list(config.get("excludedUsers") or []),
            ),
            memory_hours=int(config.get("memoryHours", 24)),
            history_days=int(config.get("historyDays", 7)),
            state=state_path(tempfile.gettempdir(), config["url"], self.monitoring_config_id or ""),
        )
        self.schedule(self.check, EVERY)

    def fastcheck(self) -> Status:
        config = self.activation_config["endpoints"][0]
        try:
            UsqlClient(config["url"], config["token"]).test(_now())
        except UsqlError as e:
            return _failed(e)
        return Status(StatusValue.OK)

    def check(self) -> Status:
        now = _now()
        try:
            cases, new = self.monitor.run(now)
        except UsqlError as e:
            return _failed(e)
        for c in new:
            details = fields(c, self.show_users)
            self.report_log_event({"content": title(c), "status": BANDS[c.band], "log.source": "impossible-travel", **details})
            if c.risk >= self.alert_from:
                # Problems reach mail and chat, so they carry the case number and never the user.
                details.pop("travel.user")
                self.report_dt_event(DtEventType.CUSTOM_ALERT, title(c), timeout=60, properties=details)
        self.monitor.reported(new, now)
        for band in BANDS:
            self.report_metric("custom.impossible_travel.cases", sum(1 for c in cases if c.band == band), {"band": band})
        message = f"{self.monitor.summary()}, {len(cases)} cases, {len(new)} new"
        self.logger.info(message)
        return Status(StatusValue.OK, message)


def main():
    ImpossibleTravel(name="custom:impossible-travel").run()


if __name__ == "__main__":
    main()
