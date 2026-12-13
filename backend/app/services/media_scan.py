from __future__ import annotations

import argparse
import json
import re
import stat
from collections.abc import Callable, Iterator
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Literal


VIDEO_EXTENSIONS = {".mkv", ".mp4", ".avi", ".mov", ".wmv", ".m4v", ".ts", ".m2ts", ".webm", ".mpg", ".mpeg"}
OPTICAL_DIRECTORIES = {"video_ts": "dvd", "bdmv": "bluray"}
DOWNLOAD_SUFFIX = ".!qb"
COPY_NAME = re.compile(r"(.+) - (.+) \(([1-9][0-9]{3})\) \[(CL-(?:[0-9]{6}|[1-9][0-9]{6,}))\]")
DVD_DISC_NAME = re.compile(r"Disc 0*[1-9][0-9]*", re.IGNORECASE)


@dataclass(frozen=True)
class MediaCopy:
    path: str
    name: str
    kind: str
    status: Literal["available", "downloading", "unknown"]
    cl_id: str | None


@dataclass
class ScanResult:
    copies: list[MediaCopy] = field(default_factory=list)
    errors: dict[str, str] = field(default_factory=dict)
    skipped_links: list[str] = field(default_factory=list)


def copy_cl_id(name: str, kind: str) -> str | None:
    base = name
    if kind in {"video", "iso"}:
        if base.casefold().endswith(DOWNLOAD_SUFFIX):
            base = base[:-len(DOWNLOAD_SUFFIX)]
        suffix = Path(base).suffix.lower()
        if (kind == "iso" and suffix != ".iso") or (kind == "video" and suffix not in VIDEO_EXTENSIONS):
            return None
        base = Path(base).stem
    elif kind not in {"dvd", "bluray", "folder"}:
        return None
    match = COPY_NAME.fullmatch(base)
    if match and all(part == part.strip(" .") for part in match.groups()[:2]):
        if match[4] != "CL-000000" and not re.search(r'[<>:"/\\|?*\x00-\x1f]', base):
            return match[4]
    return None


