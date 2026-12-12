from fastapi.testclient import TestClient

from app.clients.tmdb import TMDBClient
from app.main import create_app


def test_opening_movie_credit_resolves_only_selected_person(tmp_path, monkeypatch):
    calls = []
    cast = [
        {"id": 99, "name": "Same Name", "credit_id": "same1", "order": 0},
        {"id": 98, "name": "Same Name", "credit_id": "same2", "order": 1},
        {"id": 97, "name": "Different Profile", "credit_id": "wrong", "order": 2},
        {"id": 101, "name": "Localized Name", "original_name": "Selected Name", "credit_id": "target", "order": 3},
    ]

    def transport(url, _headers, _timeout):
        path = url.split("?", 1)[0].removeprefix("https://api.themoviedb.org/3")
        calls.append(path)
        if path == "/movie/50/credits":
            return {"cast": cast, "crew": [{"id": 102, "name": "Selected Name", "job": "Director"}]}
        if path == "/person/97":
            return {"id": 96, "name": "Wrong person"}
        if path == "/person/101":
            return {"id": 101, "name": "Selected Name"}
        if path == "/person/101/combined_credits":
            return {"cast": [], "crew": []}
        raise AssertionError(path)

    monkeypatch.setattr(TMDBClient, "from_environment", lambda: TMDBClient("mock", transport=transport))
    app = create_app(tmp_path / "movies.db")
    with TestClient(app) as client:
        repo = app.state.people_repository
        with repo.database.connect() as db:
            db.execute(
                "INSERT INTO movies (id, title, original_title, release_year, tmdb_id) VALUES (1, 'Film', 'Film', 2020, 50)"
            )
            db.execute("INSERT INTO movies (id, title, original_title, release_year) VALUES (2, 'Other', 'Other', 2020)")
            db.execute(
                """INSERT INTO movie_files(movie_id,file_path,file_format,scan_root,status,observation)
                   VALUES (1,'D:/demo/film.mkv','video','D:/demo','available','copy')"""
            )
            db.executemany(
                """INSERT INTO movie_credits (id, movie_id, canonical_name, display_name, credit_type, sort_order)
                   VALUES (?, ?, ?, ?, 'actor', 0)""",
                [(10, 1, "  SELECTED Name  ", "Selected Name"), (11, 1, "Same Name", "Same Name"),
                 (12, 1, "Different Profile", "Different Profile"), (13, 2, "Other", "Other")],
            )

        assert client.post("/api/movies/2/credits/10/person").status_code == 404
        assert client.post("/api/movies/2/credits/13/person").status_code == 409
        assert calls == []
        assert client.post("/api/movies/1/credits/11/person").status_code == 409
        assert calls == ["/movie/50/credits"]
        assert client.post("/api/movies/1/credits/12/person").status_code == 502
        assert repo.find_by_tmdb_id(96) is None
        response = client.post("/api/movies/1/credits/10/person")
        assert response.status_code == 200, response.text
        person_id = response.json()["personId"]
        assert calls[-2:] == ["/movie/50/credits", "/person/101"]
        assert client.get(f"/api/people/{person_id}").json()["tmdbId"] == 101
        assert calls[-1] == "/person/101/combined_credits"
        saved_calls = calls.copy()
        assert client.post("/api/movies/1/credits/10/person").json()["personId"] == person_id
        assert calls == saved_calls
        assert repo.get_movie_credit(1, 10)["tmdb_credit_id"] == "target"
        assert repo.get_movie_credit(1, 11)["person_id"] is None
        assert repo.get_movie_credit(1, 12)["person_id"] is None
        assert repo.find_by_tmdb_id(102) is None
        assert app.state.movie_repository.get_movie(1) is None
        assert app.state.movie_repository.get_movie(1, include_reserved=True)["availability"] == "available"
