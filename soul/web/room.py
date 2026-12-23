"""Shared room — several observers around one agent (``multiplayer`` option).

Off by default. When ``multiplayer.enabled`` is true, people join the room with
a name, see who else is present, and talk with the agent in **one** shared
conversation instead of a private session per browser.

Nothing here adds a data-dir write path: who is present and what was said live
only in this process's memory. The writes that do happen are the ones the web
layer already owned (``control/chat.json``, and, for messages whose sender chose
``record``, ``chat/recorded.jsonl`` + the inbox).

Identity is a name, not an account. ``join`` hands the client a random secret
``player_id``; everyone else only ever sees the separate public ``id``. Access
control stays where it was: the bind address and ``web.allowed_networks``.
"""

from __future__ import annotations

import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable

from ..agent import soul
from ..config import Config
from ..paths import DataPaths
from ..storage import control, inbox, journal
from . import chatlog
from .chat import build_chat_messages

# Bounds on the in-memory conversation (a shared one can run for hours).
MAX_TURNS_KEPT = 200
MAX_TURNS_TO_LLM = 40

_NO_REPLY = "(I could not respond just now.)"


class RoomError(Exception):
    """Base for refusals the API maps to an HTTP status."""


class UnknownPlayer(RoomError):
    """The player id is not in the room (never joined, left, or timed out)."""


class RoomFull(RoomError):
    """``multiplayer.max_players`` people are already present."""


class NameTaken(RoomError):
    """Someone present already uses this name."""


class BadName(RoomError):
    """The name is empty once cleaned up."""


def clean_name(raw: str, max_chars: int) -> str:
    """Collapse a name to one printable line of at most ``max_chars``.

    Names end up in the agent's context, so line breaks and control characters
    must not survive.
    """
    printable = "".join(c if c.isprintable() else " " for c in raw)
    return " ".join(printable.split())[:max_chars].strip()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class Player:
    secret: str
    public_id: str
    name: str
    slot: int  # lowest free number; clients pick a distinct color from it
    last_seen: float


@dataclass(eq=False)  # compared by identity; two people may say the same thing
class _Turn:
    role: str
    content: str
    ts: str = field(default_factory=_now_iso)
    player_id: str | None = None  # public id
    name: str | None = None
    slot: int | None = None
    record: bool = False
    reply: "_Turn | None" = None  # the assistant turn that answered this one

    def to_public(self) -> dict[str, Any]:
        return {
            "role": self.role, "content": self.content, "ts": self.ts,
            "player_id": self.player_id, "name": self.name, "slot": self.slot,
            "record": self.record,
        }

    def to_llm(self) -> dict[str, Any]:
        text = f"{self.name}: {self.content}" if self.name else self.content
        return {"role": self.role, "content": text}


