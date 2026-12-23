// device_view.js — the retro handheld. A 1-bit sprite on a small canvas plus
// LCD-coloured DOM text. It only shows real state (no invented hunger/health
// meters); expression tiers come from mapping.js like the room's.

import { mapAction, mapInterestTier, MOOD_LABEL_KO } from "./mapping.js";

const INK = "#2a3322";
const W = 72;
const H = 48;
const PAGES = [
  ["home", "방"],
  ["mood", "기분"],
  ["topic", "주제"],
  ["wake", "시간"],
  ["request", "요청"],
];
// Which detail panel "자세히" opens for each page.
const PAGE_TAB = { home: "step", mood: "stats", topic: "journal", wake: "report", request: "outbox" };

const BODY = [
  "....########....",
  "..##........##..",
  ".#............#.",
  ".#............#.",
  "#..............#",
  "#..............#",
  "#..............#",
  "#..............#",
  "#..............#",
  ".#............#.",
  ".#............#.",
  "..############..",
];
// [x, y, w, h] rectangles relative to the sprite.
const FACES = {
  droop: [[4, 6, 2, 1], [10, 6, 2, 1], [6, 8, 4, 1], [5, 9, 1, 1], [10, 9, 1, 1]],
  neutral: [[4, 5, 2, 2], [10, 5, 2, 2], [6, 9, 4, 1]],
  smile: [[4, 5, 2, 2], [10, 5, 2, 2], [5, 8, 1, 1], [10, 8, 1, 1], [6, 9, 4, 1]],
  sparkle: [[4, 4, 2, 3], [10, 4, 2, 3], [5, 8, 6, 1], [6, 9, 4, 1]],
  sleep: [[3, 6, 3, 1], [10, 6, 3, 1], [7, 9, 2, 1]],
};
// Small held/nearby object per animation name from mapping.js.
const ITEMS = {
  writing: ["......##", ".....#.#", "....#.#.", "...#.#..", "..#.#...", ".##.....", ".#......"],
  reading: ["###.###", "#..#..#", "#..#..#", "#..#..#", "###.###"],
  typing: ["########", "#......#", "#.##...#", "#......#", "########", "...##...", ".######."],
  opening: ["#########", "##.....##", "#.#...#.#", "#..###..#", "#########"],
  tinkering: ["#.#....", "###....", ".##....", "...#...", "....#..", ".....##", ".....##"],
  "thought-cloud": [".####..", "#....##", "#.....#", ".#####.", "..#....", "#......"],
  zzz: ["####...", "..#....", ".#..###", "####.#.", "....###"],
  talk: ["#######", "#.....#", "#.#.#.#", "#######", ".#.....", "#......"],
};
ITEMS.tidying = ITEMS.reading;
ITEMS.scrolling = ITEMS.typing;

export function initDeviceView({ onOpenTab }) {
  const lcd = document.getElementById("lcd");
  const canvas = document.getElementById("lcd-canvas");
  const text = document.getElementById("lcd-text");
  const tabs = document.getElementById("lcd-tabs");
  const ctx = canvas.getContext("2d");
  canvas.width = W;
  canvas.height = H;
  let page = 0;
  let state = null;
  let timer = null;
  let frame = 0;

  const marks = PAGES.map(([, label]) => {
    const s = document.createElement("span");
    s.textContent = label;
    tabs.appendChild(s);
    return s;
  });

  const bitmap = (rows, x, y) =>
    rows.forEach((r, j) => [...r].forEach((c, i) => c === "#" && ctx.fillRect(x + i, y + j, 1, 1)));

  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = INK;
    ctx.fillRect(4, H - 4, W - 8, 1);
    const stale = !state || state.stale;
    const step = (state && state.last_step) || null;
    const anim = state && state.status === "chatting" ? "talk" : mapAction(step && step.action).animation;
    const resting = anim === "zzz";
    const still = stale || resting;
    const x = still ? 28 : 28 + [0, 2, 4, 2, 0, -2, -4, -2][frame % 8];
    const hop = still ? 0 : frame % 2;
    const y = H - 4 - 14 - hop;
    bitmap(BODY, x, y);
    FACES[stale || resting ? "sleep" : mapInterestTier(step && step.interest)].forEach((r) =>
      ctx.fillRect(x + r[0], y + r[1], r[2], r[3])
    );
    ctx.fillRect(x + 4, y + 12, 2, 2 + hop);
    ctx.fillRect(x + 10, y + 12, 2, 2 + hop);
    if (!stale && ITEMS[anim]) bitmap(ITEMS[anim], 52, resting ? 14 - (frame % 2) : 18 - (frame % 2));
  }

  function pageText() {
    if (!state) return "기록을 기다리는 중";
    if (state.stale) return "응답이 없어요.\n마지막 상태로 멈춰 있어요.";
    const s = state.last_step;
    const t = state.current_thread;
    switch (PAGES[page][0]) {
      case "home":
        return state.status === "chatting" ? "대화 중" : s ? s.summary || mapAction(s.action).label : "아직 첫 스텝 전";
      case "mood": {
        if (!s || s.interest == null) return "아직 평가가 없어요.";
        const n = Math.max(0, Math.min(10, Math.round(s.interest)));
        return `기분: ${MOOD_LABEL_KO[s.mood] || s.mood || "모름"}\n흥미: ${n}/10\n${"■".repeat(n)}${"□".repeat(10 - n)}`;
      }
      case "topic":
        return t && t.topic ? `지금 주제\n${t.topic}${t.steps != null ? `\n${t.steps}스텝째` : ""}` : "이어 가는 주제가 없어요.";
      case "wake": {
        const d = state.next_wake_at ? new Date(state.next_wake_at) : null;
        if (!d || isNaN(d)) return "다음 활동 시간을 몰라요.";
        const min = Math.ceil((d - Date.now()) / 60000);
        return `다음 활동\n${d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}\n${min > 0 ? `${min}분 남음` : "곧 시작"}`;
      }
      default:
        return state.open_requests > 0 ? `나에게 온 요청\n${state.open_requests}건` : "열린 요청이 없어요.";
    }
  }

  function render() {
    lcd.dataset.page = PAGES[page][0];
    marks.forEach((m, i) => (m.dataset.on = i === page ? "1" : "0"));
    text.textContent = pageText();
    draw();
  }

  document.getElementById("dev-a").addEventListener("click", () => {
    page = (page + 1) % PAGES.length;
    render();
  });
  document.getElementById("dev-b").addEventListener("click", () => onOpenTab(PAGE_TAB[PAGES[page][0]]));
  document.getElementById("dev-c").addEventListener("click", () => {
    page = 0;
    render();
  });

  return {
    applyState(next) {
      state = next;
      render();
    },
    setActive(on) {
      clearInterval(timer);
      timer = null;
      if (!on) return;
      render();
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      timer = setInterval(() => {
        frame++;
        draw();
      }, 600);
    },
  };
}