def scan_media(
    root: Path, *, excluded: tuple[Path, ...] = (), recursive: bool = True,
    checkpoint: Callable[[], None] = lambda: None, on_copy: Callable[[MediaCopy], None] | None = None,
) -> ScanResult:
    root = root.resolve()
    exclusions = {(root / path).resolve() for path in excluded}
    if any(path == root or not path.is_relative_to(root) for path in exclusions):
        raise ValueError("Исключения должны быть подпапками медиатеки")
    result = ScanResult()

    def entries(directory: Path) -> list[Path]:
        try:
            checkpoint()
            children = []
            for path in directory.iterdir():
                checkpoint()
                children.append(path)
            return sorted(children, key=lambda path: (path.name.casefold(), path.name))
        except OSError as error:
            result.errors[str(directory)] = str(error)
            return []

    def add(path: Path, kind: str, status: Literal["available", "downloading", "unknown"]) -> None:
        copy = MediaCopy(str(path), path.name, kind, status, copy_cl_id(path.name, kind))
        result.copies.append(copy)
        if on_copy:
            on_copy(copy)

    def visible(directory: Path, *, optical: bool = False) -> Iterator[tuple[Path, int]]:
        for path in entries(directory):
            checkpoint()
            if path in exclusions:
                if optical:
                    result.errors[str(path)] = "Часть оптического диска исключена из проверки"
                    continue
                if path.name.casefold() not in OPTICAL_DIRECTORIES:
                    continue
            try:
                mode = path.lstat().st_mode
                if not stat.S_ISLNK(mode) and not path.is_junction():
                    yield path, mode
                elif optical:
                    result.errors[str(path)] = "Часть оптического диска доступна только по ссылке"
                else:
                    result.skipped_links.append(str(path))
            except OSError as error:
                result.errors[str(path)] = str(error)

    def directory_files(
        directory: Path, *, optical: bool, children: list[tuple[Path, int]] | None = None,
    ) -> Iterator[Path]:
        children = list(visible(directory, optical=optical)) if children is None else children
        stack = [directory]
        while stack:
            current = stack.pop()
            for path, mode in children if current == directory else visible(current, optical=optical):
                if stat.S_ISDIR(mode):
                    stack.append(path)
                elif stat.S_ISREG(mode):
                    yield path

    def optical_status(directory: Path, kind: str) -> Literal["available", "downloading", "unknown"]:
        errors_before = len(result.errors)
        files = {path.relative_to(directory).as_posix().casefold()
                 for path in directory_files(directory, optical=True)}
        if len(result.errors) != errors_before:
            return "unknown"
        if any(name.endswith(DOWNLOAD_SUFFIX) for name in files):
            return "downloading"
        if kind == "dvd":
            has_vob = any(name.startswith("video_ts/") and name.endswith(".vob") for name in files)
            return "available" if "video_ts/video_ts.ifo" in files and has_vob else "unknown"
        has_stream = any(name.startswith("bdmv/stream/") and name.endswith(".m2ts") for name in files)
        return "available" if "bdmv/index.bdmv" in files and has_stream else "unknown"

    def scan_dvd_set(directory: Path, children: list[tuple[Path, int]]) -> bool:
        if not copy_cl_id(directory.name, "dvd"):
            return False
        discs = [path for path, mode in children if stat.S_ISDIR(mode) and DVD_DISC_NAME.fullmatch(path.name)]
        if not any(
            path.name.casefold() == "video_ts" and stat.S_ISDIR(mode)
            for disc in discs for path, mode in visible(disc)
        ):
            return False

        for excluded in exclusions:
            if excluded.parent == directory and DVD_DISC_NAME.fullmatch(excluded.name):
                result.errors[str(excluded)] = "Часть оптического диска исключена из проверки"
        for skipped in map(Path, result.skipped_links):
            if skipped.parent == directory and DVD_DISC_NAME.fullmatch(skipped.name):
                result.errors[str(skipped)] = "Часть оптического диска доступна только по ссылке"

        statuses = [optical_status(disc, "dvd") for disc in discs]
        if any(Path(path).is_relative_to(directory) for path in result.errors):
            status = "unknown"
        elif "downloading" in statuses or any(
            path.name.casefold().endswith(DOWNLOAD_SUFFIX)
            for path in directory_files(directory, optical=False, children=children)
        ):
            status = "downloading"
        else:
            status = "available" if all(status == "available" for status in statuses) else "unknown"
        add(directory, "dvd", status)
        return True

    def scan_named_folder(directory: Path, children: list[tuple[Path, int]]) -> bool:
        if not copy_cl_id(directory.name, "folder"):
            return False
        dvd_indexes, dvd_streams = set(), set()
        downloading = False
        for path in directory_files(directory, optical=False, children=children):
            name = path.name.casefold()
            downloading |= name.endswith(DOWNLOAD_SUFFIX)
            if name == "video_ts.ifo":
                dvd_indexes.add(path.parent)
            elif name.endswith(".vob"):
                dvd_streams.add(path.parent)
        if dvd_indexes & dvd_streams:
            add(directory, "dvd", "downloading" if downloading else "available")
        elif downloading:
            add(directory, "folder", "downloading")
        else:
            return False
        return True

    stack = [root]
    while stack:
        directory = stack.pop()
        children = list(visible(directory))
        markers = [OPTICAL_DIRECTORIES[path.name.casefold()] for path, mode in children
                   if stat.S_ISDIR(mode) and path.name.casefold() in OPTICAL_DIRECTORIES]
        if markers:
            kind = markers[0]
            add(directory, kind, optical_status(directory, kind))
            continue
        if scan_dvd_set(directory, children):
            continue
        if scan_named_folder(directory, children):
            continue
        for path, mode in children:
            checkpoint()
            if stat.S_ISDIR(mode):
                if recursive:
                    stack.append(path)
                continue
            if not stat.S_ISREG(mode):
                continue
            name = path.name.casefold()
            downloading = name.endswith(DOWNLOAD_SUFFIX)
            suffix = Path(name.removesuffix(DOWNLOAD_SUFFIX)).suffix
            if suffix == ".iso" or suffix in VIDEO_EXTENSIONS:
                add(path, "iso" if suffix == ".iso" else "video", "downloading" if downloading else "available")
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="Проверить папку CineLibrary и вывести найденные копии в JSON.")
    parser.add_argument("root", type=Path)
    parser.add_argument("--exclude", type=Path, action="append", default=[])
    parser.add_argument("--no-recursion", action="store_true")
    args = parser.parse_args()
    try:
        result = scan_media(args.root, excluded=tuple(args.exclude), recursive=not args.no_recursion)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(json.dumps(asdict(result), ensure_ascii=False, indent=2))
    return int(bool(result.errors))


if __name__ == "__main__":
    raise SystemExit(main())
