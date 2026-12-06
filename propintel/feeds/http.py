"""Minimal injectable HTTP layer (stdlib urllib only). Every feed client takes a
``Transport``: a callable ``(url, headers) -> Response``. Tests use RecordedTransport."""
from __future__ import annotations

import json
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Mapping, Union
from urllib.parse import urlparse


@dataclass(frozen=True)
class Response:
    status: int
    headers: Mapping[str, str]
    body: bytes

    def json(self) -> Any:
        return json.loads(self.body.decode("utf-8")) if self.body else None


Transport = Callable[[str, Mapping[str, str]], Response]


class UrllibTransport:
    """Real network transport. Non-2xx statuses are returned, not raised."""

    def __init__(self, timeout: float = 20.0) -> None:
        self.timeout = timeout

    def __call__(self, url: str, headers: Mapping[str, str]) -> Response:
        req = urllib.request.Request(url, headers=dict(headers), method="GET")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:  # noqa: S310
                return Response(r.status, dict(r.headers.items()), r.read())
        except urllib.error.HTTPError as e:
            hdrs = dict(e.headers.items()) if e.headers else {}
            return Response(e.code, hdrs, e.read() or b"")


def load_envelope(path: Union[str, Path]) -> Response:
    """Read a recorded-response fixture: {"_note", "request", "status", "headers", "body"}."""
    env = json.loads(Path(path).read_text())
    return Response(int(env["status"]), dict(env.get("headers") or {}), json.dumps(env["body"]).encode())


@dataclass
class RecordedTransport:
    """Serves fixed responses by URL path (query ignored) and records every call."""

    routes: dict[str, Response]
    calls: list[tuple[str, dict[str, str]]] = field(default_factory=list)

    @classmethod
    def from_files(cls, routes: Mapping[str, Union[str, Path, Response]]) -> "RecordedTransport":
        return cls({p: (r if isinstance(r, Response) else load_envelope(r)) for p, r in routes.items()})

    def __call__(self, url: str, headers: Mapping[str, str]) -> Response:
        self.calls.append((url, dict(headers)))
        path = urlparse(url).path
        if path in self.routes:
            return self.routes[path]
        return Response(404, {}, json.dumps({"message": f"no fixture for {path}"}).encode())
