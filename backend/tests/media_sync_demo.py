"""Offline media-sync fixture. From backend: python -m tests.media_sync_demo personal"""

import argparse
import gc
import signal
import socket
from contextlib import closing, contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import uvicorn
from fastapi import Request
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles

from app.database import MovieDatabase
from app.main import create_app


SCOPES = ("personal", "shared", "reserved")
MEDIA_NAME = "Леди в фургоне - The Lady in the Van (2015) [CL-000179].mkv.!qB"
SYNC_ROUTE = "/api/agents/movie-librarian-1/media-sync"
DIST = Path(__file__).resolve().parents[2] / "frontend" / "dist"


@contextmanager
def loopback_only():
    connect = socket.socket.connect

    def local_connect(sock, address):
        # On Windows asyncio uses a loopback TCP socket pair to wake its event loop.
        if not isinstance(address, tuple) or address[0] not in ("127.0.0.1", "::1"):
            raise AssertionError(f"External connection in media-sync fixture: {address!r}")
        return connect(sock, address)

    with patch.object(socket.socket, "connect", local_connect):
        yield


def prepare_case(directory: Path, scope: str) -> MovieDatabase:
    if scope not in SCOPES:
        raise ValueError(f"Unknown fixture scope: {scope}")
    db = MovieDatabase(directory / "demo.db")
    if db.path.exists():
        raise FileExistsError(db.path)
    root = directory / "media"
    root.mkdir()
    (root / MEDIA_NAME).touch()
    db.initialize()
    with closing(db.connect()) as connection, connection:
        connection.execute(
            "INSERT INTO movies (id, title, original_title, release_year) VALUES (179, ?, ?, 2015)",
            ("Леди в фургоне", "The Lady in the Van"),
        )
        if scope != "reserved":
            connection.execute(
                "INSERT INTO movie_user_data (movie_id, library_owner_id) VALUES (179, ?)",
                (1 if scope == "personal" else None,),
            )
        connection.execute(
            "INSERT INTO media_sync_settings (id, root, excluded) VALUES (1, ?, '[]')", (str(root),)
        )
    return db


def browser_app(db: MovieDatabase):
    app = create_app(db.path)

    @app.middleware("http")
    async def isolate_fixture(request: Request, call_next):
        path = request.url.path
        if path == f"{SYNC_ROUTE}/folders" or (
            request.method != "GET" and (request.method, path) != ("POST", f"{SYNC_ROUTE}/jobs")
        ):
            return Response(status_code=405)
        response = await call_next(request)
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:"
        )
        return response

    app.mount("/", StaticFiles(directory=DIST, html=True), name="demo-ui")
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scope", choices=SCOPES)
    parser.add_argument("--port", type=int, default=18091)
    args = parser.parse_args()
    if not (DIST / "index.html").is_file():
        parser.error("Build frontend first.")
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    if hasattr(signal, "SIGBREAK"):
        signal.signal(signal.SIGBREAK, signal.default_int_handler)
    with TemporaryDirectory(prefix="cinelibrary-media-sync-") as directory:
        db = prepare_case(Path(directory), args.scope)
        print(f"{args.scope} | SQLite: {db.path} | http://127.0.0.1:{args.port}/index.html", flush=True)
        try:
            with loopback_only():
                uvicorn.run(browser_app(db), host="127.0.0.1", port=args.port)
        finally:
            gc.collect()


if __name__ == "__main__":
    main()
