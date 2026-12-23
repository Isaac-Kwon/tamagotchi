// views.js — view mode (room / journal / device), the detail drawer, and the
// dock. Owns only two attributes on #soul-app (data-view, data-drawer); all
// showing/hiding is CSS (css/views.css). Presentation only: nothing here writes
// to the data directory or reaches the agent.

import { PROPS } from "./mapping.js";

const VIEW_KEY = "soul-view";
const VIEWS = ["room", "journal", "device"];

export function initViews({ onChange }) {
  const app = document.getElementById("soul-app");
  const buttons = [...document.querySelectorAll("[data-view-btn]")];

  function setView(view) {
    const v = VIEWS.includes(view) ? view : "room";
    app.dataset.view = v;
    buttons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.viewBtn === v)));
    onChange(v);
  }

  let stored = null;
  try {
    stored = localStorage.getItem(VIEW_KEY);
  } catch (_e) {
    /* localStorage unavailable — stay on default */
  }
  buttons.forEach((b) =>
    b.addEventListener("click", () => {
      setView(b.dataset.viewBtn);
      closeDrawer();
      try {
        localStorage.setItem(VIEW_KEY, b.dataset.viewBtn);
      } catch (_e) {
        /* ignore persistence failure */
      }
    })
  );

  function openDrawer() {
    if (app.dataset.drawer === "open") return;
    app.dataset.drawer = "open";
    onChange(app.dataset.view);
  }
  function closeDrawer() {
    if (app.dataset.drawer === "closed") return;
    app.dataset.drawer = "closed";
    // Drop the tab deep-link so a reload does not reopen the drawer.
    try {
      history.replaceState(null, "", location.pathname + location.search);
    } catch (_e) {
      /* ignore (e.g. sandboxed iframe) */
    }
    onChange(app.dataset.view);
  }
  document.getElementById("drawer-close").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDrawer();
  });

  setView(stored);
  return { openDrawer };
}

/** Buttons mirroring the clickable room objects. Returns a badge setter. */
export function initDock({ onOpen }) {
  const dock = document.getElementById("dock");
  let badge = null;
  for (const prop of Object.values(PROPS)) {
    if (!prop.tab) continue;
    const b = document.createElement("button");
    b.textContent = prop.label;
    b.addEventListener("click", () => onOpen(prop.tab));
    if (prop.tab === "outbox") {
      badge = document.createElement("span");
      badge.className = "badge";
      badge.hidden = true;
      b.appendChild(badge);
    }
    dock.appendChild(b);
  }
  return (count) => {
    badge.hidden = !(count > 0);
    badge.textContent = String(count);
  };
}
