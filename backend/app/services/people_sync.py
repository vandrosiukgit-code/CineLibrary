from __future__ import annotations

from typing import Any
from unicodedata import normalize

from app.clients.tmdb import TMDBAPIError, TMDBClient
from app.repositories.people import PeopleRepository


class PeopleSynchronizer:
    WRITER_JOBS = {"Screenplay", "Writer", "Story"}
    COMPOSER_JOBS = {"Original Music Composer", "Music"}

    def __init__(self, tmdb: TMDBClient, repository: PeopleRepository) -> None:
        self.tmdb = tmdb
        self.repository = repository

    def sync_all(self) -> dict[str, Any]:
        summary = self._empty_summary()
        for movie in self.repository.list_movie_targets():
            self._merge(summary, self.sync_movie(movie["id"], movie["tmdb_id"]))
        return summary

    def sync_movie(self, movie_id: int, tmdb_id: int) -> dict[str, Any]:
        summary = self._empty_summary()
        try:
            credits = self.tmdb.get_movie_credits(tmdb_id)
        except TMDBAPIError as error:
            summary["failures"].append(f"Movie {tmdb_id}: {error}")
            return summary

        summary["movies_processed"] = 1
        for credit in self.selected_credits(credits):
            tmdb_person_id = credit["tmdb_person_id"]
            person = self.repository.find_by_tmdb_id(tmdb_person_id)
            if person is None or self.repository.refresh_is_due(person):
                try:
                    profile = self.tmdb.get_person_profile(tmdb_person_id)
                    person_id, created = self.repository.upsert_person(profile)
                except (TMDBAPIError, KeyError, TypeError, ValueError) as error:
                    summary["failures"].append(
                        f"Person {tmdb_person_id}: {error}"
                    )
                    continue
                key = "people_created" if created else "people_refreshed"
                summary[key] += 1
            else:
                person_id = person["id"]
                summary["people_skipped"] += 1

            self.repository.link_movie_credit(movie_id, person_id, credit)
            summary["links_updated"] += 1
        return summary

    def resolve_credit(self, movie_id: int, credit_id: int, tmdb_id: int, stored: dict[str, Any]) -> int | None:
        def normalized(value: str) -> str:
            return " ".join(normalize("NFKC", value).casefold().split())

        response = self.tmdb.get_movie_credits(tmdb_id)
        saved_credit_id = stored["tmdb_credit_id"]
        if saved_credit_id:
            response = {
                group: [entry for entry in response.get(group, []) if entry.get("credit_id") == saved_credit_id]
                for group in ("cast", "crew")
            }
        names = {normalized(stored["canonical_name"]), normalized(stored["display_name"])} - {""}
        candidates = {}
        for credit in self.selected_credits(response, actor_limit=None):
            if credit["credit_type"] != stored["credit_type"]:
                continue
            person_id = credit["tmdb_person_id"]
            if type(person_id) is not int or person_id <= 0:
                continue
            aliases = {normalized(name) for name in (credit["name"], credit["original_name"]) if isinstance(name, str)}
            if saved_credit_id or not names.isdisjoint(aliases):
                candidates[person_id] = credit
        if len(candidates) != 1:
            return None
        tmdb_person_id, matched_credit = next(iter(candidates.items()))
        person = self.repository.find_by_tmdb_id(tmdb_person_id)
        if person is None:
            profile = self.tmdb.get_person_profile(tmdb_person_id)
            if (
                type(profile.get("id")) is not int or profile["id"] != tmdb_person_id
                or not isinstance(profile.get("name"), str) or not profile["name"].strip()
            ):
                raise TMDBAPIError("TMDB returned an invalid person profile")
            person_id, _ = self.repository.upsert_person(profile)
        else:
            person_id = person["id"]
        return self.repository.attach_movie_credit(movie_id, credit_id, person_id, matched_credit)

    def selected_credits(self, credits: dict[str, Any], *, actor_limit: int | None = 10) -> list[dict[str, Any]]:
        result: list[dict[str, Any]] = []
        seen: set[tuple[int, str]] = set()
        actors = sorted(
            credits.get("cast", []), key=lambda item: item.get("order", 9999)
        )
        for order, person in enumerate(actors[:actor_limit]):
            self._append(result, seen, person, "actor", order)

        roles = {
            "director": {"Director"},
            "producer": {"Producer"},
            "writer": self.WRITER_JOBS,
            "composer": self.COMPOSER_JOBS,
        }
        for role, jobs in roles.items():
            role_order = 0
            for person in credits.get("crew", []):
                if person.get("job") not in jobs:
                    continue
                if self._append(result, seen, person, role, role_order):
                    role_order += 1
        return result

    @staticmethod
    def _append(
        result: list[dict[str, Any]],
        seen: set[tuple[int, str]],
        person: dict[str, Any],
        role: str,
        order: int,
    ) -> bool:
        person_id = person.get("id")
        name = person.get("name") or person.get("original_name")
        if not person_id or not name or (person_id, role) in seen:
            return False
        seen.add((person_id, role))
        result.append(
            {
                "tmdb_person_id": person_id,
                "name": name,
                "original_name": person.get("original_name"),
                "credit_type": role,
                "sort_order": order,
                "credit_id": person.get("credit_id"),
                "character": person.get("character") if role == "actor" else None,
                "department": person.get("department"),
                "job": person.get("job"),
            }
        )
        return True

    @staticmethod
    def _empty_summary() -> dict[str, Any]:
        return {
            "movies_processed": 0,
            "people_created": 0,
            "people_refreshed": 0,
            "people_skipped": 0,
            "links_updated": 0,
            "failures": [],
        }

    @staticmethod
    def _merge(target: dict[str, Any], source: dict[str, Any]) -> None:
        for key in (
            "movies_processed",
            "people_created",
            "people_refreshed",
            "people_skipped",
            "links_updated",
        ):
            target[key] += source[key]
        target["failures"].extend(source["failures"])
