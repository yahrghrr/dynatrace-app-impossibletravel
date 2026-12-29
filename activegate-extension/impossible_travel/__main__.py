import tempfile
import time
from datetime import timedelta

from dynatrace_extension import DtEventType, Extension, MetricType, Status, StatusValue

from .detect import Settings
from .diagnostics import Diagnostics
from .logins import Rules, keywords
from .monitor import Alerts, Monitor, state_path
from .output import BANDS, KEY, LOGIN_KINDS, description, fields, gauges, login_description, login_fields, login_gauges, login_title, title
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
            from_rank=int(config.get("alertFromRisk", 60)),
            every_scan=alerts == "every_scan",
            scan_minutes=scan_minutes,
            state=state("alerts"),
        )
        login_alerts = config.get("failedLoginAlerts") or "once"
        self.login_alerts = Alerts(login_alerts != "off", 0, login_alerts == "every_scan", scan_minutes, state("login-alerts"))
        self.travel = config.get("travelDetector") != "off"
        settings = Settings(
            max_speed_kmh=int(config.get("maxSpeedKmh", 900)),
            min_distance_km=int(config.get("minDistanceKm", 300)),
            known_exits=list(config.get("knownExits") or []),
            excluded_users=list(config.get("excludedUsers") or []),
        )
        memory_hours, history_days = int(config.get("memoryHours", 24)), int(config.get("historyDays", 7))
        self.excluded = {u.strip().lower() for u in settings.excluded_users}
        login_rules = Rules(
            limit=int(config.get("failedLoginLimit") or 5),
            page_words=keywords(config.get("loginKeyword")),
            error_words=keywords(config.get("failedLoginKeyword")),
            excluded_users=frozenset(self.excluded),
        )
        if config.get("failedLoginDetector") == "off":
            login_rules = None
        self.send_diagnostics = config.get("diagnostics") == "on"
        self.diagnostics = Diagnostics(
            {
                "scan_minutes": scan_minutes, "memory_hours": memory_hours, "history_days": history_days, "max_speed_kmh": settings.max_speed_kmh,
                "min_distance_km": settings.min_distance_km, "alerts": alerts, "alert_from_risk": int(config.get("alertFromRisk", 60)),
                "show_user_ids": self.show_users, "known_exits": len(settings.known_exits), "excluded_users": len(self.excluded),
                "travel_detector": self.travel, "failed_login_detector": login_rules is not None, "failed_login_alerts": login_alerts,
                "failed_login_limit": login_rules and login_rules.limit, "login_keywords": login_rules and len(login_rules.page_words),
                "failed_login_keywords": login_rules and len(login_rules.error_words),
            },
            config.get("traceUser"),
            address=config["url"],
            token=config["token"],
        )  # fmt: skip
        self.monitor = Monitor(
            UsqlClient(config["url"], config["token"]),
            PlaceIndex(),
            settings,
            memory_hours=memory_hours,
            history_days=history_days,
            state=state("cases"),
            diagnostics=self.diagnostics,
            travel=self.travel,
            login_rules=login_rules,
            login_state=state("logins"),
        )
        self.schedule(self.check, timedelta(minutes=scan_minutes))

    def fastcheck(self) -> Status:
        config = self.activation_config["endpoints"][0]
        try:
            UsqlClient(config["url"], config["token"]).test(_now())
        except UsqlError as e:
            return _failed(e)
        return Status(StatusValue.OK)

    def explain(self, lines: list[str]) -> None:
        """Always to the extension's own log on the ActiveGate, and to Dynatrace if that is switched on."""
        for line in lines:
            self.logger.info(line)
            if self.send_diagnostics:
                self.report_log_event({"content": line, "status": "info", "log.source": "impossible-travel-diagnostics"})

    def check(self) -> Status:
        now = _now()
        self.diagnostics.start()
        try:
            return self.scan(now)
        except Exception as e:
            self.explain(self.diagnostics.failure(now, e, self.monitor.reads(now)))
            if isinstance(e, UsqlError):
                return _failed(e)
            raise

    def scan(self, now: int) -> Status:
        cases, new = self.monitor.run(now)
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
        login_alerts = self.report_logins(now)
        for key, value, dimensions in gauges(cases if self.travel else None, self.monitor.session_counts(), self.show_users):
            self.report_metric(key, value, dimensions)
        for band in BANDS if self.travel else ():
            # Dynatrace adds .count to the name of a counter unless it is there already.
            count = sum(c.band == band for c in new)
            self.report_metric(KEY + "new_cases.count", count, {"band": band}, metric_type=MetricType.DELTA)
        self.explain(
            self.diagnostics.report(
                now, self.monitor.sessions(), self.monitor.reads(now), cases, lambda c: self.alerts.state_of(c, alerts), {c.key for c in new}, self.excluded,
                self.monitor.logins, self.monitor.failed, lambda f: self.login_alerts.state_of(f, login_alerts),
            )
        )
        message = self.monitor.summary()
        if self.travel:
            message += f", {len(cases)} cases, {len(new)} new, {len(alerts)} alerts"
        if self.monitor.logins:
            message += f". Failed logins: {len(self.monitor.failed)} cases, {len(self.monitor.new_failed)} new, {len(login_alerts)} alerts"
        if not self.travel and not self.monitor.logins:
            message = "Both detectors are off in the settings"
        self.logger.info(message)
        if self.monitor.login_error:
            self.explain(self.diagnostics.failure(now, self.monitor.login_error, self.monitor.reads(now)))
            return _failed(UsqlError(f"Failed logins could not be read. {self.monitor.login_error}", self.monitor.login_error.code))
        return Status(StatusValue.OK, message)


    def report_logins(self, now: int) -> list:
        """Sends the failed logins, which need no impossible trip. Returns those with an alert."""
        monitor = self.monitor
        if not monitor.logins or monitor.login_error:
            return []
        for f in monitor.new_failed:
            details = login_fields(f, self.show_users)
            self.report_log_event({"content": login_title(f, self.show_users), "status": "warn", "log.source": "failed-logins", **details})
        alerts = self.login_alerts.due(monitor.failed)
        for f in alerts:
            details = login_fields(f, self.show_users) | {"dt.event.description": login_description(f, self.show_users)}
            self.report_dt_event(DtEventType.CUSTOM_ALERT, login_title(f, self.show_users), timeout=self.login_alerts.timeout, properties=details)
        self.login_alerts.sent(alerts, now, monitor.memory)
        for key, value, dimensions in login_gauges(monitor.failed, monitor.logins.total(now), self.show_users):
            self.report_metric(key, value, dimensions)
        for kind in LOGIN_KINDS:
            count = sum(f.kind == kind for f in monitor.new_failed)
            self.report_metric(KEY + "failed_logins.new_cases.count", count, {"kind": kind}, metric_type=MetricType.DELTA)
        monitor.reported_logins(monitor.new_failed, now)
        return alerts


def main():
    ImpossibleTravel(name="custom:impossible-travel").run()


if __name__ == "__main__":
    main()
