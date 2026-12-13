from __future__ import annotations

import json
import logging
import sqlite3
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass
from os import getenv
from threading import Event, Thread
from time import time
from typing import Any
from uuid import uuid4

from app.database import MovieDatabase
from app.repositories.movies import LOCAL_LIBRARY_OWNER_ID, MovieRepository, record_preset_builder_watch


logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class PresetBuilderJob:
    id: str
    owner_id: int
    lease_token: str
    attempt: int
    snapshot: dict[str, Any]


PresetPublication = Callable[[sqlite3.Connection], None]
PresetGenerator = Callable[[PresetBuilderJob], PresetPublication]


class PresetBuilderJobs:
    WATCH_THRESHOLD = 5
    MAX_ATTEMPTS = 3
    LEASE_SECONDS = 90
    POLL_SECONDS = 15

    def __init__(self, database: MovieDatabase, *, minimum_watched: int | None = None, clock: Callable[[], float] = time) -> None:
        self.database = database
        self.owner_id = LOCAL_LIBRARY_OWNER_ID
        if minimum_watched is None:
            try:
                minimum_watched = max(1, int(getenv("CINELIBRARY_PRESET_MIN_WATCHED", "5")))
            except ValueError:
                logger.warning("Invalid CINELIBRARY_PRESET_MIN_WATCHED. Using 5.")
                minimum_watched = 5
        self.minimum_watched = minimum_watched
        self.clock = clock
        self._wake = Event()
        self._stop = Event()
        self._thread: Thread | None = None

    def schedule(self) -> str | None:
        with closing(self.database.connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            previous = connection.execute(
                """SELECT status, watch_through FROM preset_builder_jobs
                   WHERE owner_id = ? ORDER BY rowid DESC LIMIT 1""", (self.owner_id,),
            ).fetchone()
            if previous and previous["status"] in {"queued", "running"}:
                return None
            checkpoint = connection.execute(
                """SELECT COALESCE(MAX(watch_through), 0) FROM preset_builder_jobs
                   WHERE owner_id = ? AND status = 'succeeded'""", (self.owner_id,),
            ).fetchone()[0]
            new_watches = connection.execute(
                """SELECT id, media_type, tmdb_id FROM preset_builder_watches
                   WHERE owner_id = ? AND source = 'manual' AND id > ? ORDER BY id""",
                (self.owner_id, checkpoint),
            ).fetchall()
            if previous and len(new_watches) < self.WATCH_THRESHOLD:
                return None
            if previous and previous["status"] == "failed" and sum(
                row["id"] > previous["watch_through"] for row in new_watches
            ) < self.WATCH_THRESHOLD:
                return None

            works = MovieRepository.preset_builder_library(connection, self.owner_id)
            if previous is None:
                known = {
                    (row["media_type"], row["tmdb_id"]) for row in connection.execute(
                        "SELECT media_type, tmdb_id FROM preset_builder_watches WHERE owner_id = ?", (self.owner_id,),
                    )
                }
                for work in works:
                    identity = work["mediaType"], work["tmdbId"]
                    if identity not in known:
                        record_preset_builder_watch(connection, self.owner_id, identity, "baseline")
            eligible = [work for work in works if work["genres"] or work["overview"].strip()]
            if len(eligible) < self.minimum_watched:
                return None

            snapshot = {
                "watched": eligible,
                "watchEvents": [{"id": row["id"], "mediaType": row["media_type"], "tmdbId": row["tmdb_id"]} for row in new_watches],
            }
            job_id = uuid4().hex
            now = int(self.clock())
            connection.execute(
                """INSERT INTO preset_builder_jobs
                   (id, owner_id, status, snapshot_json, watch_through, created_at, available_at)
                   VALUES (?, ?, 'queued', ?, ?, ?, ?)""",
                (job_id, self.owner_id, json.dumps(snapshot, ensure_ascii=False),
                 new_watches[-1]["id"] if new_watches else checkpoint, now, now),
            )
            logger.info("Queued preset generation %s for %s new watches", job_id, len(new_watches))
            return job_id

    def claim(self) -> PresetBuilderJob | None:
        with closing(self.database.connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            now = int(self.clock())
            connection.execute(
                """UPDATE preset_builder_jobs SET status = 'failed', finished_at = ?,
                       lease_token = NULL, lease_until = NULL, last_error = 'LeaseExpired'
                   WHERE owner_id = ? AND status = 'running' AND lease_until <= ? AND attempts >= ?""",
                (now, self.owner_id, now, self.MAX_ATTEMPTS),
            )
            token = uuid4().hex
            row = connection.execute(
                """UPDATE preset_builder_jobs SET status = 'running', attempts = attempts + 1,
                       started_at = COALESCE(started_at, ?), lease_token = ?, lease_until = ?
                   WHERE owner_id = ? AND attempts < ? AND (
                       (status = 'queued' AND available_at <= ?) OR (status = 'running' AND lease_until <= ?)
                   )
                   RETURNING id, owner_id, attempts, snapshot_json""",
                (now, token, now + self.LEASE_SECONDS, self.owner_id, self.MAX_ATTEMPTS, now, now),
            ).fetchone()
            if row is None:
                return None
            return PresetBuilderJob(row["id"], row["owner_id"], token, row["attempts"], json.loads(row["snapshot_json"]))

    def complete(self, job: PresetBuilderJob, publish: PresetPublication) -> bool:
        with closing(self.database.connect()) as connection, connection:
            now = int(self.clock())
            result = connection.execute(
                """UPDATE preset_builder_jobs SET status = 'succeeded', finished_at = ?,
                       lease_token = NULL, lease_until = NULL, last_error = NULL
                   WHERE id = ? AND owner_id = ? AND status = 'running' AND lease_token = ? AND lease_until > ?""",
                (now, job.id, self.owner_id, job.lease_token, now),
            )
            if not result.rowcount:
                return False
            publish(connection)
            logger.info("Completed preset generation %s", job.id)
            return True

    def renew(self, job: PresetBuilderJob) -> bool:
        now = int(self.clock())
        with closing(self.database.connect()) as connection, connection:
            result = connection.execute(
                """UPDATE preset_builder_jobs SET lease_until = ?
                   WHERE id = ? AND owner_id = ? AND status = 'running' AND lease_token = ? AND lease_until > ?""",
                (now + self.LEASE_SECONDS, job.id, self.owner_id, job.lease_token, now),
            )
            return bool(result.rowcount)

    def fail(self, job: PresetBuilderJob, error: Exception) -> None:
        now = int(self.clock())
        terminal = job.attempt >= self.MAX_ATTEMPTS
        error_type = type(error).__name__
        with closing(self.database.connect()) as connection, connection:
            result = connection.execute(
                """UPDATE preset_builder_jobs SET status = ?, available_at = ?, finished_at = ?,
                       lease_token = NULL, lease_until = NULL, last_error = ?
                   WHERE id = ? AND owner_id = ? AND status = 'running' AND lease_token = ?""",
                ("failed" if terminal else "queued", now + 30 * 2 ** (job.attempt - 1), now if terminal else None,
                 error_type, job.id, self.owner_id, job.lease_token),
            )
            if result.rowcount:
                logger.warning("Preset generation %s attempt %s failed (%s)", job.id, job.attempt, error_type)

    def retry_failed(self, job_id: str) -> bool:
        with closing(self.database.connect()) as connection, connection:
            result = connection.execute(
                """UPDATE preset_builder_jobs SET status = 'queued', attempts = 0, started_at = NULL,
                       finished_at = NULL, available_at = ?
                   WHERE id = ? AND owner_id = ? AND status = 'failed' AND id = (
                       SELECT id FROM preset_builder_jobs WHERE owner_id = ? ORDER BY rowid DESC LIMIT 1
                   )""",
                (int(self.clock()), job_id, self.owner_id, self.owner_id),
            )
        self.wake()
        return bool(result.rowcount)

    def run_once(self, generator: PresetGenerator | None = None, *, ready: Callable[[], bool] | None = None) -> None:
        self.schedule()
        if generator is None or (ready is not None and not ready()) or (job := self.claim()) is None:
            return

        done = Event()

        def renew_while_running() -> None:
            while not done.wait(self.LEASE_SECONDS / 3) and not self._stop.is_set():
                try:
                    if not self.renew(job):
                        return
                except sqlite3.Error:
                    logger.warning("Could not renew the lease for preset generation %s", job.id)

        heartbeat = Thread(target=renew_while_running, name="preset-builder-lease", daemon=True)
        heartbeat.start()
        try:
            publish = generator(job)
            if not self._stop.is_set() and self.complete(job, publish):
                self.wake()
        except Exception as error:
            self.fail(job, error)
        finally:
            done.set()
            heartbeat.join(timeout=2)

    def start(self, generator: PresetGenerator | None = None, *, ready: Callable[[], bool] | None = None) -> None:
        if self._thread is not None:
            return

        def worker() -> None:
            while not self._stop.is_set():
                self._wake.wait(self.POLL_SECONDS)
                self._wake.clear()
                if self._stop.is_set():
                    break
                try:
                    self.run_once(generator, ready=ready)
                except Exception as error:
                    logger.warning("Preset builder queue unavailable (%s)", type(error).__name__)

        self._thread = Thread(target=worker, name="preset-builder", daemon=True)
        self._thread.start()
        if generator is not None and (ready is None or ready()):
            self.wake()

    def wake(self) -> None:
        self._wake.set()

    def stop(self) -> None:
        self._stop.set()
        self.wake()
        if self._thread is not None:
            self._thread.join(timeout=2)
