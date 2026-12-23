"""Multiplayer room: presence, the shared chat, attribution, option off."""

from __future__ import annotations

import asyncio
import json
import threading

import pytest
from fastapi.testclient import TestClient

from soul.agent.context import RecallContext
from soul.agent.fake_llm import FakeLLM
from soul.config import ConfigError, config_from_dict
from soul.storage import control, inbox
from soul.web import chatlog, events
from soul.web.room import Room, UnknownPlayer, clean_name
from soul.web.server import create_app


class Clock:
    now = 0.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def llm():
    return FakeLLM()


@pytest.fixture
def client(config, data_paths, llm):
    config.multiplayer.enabled = True
    config.multiplayer.max_players = 3
    return TestClient(create_app(config, data_paths, llm=llm))


def _join(client, name):
    r = client.post("/api/room/join", json={"name": name})
    assert r.status_code == 200, r.text
    return r.json()


def _say(client, player, text, record=False):
    return client.post("/api/chat", json={
        "message": text, "record": record, "player_id": player["player_id"]})


# -- option off ------------------------------------------------------------- #
def test_off_by_default(config, data_paths):
    c = TestClient(create_app(config, data_paths, llm=FakeLLM(["hello"])))
    assert c.get("/api/room").json() == {"enabled": False}
    assert c.post("/api/room/join", json={"name": "A"}).status_code == 404
    # The private single-observer chat is untouched.
    assert c.post("/api/chat", json={"message": "hi"}).json()["reply"] == "hello"


def test_config_validation():
    assert config_from_dict({}).multiplayer.enabled is False
    for bad in ({"max_players": 0}, {"presence_timeout_seconds": 30},
                {"name_max_chars": 0}):
        with pytest.raises(ConfigError):
            config_from_dict({"multiplayer": bad})


# -- presence --------------------------------------------------------------- #
def test_join_lists_players_without_leaking_secrets(client):
    a = _join(client, "Ann")
    _join(client, "Ben")
    r = client.get("/api/room")
    assert [(p["name"], p["slot"]) for p in r.json()["players"]] == [
        ("Ann", 0), ("Ben", 1)]
    assert a["player_id"] not in r.text


def test_join_refusals(client):
    _join(client, "Ann")
    r = client.post("/api/room/join", json={"name": " ann "})
    assert (r.status_code, r.json()["detail"]) == (409, "name_taken")
    r = client.post("/api/room/join", json={"name": " \n "})
    assert (r.status_code, r.json()["detail"]) == (422, "bad_name")
    _join(client, "Ben")
    _join(client, "Cat")
    r = client.post("/api/room/join", json={"name": "Dan"})
    assert (r.status_code, r.json()["detail"]) == (409, "room_full")


def test_leave_frees_the_name(client):
    a = _join(client, "Ann")
    client.post("/api/room/leave", json={"player_id": a["player_id"]})
    r = client.post("/api/room/heartbeat", json={"player_id": a["player_id"]})
    assert (r.status_code, r.json()["detail"]) == (403, "not_joined")
    _join(client, "Ann")


def test_presence_times_out_without_heartbeat(config, data_paths, llm):
    clock = Clock()
    room = Room(data_paths, config, llm, clock=clock)
    a, b = room.join("Ann"), room.join("Ben")
    clock.now = 60
    room.heartbeat(a["player_id"])
    before = room.version()
    clock.now = 100
    assert room.version() != before
    assert [p["name"] for p in room.snapshot()["players"]] == ["Ann"]
    with pytest.raises(UnknownPlayer):
        room.heartbeat(b["player_id"])


def test_clean_name_is_one_short_line():
    assert clean_name("  A\nBob:\t hi\x00 ", 20) == "A Bob: hi"
    assert clean_name("가" * 50, 20) == "가" * 20


# -- shared chat ------------------------------------------------------------ #
def test_chat_requires_joining(client, data_paths):
    r = client.post("/api/chat", json={"message": "hi"})
    assert (r.status_code, r.json()["detail"]) == (403, "not_joined")
    assert control.read_chat(data_paths)["active"] is False


def test_everyone_shares_one_conversation(client, llm):
    a, b = _join(client, "Ann"), _join(client, "Ben")
    llm.enqueue("hi Ann", "hi Ben")
    assert _say(client, a, "hello").json()["reply"] == "hi Ann"
    assert _say(client, b, "me too").json()["reply"] == "hi Ben"

    turns = client.get("/api/room").json()["chat"]["turns"]
    assert [(t["name"], t["content"]) for t in turns] == [
        ("Ann", "hello"), (None, "hi Ann"), ("Ben", "me too"), (None, "hi Ben")]
    sent = llm.calls[-1]["messages"]
    assert "More than one person" in sent[0]["content"]
    assert [m["content"] for m in sent[1:]] == [
        "Ann: hello", "hi Ann", "Ben: me too"]


