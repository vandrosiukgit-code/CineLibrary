from __future__ import annotations

import logging
import os
from sqlite3 import Error as SQLiteError
from collections.abc import Callable
from datetime import datetime, timezone
from random import uniform
from threading import Event, Lock
from time import monotonic
from typing import Any

from app.clients.tmdb import (
    TMDBAPIError, TMDBBackgroundBusy, TMDBClient, TMDBConfigurationError,
    retry_after_seconds,
)
from app.repositories.people import PeopleRepository


logger = logging.getLogger(__name__)


class PeopleRefresh:
    MAX_PEOPLE = 2
    REQUEST_BUDGET = 4
    INTERVAL = 60

    def __init__(self, repository: PeopleRepository) -> None:
        self.repository = repository
        self._cycle = Lock()
        self._stopped = Event()
        self._next_cycle = 0.0
        self._blocked_credentials: tuple[str, str] | None = None
        self._rate_limit_streak = 0
        self._deferred: dict[int, float] = {}

    def stop(self) -> None:
        self._stopped.set()

    def run(self, opened_person_id: int, save: Callable[[dict[str, Any], dict[str, Any]], bool]) -> None:
        if os.getenv("CINELIBRARY_PEOPLE_REFRESH") == "0" or self._stopped.is_set():
            return
        if not self._cycle.acquire(blocking=False):
            return
        try:
            self._run(opened_person_id, save)
        finally:
            self._cycle.release()

    def _run(self, opened_person_id: int, save: Callable[[dict[str, Any], dict[str, Any]], bool]) -> None:
        started = monotonic()
        if started < self._next_cycle or self._stopped.is_set():
            return
        self._next_cycle = started + self.INTERVAL
        try:
            tmdb = TMDBClient.from_environment()
        except (TMDBConfigurationError, ValueError):
            logger.debug("Person refresh skipped: TMDB configuration unavailable")
            return
        credentials = (tmdb.base_url, tmdb.read_access_token)
        if credentials == self._blocked_credentials:
            return
        self._blocked_credentials = None
        self._deferred = {person_id: until for person_id, until in self._deferred.items() if until > started}
        targets = self.repository.list_due_people(
            datetime.now(timezone.utc),
            excluded_ids={opened_person_id, *self._deferred},
            limit=self.MAX_PEOPLE,
        )
        if not targets:
            return

        requests = 0
        logger.debug("Person refresh started: ids=%s", [person["id"] for person in targets])
        try:
            for person in targets:
                for attempt in range(2):
                    if self._stopped.is_set() or requests >= self.REQUEST_BUDGET:
                        return
                    try:
                        bundle = tmdb.get_person_bundle(person["tmdb_id"], background=True)
                    except TMDBBackgroundBusy:
                        logger.debug("Person refresh deferred: TMDB is busy")
                        return
                    except TMDBAPIError as error:
                        requests += 1
                        status = error.status_code
                        if status == 429:
                            self._rate_limit_streak = min(self._rate_limit_streak + 1, 6)
                            delay = retry_after_seconds(error.retry_after)
                            if delay is None:
                                delay = min(3600, self.INTERVAL * 2 ** (self._rate_limit_streak - 1) + uniform(0, 10))
                            self._next_cycle = max(self._next_cycle, monotonic() + delay)
                            logger.info("Person refresh rate limited: retry in %.0fs", self._next_cycle - monotonic())
                            return
                        if status in (401, 403):
                            self._blocked_credentials = credentials
                            logger.warning("Person refresh paused: TMDB rejected credentials (%s)", status)
                            return
                        if attempt == 0 and (status is None or status >= 500):
                            if self._stopped.wait(uniform(0.25, 0.5)):
                                return
                            continue
                        self._deferred[person["id"]] = monotonic() + (86400 if status == 404 else 900)
                        logger.info("Person refresh failed: id=%s status=%s", person["id"], status)
                        break
                    else:
                        requests += 1
                        self._rate_limit_streak = 0
                        if self._stopped.is_set():
                            return
                        try:
                            saved = save(person, bundle)
                        except SQLiteError as error:
                            saved = False
                            logger.warning("Person refresh write failed: id=%s error=%s", person["id"], type(error).__name__)
                        self._deferred[person["id"]] = monotonic() + (self.INTERVAL if saved else 900)
                        logger.debug("Person refresh result: id=%s saved=%s", person["id"], saved)
                        break
        finally:
            logger.debug("Person refresh finished: requests=%s", requests)
