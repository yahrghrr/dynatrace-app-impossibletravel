import tempfile
import time
from datetime import timedelta

from dynatrace_extension import DtEventType, Extension, MetricType, Status, StatusValue

from .detect import Settings
from .monitor import Monitor, state_path
from .output import BANDS, KEY, description, fields, gauges, title
from .places import PlaceIndex
from .usql import UsqlClient, UsqlError

EVERY = timedelta(minutes=5)
LEVELS = {"critical": "error", "high": "error", "medium": "warn", "low": "info"}


def _now() -> int:
    return int(time.time() * 1000)


def _failed(e: UsqlError) -> Status:
    return Status(StatusValue.AUTHENTICATION_ERROR if e.code in (401, 403) else StatusValue.DEVICE_CONNECTION_ERROR, str(e))


class ImpossibleTravel(Extension):
    def initialize(self):
        config = self.activation_config["endpoints"][0]
        self.alert_from = int(config.get("alertFromRisk", 60))
        self.show_users = bool(config.get("showUserIds", True))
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
            # Another choice about user IDs starts a new file, so that open cases are sent again with or without the names.
            state=state_path(tempfile.gettempdir(), f"{config['url']}|{self.show_users}", self.monitoring_config_id or ""),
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
            name, details = title(c, self.show_users), fields(c, self.show_users)
            self.report_log_event({"content": name, "status": LEVELS[c.band], "log.source": "impossible-travel", **details})
            if c.risk >= self.alert_from:
                text = {"dt.event.description": description(c, self.show_users)}
                self.report_dt_event(DtEventType.CUSTOM_ALERT, name, timeout=60, properties=details | text)
        self.monitor.reported(new, now)
        for key, value, dimensions in gauges(cases, self.monitor.session_counts(), self.show_users):
            self.report_metric(key, value, dimensions)
        for band in BANDS:
            # Dynatrace adds .count to the name of a counter unless it is there already.
            count = sum(c.band == band for c in new)
            self.report_metric(KEY + "new_cases.count", count, {"band": band}, metric_type=MetricType.DELTA)
        message = f"{self.monitor.summary()}, {len(cases)} cases, {len(new)} new"
        self.logger.info(message)
        return Status(StatusValue.OK, message)


def main():
    ImpossibleTravel(name="custom:impossible-travel").run()


if __name__ == "__main__":
    main()
