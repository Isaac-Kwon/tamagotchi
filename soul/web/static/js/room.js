// room.js — multiplayer room client: who I am, who else is here, and the
// presence bar under the room. Inert when the server has multiplayer off.
//
// The shared chat itself is drawn by panels.js from the same snapshot
// (GET /api/room, or SSE "room" events).

const STORE_KEY = "soul-player";
// Well under multiplayer.presence_timeout_seconds (>= 70). Background tabs are
// throttled to about one timer a minute, which still keeps the player present.
const HEARTBEAT_MS = 20000;

const JOIN_ERRORS_KO = {
  name_taken: "이미 쓰고 있는 이름이에요. 다른 이름을 골라 주세요.",
  room_full: "방이 가득 찼어요. 누군가 나가면 들어올 수 있어요.",
  bad_name: "이름을 입력해 주세요.",
};

function loadStored() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY)) || null;
  } catch (_e) {
    return null;
  }
}

function saveStored(me) {
  try {
    if (me) localStorage.setItem(STORE_KEY, JSON.stringify(me));
    else localStorage.removeItem(STORE_KEY);
  } catch (_e) {
    /* storage unavailable — identity lasts until reload */
  }
}

// The server gives everyone present a different slot; golden-angle steps keep
// neighboring slots far apart in hue, and the color is the same on every screen.
export function playerColor(slot) {
  return `oklch(0.62 0.13 ${Math.round(30 + (slot || 0) * 137.5) % 360})`;
}

export function createRoomClient(api) {
  let room = { enabled: false };
  let me = null; // {player_id (secret), id (public), name}
  let timer = null;
  const listeners = [];

  const emit = () => listeners.forEach((fn) => fn(room, me));

  function setMe(next) {
    me = next;
    saveStored(next);
    clearInterval(timer);
    timer = next ? setInterval(beat, HEARTBEAT_MS) : null;
    emit();
  }

  async function join(name) {
    setMe(await api.joinRoom(name));
    await refresh();
  }

  async function beat() {
    if (!me) return;
    const name = me.name;
    try {
      await api.roomHeartbeat(me.player_id);
    } catch (e) {
      // Only "the server does not know me" (restart, long sleep) calls for a
      // rejoin; a network blip is retried by the next beat.
      if (e.detail !== "not_joined") return;
      try {
        await join(name);
      } catch (_e) {
        setMe(null);
      }
    }
  }

  function apply(snapshot) {
    room = snapshot || { enabled: false };
    emit();
  }

  async function refresh() {
    apply(await api.getRoom());
  }

  return {
    onChange(fn) {
      listeners.push(fn);
      fn(room, me);
    },
    apply,
    refresh,
    join,
    async leave() {
      const id = me && me.player_id;
      setMe(null);
      if (id) await api.leaveRoom(id);
      await refresh();
    },
    playerId: () => (me ? me.player_id : null),
    async start() {
      await refresh();
      if (!room.enabled) return;
      const stored = loadStored();
      if (stored && stored.player_id) {
        setMe(stored);
        await beat();
      }
    },
  };
}

export function initRoomBar(root, client) {
  if (!root) return;
  root.style.cssText =
    "display:none;align-items:center;gap:8px;flex-wrap:wrap;background:var(--panel);border:1px solid var(--line-soft);" +
    "border-radius:var(--radius);padding:var(--sp-3) var(--sp-4);box-shadow:var(--shadow);font-size:var(--fs-sm)";

  const title = document.createElement("strong");
  const list = document.createElement("div");
  list.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;flex:1;min-width:0";
  const form = document.createElement("form");
  form.style.cssText = "display:flex;gap:6px";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "이름";
  input.setAttribute("aria-label", "방에서 쓸 이름");
  input.style.cssText =
    "width:110px;font-family:inherit;font-size:var(--fs-sm);padding:5px 12px;border-radius:999px;border:1px solid var(--line);background:var(--panel-2);color:var(--ink)";
  const joinBtn = document.createElement("button");
  joinBtn.type = "submit";
  joinBtn.textContent = "참여하기";
  joinBtn.style.cssText =
    "padding:5px 12px;border-radius:999px;border:1px solid var(--accent);background:var(--accent);color:#fff;font-size:var(--fs-sm)";
  form.append(input, joinBtn);
  const leaveBtn = document.createElement("button");
  leaveBtn.textContent = "나가기";
  leaveBtn.style.cssText =
    "padding:5px 12px;border-radius:999px;border:1px solid var(--line);background:var(--panel);color:var(--ink-soft);font-size:var(--fs-sm)";
  const error = document.createElement("div");
  error.setAttribute("role", "alert");
  error.style.cssText = "flex-basis:100%;color:var(--warn)";
  root.append(title, list, form, leaveBtn, error);

  const showError = (e) => {
    error.textContent = e ? JOIN_ERRORS_KO[e.detail] || "연결하지 못했어요. 잠시 뒤 다시 시도해 주세요." : "";
    error.style.display = e ? "" : "none";
  };
  showError(null);

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    showError(null);
    try {
      await client.join(input.value);
    } catch (e) {
      showError(e);
    }
  });
  leaveBtn.addEventListener("click", () => client.leave().catch(showError));

  client.onChange((room, me) => {
    root.style.display = room.enabled ? "flex" : "none";
    if (!room.enabled) return;
    title.textContent = `함께 있는 사람 ${room.players.length}/${room.max_players}`;
    list.replaceChildren(
      ...room.players.map((p) => {
        const chip = document.createElement("span");
        chip.className = "chip";
        chip.style.cssText =
          "display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;background:var(--panel-2);border:1px solid var(--line-soft)";
        const dot = document.createElement("span");
        dot.style.cssText = `width:8px;height:8px;border-radius:50%;background:${playerColor(p.slot)}`;
        const isMe = me && me.id === p.id;
        chip.append(dot, p.name + (isMe ? " (나)" : "") + (p.chatting ? " · 대화 중" : ""));
        return chip;
      })
    );
    form.style.display = me ? "none" : "flex";
    leaveBtn.style.display = me ? "" : "none";
  });
}