def test_loop_stays_paused_until_the_last_person_leaves(client, data_paths, llm):
    a, b = _join(client, "Ann"), _join(client, "Ben")
    llm.enqueue("1", "2")
    _say(client, a, "x")
    _say(client, b, "y")
    client.post("/api/chat/end", json={"session_id": "", "player_id": a["player_id"]})
    assert control.read_chat(data_paths)["active"] is True
    # Leaving the room altogether counts as leaving the chat.
    client.post("/api/room/leave", json={"player_id": b["player_id"]})
    assert control.read_chat(data_paths)["active"] is False


def test_idle_chat_starts_over(config, data_paths, llm):
    clock = Clock()
    config.multiplayer.presence_timeout_seconds = 10_000
    room = Room(data_paths, config, llm, clock=clock)
    a = room.join("Ann")
    llm.enqueue("1", "2")
    first = room.send(a["player_id"], "x", False)
    clock.now = config.chat.idle_end_seconds + 1
    assert room.snapshot()["chat"]["active"] is False
    second = room.send(a["player_id"], "y", False)
    assert second["session_id"] != first["session_id"]
    assert len(room.snapshot()["chat"]["turns"]) == 2


def test_messages_sent_during_a_reply_are_answered_together(config, data_paths):
    started, release = threading.Event(), threading.Event()

    class SlowLLM(FakeLLM):
        def chat(self, messages, **kw):
            if not self.calls:
                resp = super().chat(messages, **kw)
                started.set()
                assert release.wait(5)
                return resp
            return super().chat(messages, **kw)

    llm = SlowLLM(["to Ann", "to both"])
    room = Room(data_paths, config, llm)
    ids = [room.join(n)["player_id"] for n in ("Ann", "Ben", "Cat")]
    replies = {}

    def say(i, text):
        replies[i] = room.send(ids[i], text, False)["reply"]

    threads = [threading.Thread(target=say, args=(0, "a"))]
    threads[0].start()
    assert started.wait(5)
    for i, text in ((1, "b"), (2, "c")):
        threads.append(threading.Thread(target=say, args=(i, text)))
        threads[-1].start()
    for _ in range(500):  # until both are posted, visible before any reply
        if len(room.snapshot()["chat"]["turns"]) == 3:
            break
        threading.Event().wait(0.01)
    release.set()
    for t in threads:
        t.join(5)

    assert replies == {0: "to Ann", 1: "to both", 2: "to both"}
    assert len(llm.calls) == 2
    contents = [t["content"] for t in room.snapshot()["chat"]["turns"]]
    assert contents[:2] == ["a", "to Ann"]
    assert sorted(contents[2:4]) == ["b", "c"] and contents[4] == "to both"


def test_llm_failure_is_a_reply_not_an_error(client, llm):
    a = _join(client, "Ann")
    llm.enqueue(RuntimeError("down"))
    r = _say(client, a, "hi")
    assert r.status_code == 200 and "could not respond" in r.json()["reply"]


# -- memory + attribution --------------------------------------------------- #
def test_each_person_decides_about_recording(client, data_paths, llm):
    a, b = _join(client, "Ann"), _join(client, "Ben")
    llm.enqueue("r1", "r2")
    _say(client, a, "secret", record=False)
    _say(client, b, "keep this", record=True)
    assert [(t.get("speaker"), t["content"]) for t in chatlog.read_all(data_paths)] == [
        ("Ben", "keep this"), (None, "r2")]
    pending = inbox.peek_pending(data_paths)
    assert [(m["text"], m["meta"]["from"]) for m in pending] == [("keep this", "Ben")]


def test_gift_carries_the_giver_into_context(client, data_paths):
    a = _join(client, "Ann")
    client.post("/api/inbox", json={
        "kind": "message", "content": "a poem", "player_id": a["player_id"]})
    client.post("/api/inbox", json={"kind": "message", "content": "unsigned"})
    block = RecallContext(
        soul_text="s", inbox_messages=inbox.peek_pending(data_paths)).to_block()
    assert "- Ann: a poem\n- unsigned" in block


# -- live updates ----------------------------------------------------------- #
def test_sse_pushes_room_changes(config, data_paths, llm):
    room = Room(data_paths, config, llm)

    async def run():
        gen = events.state_event_stream(
            data_paths.state_json, lambda: {}, check_ms=10, room=room)
        assert (await gen.__anext__()).startswith("event: state")
        assert (await gen.__anext__()).startswith("event: room")
        room.join("Ann")
        chunk = await asyncio.wait_for(gen.__anext__(), 5)
        await gen.aclose()
        return chunk

    chunk = asyncio.run(run())
    assert chunk.startswith("event: room")
    assert json.loads(chunk.split("data: ")[1])["players"][0]["name"] == "Ann"
