import json
from collections.abc import Callable
from pathlib import Path
from threading import Lock

from app.core.cancellation import OperationCancelled
from app.clients.tmdb import TMDBClient
from app.repositories.movies import MOVIE_AVAILABILITY_SQL, MovieRepository
from app.services.media_scan import MediaCopy, scan_media
from app.services.media_sync_metadata import fill_sync_metadata


sync_lock = Lock()


def read_media_sync_settings(movies: MovieRepository) -> dict:
    with movies.database.connect() as connection:
        row = connection.execute("SELECT root, excluded FROM media_sync_settings WHERE id = 1").fetchone()
    return {"root": row["root"], "excluded": json.loads(row["excluded"])} if row else {"root": "", "excluded": []}


def sync_media(
    movies: MovieRepository, root: Path, excluded: tuple[Path, ...],
    *, progress: Callable[[str | dict], None] | None = None, cancelled: Callable[[], bool] = lambda: False,
    metadata_client: Callable[[], TMDBClient] | None = None,
) -> dict:
    report = progress or (lambda _: None)

    def checkpoint() -> None:
        if cancelled():
            raise OperationCancelled()

    def found(copy: MediaCopy) -> None:
        report({"item": {"name": copy.name, "standard": copy.cl_id is not None}})

    checkpoint()
    report({"phase": "scanning", "processed": 0})
    root = root.resolve()
    scan = scan_media(root, excluded=excluded, checkpoint=checkpoint, on_copy=found)
    checkpoint()
    if scan.errors:
        for path, error in scan.errors.items():
            report(f"Не удалось прочитать {path}. {error}")
        return {"matched": 0, "pending": [], "errors": scan.errors}
    report({"phase": "matching", "processed": 0})

    with movies.database.connect() as connection:
        ids = {row["id"] for row in connection.execute("SELECT id FROM movies")}

    matched: list[tuple[MediaCopy, int]] = []
    pending = []
    uncatalogued = []
    for index, copy in enumerate(scan.copies, 1):
        checkpoint()
        relative = Path(copy.path).relative_to(root)
        if not copy.cl_id or (movie_id := int(copy.cl_id[3:])) not in ids:
            reason = "unknown_id" if copy.cl_id else "invalid_name"
            uncatalogued.append({"name": copy.name, "path": relative.as_posix(), "reason": reason})
            description = "Идентификатор не найден в каталоге" if copy.cl_id else "Имя вне стандарта"
            pending.append(f"{relative} — {description}")
        elif copy.status == "unknown":
            pending.append(f"{relative} — Неполная структура диска")
        else:
            matched.append((copy, movie_id))
        if index == len(scan.copies) or index % 10 == 0:
            report({"phase": "matching", "processed": index})

    excluded_paths = {(root / path).resolve() for path in excluded}
    excluded_paths.update(map(Path, scan.skipped_links))
    observed_paths = {Path(copy.path) for copy, _ in matched}
    report({"phase": "saving", "processed": len(scan.copies)})
    checkpoint()
    with movies.database.connect() as connection:
        connection.execute("BEGIN IMMEDIATE")
        obsolete = []
        lost_downloads = set()
        limited = False
        for row in connection.execute(
            "SELECT id, movie_id, file_path, status, observation, file_format FROM movie_files "
            "WHERE scan_root IS NOT NULL AND file_path IS NOT NULL"
        ):
            checkpoint()
            path = Path(row["file_path"])
            if path not in observed_paths and (not path.is_relative_to(root) or any(
                path.is_relative_to(skip) or (row["file_format"] in {"dvd", "bluray", "folder"} and skip.is_relative_to(path))
                for skip in excluded_paths
            )):
                if row["observation"] == "copy":
                    limited = True
                continue
            obsolete.append((row["id"],))
            if row["observation"] == "copy" and row["status"] == "downloading":
                lost_downloads.add(row["movie_id"])

        checkpoint()
        def checked(rows):
            for row in rows:
                checkpoint()
                yield row

        connection.executemany("DELETE FROM movie_files WHERE id = ?", checked(obsolete))
        connection.executemany(
            "INSERT INTO movie_files (movie_id, file_path, file_name, file_format, status, scan_root, observation) "
            "VALUES (?, ?, ?, ?, ?, ?, 'copy')",
            checked((movie_id, copy.path, copy.name, copy.kind, copy.status, str(root)) for copy, movie_id in matched),
        )
        connection.executemany(
            "DELETE FROM movie_files WHERE movie_id = ? AND observation = 'interrupted'",
            checked((movie_id,) for movie_id in {movie_id for _, movie_id in matched}),
        )
        connection.executemany(
            "INSERT OR IGNORE INTO movie_files (movie_id, status, observation) "
            "SELECT ?, 'missing', 'interrupted' WHERE NOT EXISTS "
            "(SELECT 1 FROM movie_files WHERE movie_id = ? AND observation = 'copy' "
            "AND status IN ('available','downloading'))",
            checked((movie_id, movie_id) for movie_id in lost_downloads),
        )
        counts = dict.fromkeys(("available", "downloading"), 0)
        for row in connection.execute(
            f"""SELECT {MOVIE_AVAILABILITY_SQL} AS availability, COUNT(*) AS count
                FROM movies m GROUP BY availability""",
        ):
            if row["availability"] in counts:
                counts[row["availability"]] = row["count"]
        checkpoint()  # Cancellation here rolls back the entire reconciliation.
    if limited:
        report("Для копий вне проверенной области сохранено последнее подтверждённое состояние.")

    summary = {"counts": counts, "uncatalogued": uncatalogued, "limited": limited}
    ready_ids = {movie_id for copy, movie_id in matched if copy.status == "available"}
    if metadata_client is not None and ready_ids:
        report({"phase": "metadata", "processed": len(scan.copies), "limited": limited})
        checkpoint()
        metadata = fill_sync_metadata(movies, ready_ids, metadata_client, report, checkpoint)
        if any(metadata.values()):
            summary["metadata"] = metadata
    report({"phase": "done", "processed": len(scan.copies), "limited": limited})
    return {"matched": len(matched), "pending": pending, "errors": {}, "summary": summary}