class Room:
    """Presence plus the one shared conversation. Thread-safe.

    ``_lock`` guards state and is never held across an LLM call; ``_reply_lock``
    lets one reply be generated at a time. Messages that arrive while a reply is
    being written wait, and are then answered together by the next one.
    """

    def __init__(
        self,
        paths: DataPaths,
        cfg: Config,
        llm: Any,
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.paths = paths
        self.cfg = cfg
        self.llm = llm
        self._clock = clock
        self._lock = threading.RLock()
        self._reply_lock = threading.Lock()
        self._players: dict[str, Player] = {}
        self._version = 0
        self._reset_chat()

    def _reset_chat(self) -> None:
        self._session_id: str | None = None
        self._started_at: str | None = None
        self._last_message = 0.0
        self._turns: list[_Turn] = []
        self._chatters: set[str] = set()  # public ids

    # -- presence ----------------------------------------------------------- #
    def _prune(self) -> None:
        """Drop players whose heartbeat stopped, and let an idle chat lapse.

        The agent loop applies the same idle rule to ``control/chat.json`` by
        itself, so no signal needs to be written here.
        """
        now = self._clock()
        limit = self.cfg.multiplayer.presence_timeout_seconds
        gone = [s for s, p in self._players.items() if now - p.last_seen > limit]
        for secret in gone:
            self._chatters.discard(self._players.pop(secret).public_id)
        if gone:
            self._version += 1
        if (
            self._chatters
            and now - self._last_message > self.cfg.chat.idle_end_seconds
        ):
            self._chatters.clear()
            self._version += 1

    def _require(self, player_id: str | None) -> Player:
        self._prune()
        player = self._players.get(player_id or "")
        if player is None:
            raise UnknownPlayer("join the room first")
        player.last_seen = self._clock()
        return player

    def join(self, raw_name: str) -> dict[str, Any]:
        mp = self.cfg.multiplayer
        name = clean_name(raw_name, mp.name_max_chars)
        if not name:
            raise BadName("name must not be empty")
        with self._lock:
            self._prune()
            if any(p.name.casefold() == name.casefold()
                   for p in self._players.values()):
                raise NameTaken("that name is in use")
            if len(self._players) >= mp.max_players:
                raise RoomFull("the room is full")
            taken = {p.slot for p in self._players.values()}
            player = Player(
                secret=uuid.uuid4().hex, public_id=uuid.uuid4().hex[:8],
                name=name, last_seen=self._clock(),
                slot=next(i for i in range(mp.max_players) if i not in taken),
            )
            self._players[player.secret] = player
            self._version += 1
            return {"player_id": player.secret, "id": player.public_id, "name": name}

    def heartbeat(self, player_id: str) -> dict[str, Any]:
        with self._lock:
            player = self._require(player_id)
            return {"id": player.public_id, "name": player.name}

    def leave(self, player_id: str) -> None:
        with self._lock:
            player = self._players.get(player_id)
            if player is None:
                return
            self._leave_chat(player)
            del self._players[player_id]
            self._version += 1

    def name_of(self, player_id: str) -> str:
        with self._lock:
            return self._require(player_id).name

    def version(self) -> int:
        """Changes whenever :meth:`snapshot` would; the SSE stream polls it."""
        with self._lock:
            self._prune()
            return self._version

    def snapshot(self) -> dict[str, Any]:
        """Public view. Never contains a secret ``player_id``."""
        with self._lock:
            self._prune()
            return {
                "enabled": True,
                "max_players": self.cfg.multiplayer.max_players,
                "players": [
                    {"id": p.public_id, "name": p.name, "slot": p.slot,
                     "chatting": p.public_id in self._chatters}
                    for p in self._players.values()
                ],
                "chat": {
                    "active": bool(self._chatters),
                    "session_id": self._session_id,
                    "turns": [t.to_public() for t in self._turns],
                },
            }

    # -- shared conversation ------------------------------------------------ #
    def send(self, player_id: str | None, message: str, record: bool | None) -> dict[str, Any]:
        """Post one message and return ``{session_id, reply}``."""
        with self._lock:
            player = self._require(player_id)
            if not self._chatters:  # everyone left, or it went idle
                self._reset_chat()
                self._session_id = uuid.uuid4().hex
                self._started_at = _now_iso()
            turn = _Turn(
                role="user", content=message,
                player_id=player.public_id, name=player.name,
                slot=player.slot,
                record=self.cfg.chat.record_default if record is None else record,
            )
            turns = self._turns
            session_id = self._session_id
            turns.append(turn)
            self._chatters.add(player.public_id)
            self._last_message = self._clock()
            self._version += 1
            control.set_chat_active(
                self.paths, session_id,
                started_at=self._started_at, last_message_at=turn.ts,
            )

        with self._reply_lock:
            if turn.reply is None:
                self._reply(session_id, turns)
        return {"session_id": session_id, "reply": turn.reply.content}

    def _reply(self, session_id: str, turns: list[_Turn]) -> None:
        """Answer every unanswered turn at once (caller holds ``_reply_lock``)."""
        with self._lock:
            covered = [t for t in turns if t.role == "user" and t.reply is None]
            history = [t.to_llm() for t in turns[-MAX_TURNS_TO_LLM:]]

        reply = _Turn(role="assistant", content=self._ask(history))

        with self._lock:
            # Directly after the last message it answers, so anything posted in
            # the meantime still reads as coming later.
            turns.insert(turns.index(covered[-1]) + 1, reply)
            for t in covered:
                t.reply = reply
            del turns[:-MAX_TURNS_KEPT]
            self._version += 1

        # Each person decides about their own words; the reply is kept when at
        # least one message it answers was.
        recorded = [t for t in covered if t.record]
        for t in recorded:
            chatlog.append_turn(
                self.paths, session_id, "user", t.content, speaker=t.name)
            inbox.append_pending(
                self.paths, t.content, kind="message",
                meta={"source": "chat", "session_id": session_id, "from": t.name},
            )
        if recorded:
            chatlog.append_turn(self.paths, session_id, "assistant", reply.content)

    def _ask(self, history: list[dict[str, Any]]) -> str:
        messages = build_chat_messages(
            soul.read_soul(self.paths),
            journal.tail(self.paths, self.cfg.agent.context_recent_steps),
            history,
            shared=True,
        )
        try:
            resp = self.llm.chat(messages)
        except Exception:  # noqa: BLE001 — a chat failure must not 500 the caller.
            return _NO_REPLY
        return (resp.content or "").strip()

    def end_chat(self, player_id: str | None) -> None:
        """Take one person out of the conversation; the last one out ends it."""
        with self._lock:
            self._leave_chat(self._require(player_id))

    def _leave_chat(self, player: Player) -> None:
        if player.public_id not in self._chatters:
            return
        self._chatters.discard(player.public_id)
        self._version += 1
        if not self._chatters:
            control.set_chat_inactive(self.paths)
