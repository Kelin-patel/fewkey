"""Participant log storage for ``/api/logs`` (ARCHITECTURE.md sections 9-10).

Every upload becomes one JSON file::

    <log_dir>/<participantId>/S<session>/<YYYYmmdd-HHMMSS-ffffff>_<kind>[_<name>].json

(two uploads with the same microsecond, kind and name get ``<stamp>.1_...``, ``<stamp>.2_...``)

holding ``{participantId, session, kind, name, savedAt, payload}``. Path components come from the
client, so each is reduced to a safe character set before it touches the file system: no
separators and no ``..``. The participant id is the only client string that forms a whole path
component (a directory), so it alone is guarded against Windows reserved device names; ``kind``
and ``name`` only ever follow the timestamp inside a file name. ``kind`` additionally excludes
``_`` so that the file name can be parsed back unambiguously (``_`` separates kind from name).
Files are written to a temporary name and renamed into place, so a crash never leaves a truncated
JSON file under the final name.
"""

from __future__ import annotations

import json
import os
import re
import threading
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

MAX_COMPONENT_LEN = 64
_UNSAFE_ID = re.compile(r"[^A-Za-z0-9_-]+")
_UNSAFE_KIND = re.compile(r"[^A-Za-z0-9-]+")
_FILE_NAME = re.compile(
    r"^(?P<ts>\d{8}-\d{6}-\d{6})(?:\.(?P<n>\d+))?_(?P<kind>[A-Za-z0-9-]+)(?:_(?P<name>[A-Za-z0-9_-]+))?\.json$"
)
_SESSION_DIR = re.compile(r"^S(\d+)$")
# CreateFile treats these as devices regardless of extension (e.g. "CON", "nul.json").
_WINDOWS_RESERVED = frozenset(
    {"CON", "PRN", "AUX", "NUL"} | {f"COM{i}" for i in range(1, 10)} | {f"LPT{i}" for i in range(1, 10)}
)


def _sanitize(value: str, unsafe: re.Pattern[str], replacement: str) -> str:
    return unsafe.sub(replacement, value.strip()).strip("_-")[:MAX_COMPONENT_LEN]


def sanitize_id(value: str) -> str:
    """Reduce a participant id to ``[A-Za-z0-9_-]`` (runs of others become ``_``).

    The id names a directory, so a Windows device name (``CON``, ``nul``...) gets a ``_`` prefix.
    """
    cleaned = _sanitize(value, _UNSAFE_ID, "_")
    return "_" + cleaned if cleaned.upper() in _WINDOWS_RESERVED else cleaned


def sanitize_name(value: str) -> str:
    """Reduce a log name to ``[A-Za-z0-9_-]`` (runs of others become ``_``)."""
    return _sanitize(value, _UNSAFE_ID, "_")


def sanitize_kind(value: str) -> str:
    """Reduce a log kind to ``[A-Za-z0-9-]`` (runs of others, including ``_``, become ``-``)."""
    return _sanitize(value, _UNSAFE_KIND, "-")


@dataclass(frozen=True)
class SavedLog:
    #: Path relative to the log root, with forward slashes.
    path: str
    participantId: str
    session: int
    kind: str
    name: str | None
    bytes: int
    modified: str

    def as_dict(self) -> dict[str, Any]:
        return dict(self.__dict__)


class LogStore:
    def __init__(self, root: Path) -> None:
        self.root = Path(root)
        self._lock = threading.Lock()

    def save(
        self,
        participant_id: str,
        session: int,
        kind: str,
        name: str | None,
        payload: Any,
        now: datetime | None = None,
    ) -> Path:
        """Write one upload and return its absolute path.

        Raises ``ValueError`` when an identifier is empty after sanitising or ``session`` < 0.
        """
        pid = sanitize_id(participant_id)
        kind_s = sanitize_kind(kind)
        name_s = sanitize_name(name) if name else ""
        if not pid:
            raise ValueError("participantId is empty after sanitising (allowed: A-Z a-z 0-9 _ -)")
        if not kind_s:
            raise ValueError("kind is empty after sanitising (allowed: A-Z a-z 0-9 -)")
        if session < 0:
            raise ValueError("session must be >= 0")

        now = (now or datetime.now()).astimezone()
        stamp = f"{now:%Y%m%d-%H%M%S-%f}"
        suffix = f"_{kind_s}" + (f"_{name_s}" if name_s else "")
        directory = self.root / pid / f"S{session}"
        record = {
            "participantId": pid,
            "session": session,
            "kind": kind_s,
            "name": name_s or None,
            "savedAt": now.isoformat(),
            "payload": payload,
        }
        # ASCII output (\u escapes) stores every payload the request parser accepted, including lone
        # UTF-16 surrogates, which JavaScript produces when a string is sliced inside an emoji and
        # which UTF-8 cannot encode. NaN/Infinity are not JSON, so they are rejected (ValueError).
        data = json.dumps(record, separators=(",", ":"), allow_nan=False)

        with self._lock:
            directory.mkdir(parents=True, exist_ok=True)
            path = directory / f"{stamp}{suffix}.json"
            counter = 1
            while path.exists():  # same microsecond, kind and name: keep both, as <stamp>.<n>_...
                path = directory / f"{stamp}.{counter}{suffix}.json"
                counter += 1
            tmp = path.with_name(path.name + ".tmp")
            try:
                tmp.write_text(data, encoding="utf-8")
                os.replace(tmp, path)
            finally:
                tmp.unlink(missing_ok=True)  # only still there if the write or rename failed
        return path

    def relative(self, path: Path) -> str:
        return path.relative_to(self.root).as_posix()

    def list(self, participant_id: str | None = None) -> list[SavedLog]:
        """All saved logs (optionally of one participant), ordered by participant id (ignoring
        case), session number, then upload time.

        The participant filter ignores case: on case-insensitive file systems (Windows, macOS)
        uploads as ``p01`` land in an existing ``P01`` directory, so ``p01`` must find them.
        """
        if not self.root.is_dir():
            return []
        wanted = sanitize_id(participant_id).casefold() if participant_id else None
        out: list[SavedLog] = []
        pdirs = [p for p in self.root.iterdir() if p.is_dir() and wanted in (None, p.name.casefold())]
        for pdir in sorted(pdirs, key=lambda p: (p.name.casefold(), p.name)):
            sessions = [
                (int(m.group(1)), sdir)
                for sdir in pdir.iterdir()
                if sdir.is_dir() and (m := _SESSION_DIR.match(sdir.name))
            ]
            for session, sdir in sorted(sessions):
                files = [(m, f) for f in sdir.glob("*.json") if (m := _FILE_NAME.match(f.name))]
                for m, f in sorted(files, key=lambda mf: (mf[0]["ts"], int(mf[0]["n"] or 0), mf[1].name)):
                    stat = f.stat()
                    out.append(
                        SavedLog(
                            path=self.relative(f),
                            participantId=pdir.name,
                            session=session,
                            kind=m.group("kind"),
                            name=m.group("name"),
                            bytes=stat.st_size,
                            modified=datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(),
                        )
                    )
        return out
