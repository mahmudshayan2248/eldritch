"""Runtime configuration. API listens only on localhost by default."""
from __future__ import annotations
import os
from dataclasses import dataclass
from pathlib import Path

def _integer(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        value = int(os.environ.get(name, str(default)))
    except ValueError as exc:
        raise ValueError(f"{name} must be an integer") from exc
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}")
    return value

@dataclass(frozen=True, slots=True)
class Settings:
    data_dir: Path
    host: str
    port: int
    api_token: str
    poll_seconds: int
    fetch_limit_bytes: int
    request_timeout: int

    @property
    def database_path(self) -> Path:
        return self.data_dir / "eldritch.sqlite3"

    @classmethod
    def from_env(cls, data_dir: str | Path | None = None) -> "Settings":
        directory = Path(data_dir if data_dir is not None else
                         os.environ.get("ELDRITCH_DATA_DIR", "./data")).expanduser().resolve()
        host = os.environ.get("ELDRITCH_HOST", "127.0.0.1")
        token = os.environ.get("ELDRITCH_API_TOKEN", "")
        if host not in {"127.0.0.1", "localhost", "::1"} and len(token) < 32:
            raise ValueError("Non-loopback API binding requires a token of at least 32 characters")
        return cls(
            directory, host,
            _integer("ELDRITCH_PORT", 8765, 1, 65535),
            token,
            _integer("ELDRITCH_POLL_SECONDS", 2, 1, 3600),
            _integer("ELDRITCH_FETCH_LIMIT_BYTES", 1048576, 1024, 4194304),
            _integer("ELDRITCH_REQUEST_TIMEOUT", 12, 1, 60),
        )
