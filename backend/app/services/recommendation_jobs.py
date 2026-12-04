from __future__ import annotations

from datetime import datetime, timedelta, timezone
from threading import Event, RLock, Thread
from typing import Callable
from uuid import uuid4

from app.core.cancellation import OperationCancelled
from app.schemas.recommendations import RecommendationResponse


class RecommendationJobNotFoundError(KeyError):
    pass


class RecommendationJobConflictError(ValueError):
    pass


class RecommendationJobManager:
    TTL = timedelta(hours=24)

    def __init__(
        self,
        *,
        runner_handles_cancellation: bool = False,
        created_message: str = "Задача подбора создана.",
        running_message: str = "Подбор запущен.",
        completed_message: str = "Подбор завершён.",
        cancelled_message: str = "Подбор остановлен пользователем.",
    ) -> None:
        self.runner_handles_cancellation = runner_handles_cancellation
        self._jobs: dict[str, dict] = {}
        self._lock = RLock()
        self.created_message = created_message
        self.running_message = running_message
        self.completed_message = completed_message
        self.cancelled_message = cancelled_message

    def start(
        self,
        runner: Callable[
            [Callable[[str], None], Callable[[], bool]],
            RecommendationResponse,
        ],
        *,
        fingerprint: str | None = None,
        request_key: str | None = None,
    ) -> dict:
        job_id = uuid4().hex
        with self._lock:
            self._discard_expired()
            if request_key is not None:
                existing = self.find_by_request_key(request_key, fingerprint)
                if existing is not None:
                    return existing
            if fingerprint is not None:
                for job in self._jobs.values():
                    if job["fingerprint"] == fingerprint and job["status"] in {"pending", "running"}:
                        if request_key is not None:
                            job["request_keys"].add(request_key)
                        return self._public(job)
            self._jobs[job_id] = {
                "job_id": job_id,
                "status": "pending",
                "logs": [],
                "result": None,
                "error": None,
                "cancel_event": Event(),
                "created_at": datetime.now(timezone.utc),
                "fingerprint": fingerprint,
                "request_keys": {request_key} if request_key is not None else set(),
            }
            self._append_log(self._jobs[job_id], self.created_message)
        try:
            Thread(
                target=self._run,
                args=(job_id, runner),
                daemon=True,
                name=f"recommendation-{job_id[:8]}",
            ).start()
        except RuntimeError as error:
            with self._lock:
                job = self._jobs[job_id]
                job.update(status="failed", error="Не удалось запустить фоновую задачу.")
                self._append_log(job, f"{job['error']} {error}")
        return self.get(job_id)

    def find_by_request_key(self, request_key: str, fingerprint: str | None) -> dict | None:
        with self._lock:
            self._discard_expired()
            for job in self._jobs.values():
                if request_key in job["request_keys"]:
                    if job["fingerprint"] != fingerprint:
                        raise RecommendationJobConflictError(request_key)
                    return self._public(job)
            return None

    def active(self) -> dict | None:
        with self._lock:
            for job in reversed(self._jobs.values()):
                if job["status"] in {"pending", "running"}:
                    return self._public(job)
            return None

    def get(self, job_id: str, *, after: int | None = None) -> dict:
        with self._lock:
            self._discard_expired()
            job = self._jobs.get(job_id)
            if job is None:
                raise RecommendationJobNotFoundError(job_id)
            return self._public(job, after)

    def cancel(self, job_id: str) -> dict:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                raise RecommendationJobNotFoundError(job_id)
            if job["status"] in {"pending", "running"} and not job["cancel_event"].is_set():
                job["cancel_event"].set()
                self._append_log(
                    job,
                    "Запрошена остановка.",
                )
            return self._public(job)

    def _run(self, job_id: str, runner: Callable) -> None:
        with self._lock:
            job = self._jobs[job_id]
            job["status"] = "running"
            self._append_log(job, self.running_message)

        def progress(message: str | dict) -> None:
            with self._lock:
                current = self._jobs.get(job_id)
                if isinstance(message, dict):
                    if "item" in message:
                        current.setdefault("items", []).append(message["item"])
                    else:
                        current["progress"] = message
                else:
                    self._append_log(current, message)

        def cancelled() -> bool:
            with self._lock:
                current = self._jobs.get(job_id)
                return current is None or current["cancel_event"].is_set()

        try:
            if not self.runner_handles_cancellation and cancelled():
                raise OperationCancelled()
            result = runner(progress, cancelled)
            if not self.runner_handles_cancellation and cancelled():
                raise OperationCancelled()
        except OperationCancelled:
            with self._lock:
                job = self._jobs[job_id]
                job["status"] = "cancelled"
                self._append_log(job, self.cancelled_message)
        except Exception as error:
            with self._lock:
                job = self._jobs[job_id]
                job["status"] = "failed"
                job["error"] = str(error) or error.__class__.__name__
                self._append_log(job, f"Ошибка: {job['error']}")
        else:
            with self._lock:
                job = self._jobs[job_id]
                if not self.runner_handles_cancellation and job["cancel_event"].is_set():
                    job["status"] = "cancelled"
                    self._append_log(job, self.cancelled_message)
                else:
                    job["status"] = "completed"
                    job["result"] = result
                    self._append_log(job, self.completed_message)

    @staticmethod
    def _append_log(job: dict, message: str) -> None:
        job["logs"].append(
            {
                "sequence": len(job["logs"]) + 1,
                "created_at": datetime.now(timezone.utc).isoformat(),
                "message": message,
            }
        )

    def _public(self, job: dict, after: int | None = None) -> dict:
        snapshot = {
            "job_id": job["job_id"],
            "status": job["status"],
            "logs": job["logs"][-3:] if self.runner_handles_cancellation else list(job["logs"]),
            "result": job["result"],
            "error": job["error"],
        }

        if self.runner_handles_cancellation:
            if job["cancel_event"].is_set() and job["status"] in {"pending", "running"}:
                snapshot["status"] = "stopping"
            items = job.get("items", [])
            if after is not None and after + 200 < len(items):
                snapshot["result"] = None
            offset = after or 0
            snapshot.update(progress=job.get("progress", {"phase": "scanning", "processed": 0}),
                            discovered=len(items), items=items[offset:offset + 200])
        return snapshot

    def cancel_active(self) -> None:
        with self._lock:
            for job in self._jobs.values():
                if job["status"] in {"pending", "running"}:
                    job["cancel_event"].set()

    def _discard_expired(self) -> None:
        cutoff = datetime.now(timezone.utc) - self.TTL
        expired = [
            job_id
            for job_id, job in self._jobs.items()
            if job["created_at"] < cutoff
            and job["status"] in {"completed", "failed", "cancelled"}
        ]
        for job_id in expired:
            del self._jobs[job_id]
