import tempfile
import time
from datetime import timedelta

from dynatrace_extension import DtEventType, Extension, MetricType, Status, StatusValue

from .detect import Settings
from .monitor import Alerts, Monitor, state_path
from .output import BANDS, KEY, description, fields, gauges, title
from .places import PlaceIndex
from .usql import UsqlClient, UsqlError

LEVELS = {"critical": "error", "high": "error", "medium": "warn", "low": "info"}


def _now() -> int:
    return int(time.time() * 1000)


def _failed(e: UsqlError) -> Status:
    return Status(StatusValue.AUTHENTICATION_ERROR if e.code in (401, 403) else StatusValue.DEVICE_CONNECTION_ERROR, str(e))


class ImpossibleTravel(Extension):
    def initialize(self):
        config = self.activation_config["endpoints"][0]
        # Settings added after 0.2.0 are optional, and empty in a configuration that was saved before.
        scan_minutes = int(config.get("scanMinutes") or 5)
        alerts = config.get("alerts") or "once"
        self.show_users = bool(config.get("showUserIds", True))

        def state(name: str):
            # Another choice about user IDs starts new files, so that open cases are sent again with or without the names.
            return state_path(tempfile.gettempdir(), name, f"{config['url']}|{self.show_users}", self.monitoring_config_id or "")

        self.alerts = Alerts(
            enabled=alerts != "off",
            from_risk=int(config.get("alertFromRisk", 60)),
            every_scan=alerts == "every_scan",
            scan_minutes=scan_minutes,
            state=state("alerts"),
        )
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
            state=state("cases"),
        )
        self.schedule(self.check, timedelta(minutes=scan_minutes))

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
            self.report_log_event({"content": title(c, self.show_users), "status": LEVELS[c.band], "log.source": "impossible-travel", **details})
        alerts = self.alerts.due(cases)
        for c in alerts:
            details = fields(c, self.show_users) | {"dt.event.description": description(c, self.show_users)}
            # Dynatrace keeps a problem open when the same alert arrives again.
            self.report_dt_event(DtEventType.CUSTOM_ALERT, title(c, self.show_users), timeout=self.alerts.timeout, properties=details)
        self.alerts.sent(alerts, now, self.monitor.memory)
        self.monitor.reported(new, now)
        for key, value, dimensions in gauges(cases, self.monitor.session_counts(), self.show_users):
            self.report_metric(key, value, dimensions)
        for band in BANDS:
            # Dynatrace adds .count to the name of a counter unless it is there already.
            count = sum(c.band == band for c in new)
            self.report_metric(KEY + "new_cases.count", count, {"band": band}, metric_type=MetricType.DELTA)
        message = f"{self.monitor.summary()}, {len(cases)} cases, {len(new)} new, {len(alerts)} alerts"
        self.logger.info(message)
        return Status(StatusValue.OK, message)


def main():
    ImpossibleTravel(name="custom:impossible-travel").run()


if __name__ == "__main__":
    main()
