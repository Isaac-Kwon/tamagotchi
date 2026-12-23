// journal_view.js — reading-first feed of steps, newest first.
// All agent text goes through textContent or the shared markdown renderer.

import { actionLabelKo, decisionChip, moodToken } from "./panels.js";
import { MOOD_LABEL_KO } from "./mapping.js";
import { renderMarkdown } from "./markdown.js";

const PAGE = 30;

function node(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

export function initJournalView({ root, api, onOpenStep }) {
  let limit = PAGE;
  let shownKey = null; // skip re-rendering (and collapsing entries) when unchanged
  let seq = 0;

  function entry(s) {
    const d = new Date(s.ts);
    const art = node("article", "j-entry");
    const meta = node("div", "j-meta");
    meta.append(
      node("time", "", isNaN(d) ? "" : d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })),
      node("span", "", actionLabelKo(s.action))
    );
    if (s.interest != null) meta.append(node("span", "", `흥미 ${s.interest}/10`));
    if (s.mood) {
      const m = node("span", "j-mood");
      const dot = node("i");
      dot.style.background = `var(${moodToken(s.mood)})`;
      m.append(dot, MOOD_LABEL_KO[s.mood] || s.mood);
      meta.append(m);
    }
    if (s.decision) meta.append(decisionChip(s.decision));
    art.append(meta, node("h3", "j-title", s.topic || (s.error ? "오류로 끝난 스텝" : "(주제 없음)")));
    const line = s.summary || (s.error && s.error.message);
    if (line) art.append(node("p", "j-summary", line));
    if (s.reason && s.reason !== s.summary) art.append(node("p", "j-reason", `이렇게 정한 이유: ${s.reason}`));

    const actions = node("div", "j-actions");
    if (s.content_path) {
      const read = node("button", "", "글 펼치기");
      read.setAttribute("aria-expanded", "false");
      let body = null;
      read.addEventListener("click", async () => {
        if (body) {
          body.hidden = !body.hidden;
        } else {
          body = node("div", "j-body", "불러오는 중…");
          art.append(body);
          try {
            const detail = await api.getStep(s.id);
            body.replaceChildren(renderMarkdown((detail && detail.content) || "(내용 없음)"));
          } catch (e) {
            body.remove();
            body = null;
            read.textContent = "불러오지 못했습니다. 다시 시도";
            return;
          }
        }
        read.textContent = body.hidden ? "글 펼치기" : "글 접기";
        read.setAttribute("aria-expanded", String(!body.hidden));
      });
      actions.append(read);
    }
    const detail = node("button", "", "생각 과정 보기");
    detail.addEventListener("click", () => onOpenStep(s.id));
    actions.append(detail);
    art.append(actions);
    return art;
  }

  async function refresh() {
    const mine = ++seq;
    let steps;
    try {
      const res = await api.getSteps(limit);
      steps = Array.isArray(res) ? res : (res && res.steps) || [];
    } catch (e) {
      if (mine === seq && !shownKey) root.replaceChildren(node("p", "j-empty", "일지를 불러오지 못했습니다: " + e.message));
      return;
    }
    if (mine !== seq) return;
    const key = `${limit}:${steps.length}:${steps.length ? steps[0].id : ""}`;
    if (key === shownKey) return;
    shownKey = key;
    root.replaceChildren();
    if (!steps.length) {
      root.append(node("p", "j-empty", "아직 기록이 없습니다. 첫 스텝이 끝나면 여기에 나타납니다."));
      return;
    }
    let day = null;
    for (const s of steps) {
      const d = new Date(s.ts);
      const label = isNaN(d) ? "" : d.toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "long" });
      if (label !== day) {
        root.append(node("h2", "j-day", label));
        day = label;
      }
      root.append(entry(s));
    }
    if (steps.length >= limit) {
      const more = node("button", "j-more", "이전 기록 더 보기");
      more.addEventListener("click", () => {
        limit += PAGE;
        refresh();
      });
      root.append(more);
    }
  }

  return { refresh };
}
