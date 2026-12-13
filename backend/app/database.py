from __future__ import annotations

import os
import sqlite3
from contextlib import closing
from pathlib import Path, PureWindowsPath
from tempfile import NamedTemporaryFile

from app.services.media_scan import copy_cl_id


PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATABASE_PATH = PROJECT_ROOT / "data" / "movies.db"
SQL_DIR = Path(__file__).resolve().parent / "sql"


def unicode_casefold(value: str | None) -> str:
    return value.casefold() if value is not None else ""


def resolve_database_path() -> Path:
    configured_path = os.getenv("CINELIBRARY_MOVIE_DB")
    return Path(configured_path) if configured_path else DEFAULT_DATABASE_PATH


class MovieDatabase:
    def __init__(self, path: Path | str | None = None) -> None:
        self.path = Path(path) if path is not None else resolve_database_path()

    def connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path)
        connection.row_factory = sqlite3.Row
        connection.create_function(
            "CASEFOLD", 1, unicode_casefold, deterministic=True
        )
        connection.execute("PRAGMA foreign_keys = ON")
        return connection

    def initialize(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as connection:
            upgrading = self._migration_applied(connection, 1)
            for migration_path in sorted(SQL_DIR.glob("[0-9][0-9][0-9]_*.sql")):
                version = int(migration_path.name.split("_", 1)[0])
                if self._migration_applied(connection, version):
                    continue
                if upgrading and version in (16, 19, 20, 21, 22, 23, 24, 25):
                    with NamedTemporaryFile(dir=self.path.parent, prefix=f"{self.path.name}.pre-{version:03d}-",
                                            suffix=".bak", delete=False) as backup:
                        backup_path = backup.name
                    with closing(sqlite3.connect(backup_path)) as destination:
                        connection.backup(destination)
                if version == 16:
                    connection.create_function("SCANNED_CL", 2, lambda path, kind:
                                               copy_cl_id(PureWindowsPath(path).name, kind) if path else None)
                connection.executescript(migration_path.read_text(encoding="utf-8"))
            if self._migration_applied(connection, 23):
                from app.repositories.recommendation_presets import migrate_legacy_presets

                migrate_legacy_presets(connection)

    def seed(self, seed_path: Path | str) -> None:
        with self.connect() as connection:
            connection.executescript(Path(seed_path).read_text(encoding="utf-8"))

    @staticmethod
    def _migration_applied(
        connection: sqlite3.Connection, version: int
    ) -> bool:
        table_exists = connection.execute(
            """
            SELECT 1 FROM sqlite_master
            WHERE type = 'table' AND name = 'schema_migrations'
            """
        ).fetchone()
        if not table_exists:
            return False
        return connection.execute(
            "SELECT 1 FROM schema_migrations WHERE version = ?", (version,)
        ).fetchone() is not None
