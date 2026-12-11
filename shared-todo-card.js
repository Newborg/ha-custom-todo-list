/*
 * Shared To-do Card for Home Assistant
 * v0.4.0 - built on the native Local To-do integration (todo.* entities).
 *
 * Layout follows design "Option D", with adding as "Option E1":
 *  - Header: title, + (add) and ⋮ (Reorder items). The add panel only opens on +.
 *  - Optional folding (collapsible: true): tapping the title folds the card to one row
 *    with the number of items to do; start_collapsed: true starts it folded.
 *  - Add panel: floats over the list (the card keeps its size). Text field, existing
 *    labels as toggle chips, "+ New" for a new label, Add to top / Add to bottom. Closes
 *    once the item is added; ✕, Escape or a tap outside also close it.
 *  - Labels: stored on the first line of the description, each starting with the 🏷️
 *    emoji ("🏷️groceries 🏷️weekend jobs"). The card never shows the emoji; labels show as
 *    pills in Home Assistant colours. "#" is plain text everywhere.
 *  - Reorder mode: drag rows by the handle (arrow keys on the handle also work).
 *  - Completed section: collapsed by default, its own ⋮ with Clear completed (two taps).
 *  - Edit dialog: full screen on phones, centred on larger screens (<dialog>, top layer).
 *  - Styling uses Home Assistant theme variables only, so themes apply.
 *
 * HA APIs used (checked against home-assistant/core dev branch, 2026-12-04):
 *  - websocket todo/item/subscribe {entity_id}         -> live item list
 *  - websocket todo/item/move {entity_id, uid, previous_uid?}
 *      previous_uid omitted = move to first position (local_todo)
 *  - services todo.add_item / update_item / remove_item / remove_completed_items
 *      update_item accepts due_date: null and description: null to clear them
 */

const CARD_VERSION = "0.4.0";
const FEATURE_MOVE = 8; // TodoListEntityFeature.MOVE_TODO_ITEM
// Labels start with the label emoji. Some apps drop the invisible variation selector (FE0F),
// so it is optional when reading.
const TAG_MARK = "\u{1F3F7}\uFE0F";
const TAG_MARK_RE = /\u{1F3F7}\uFE0F?/gu;
// Labels before v0.4.0: a first line made only of #words.
const LEGACY_LINE_RE = /^\s*#[\p{L}\p{N}_-]+(?:\s+#[\p{L}\p{N}_-]+)*\s*$/u;

// ---------- Pure helpers ----------
// A label name: no emoji marker, single spaces, no leading #, at most 40 characters.
const normTag = (t) =>
  String(t ?? "").replace(TAG_MARK_RE, " ").replace(/\s+/g, " ").trim().replace(/^#+\s*/, "").slice(0, 40).trim();
// Labels match regardless of case; the first spelling seen is the one shown.
const tagKey = (t) => normTag(t).toLocaleLowerCase();
const firstLine = (text) => {
  const s = String(text || "");
  const nl = s.indexOf("\n");
  return nl < 0 ? [s, ""] : [s.slice(0, nl), s.slice(nl + 1)];
};
// Splits a description into labels (first line, if it starts with the emoji) and notes.
const splitDescription = (text) => {
  const [first, rest] = firstLine(text);
  if (!/^\s*\u{1F3F7}/u.test(first)) return { tags: [], notes: String(text || "").trim() };
  const seen = new Set();
  const tags = [];
  for (const part of first.split(TAG_MARK_RE)) {
    const t = normTag(part);
    if (t && !seen.has(tagKey(t))) {
      seen.add(tagKey(t));
      tags.push(t);
    }
  }
  return { tags, notes: rest.trim() };
};
const parseTags = (text) => splitDescription(text).tags;
const notesOf = (text) => splitDescription(text).notes;
// Old "#groceries #home" first line, or null.
const legacySplit = (text) => {
  const [first, rest] = firstLine(text);
  if (!LEGACY_LINE_RE.test(first)) return null;
  const tags = [...new Set(first.match(/#[\p{L}\p{N}_-]+/gu).map((m) => m.slice(1).toLowerCase()))];
  return { tags, notes: rest.trim() };
};
const buildDescription = (tags, notes) => {
  const tagLine = tags.map((t) => TAG_MARK + t).join(" ");
  const out = [tagLine, (notes || "").trim()].filter(Boolean).join("\n");
  return out || null;
};

// Home Assistant's named colours (--red-color etc.), with HA's defaults as fallbacks.
const HA_COLORS = {
  red: "#f44336", pink: "#e91e63", purple: "#926bc7", "deep-purple": "#6e41ab", indigo: "#3f51b5",
  blue: "#2196f3", "light-blue": "#03a9f4", cyan: "#00bcd4", teal: "#009688", green: "#4caf50",
  "light-green": "#8bc34a", lime: "#cddc39", yellow: "#ffeb3b", amber: "#ffc107", orange: "#ff9800",
  "deep-orange": "#ff6f22", brown: "#795548", "light-grey": "#bdbdbd", grey: "#9e9e9e",
  "dark-grey": "#606060", "blue-grey": "#607d8b", black: "#000000", white: "#ffffff",
};
// Colours picked automatically from a label's name (clear on light and dark themes).
const AUTO_COLORS = ["red", "pink", "purple", "indigo", "blue", "cyan", "teal", "green", "amber", "orange", "deep-orange", "brown"];
const haColor = (name) => `var(--${name}-color, ${HA_COLORS[name]})`;
// A colour from YAML: an HA colour name ("light-blue", "light blue") or a hex value.
const resolveColor = (c) => {
  const v = String(c ?? "").trim();
  const name = v.toLowerCase().replace(/[\s_]+/g, "-");
  if (HA_COLORS[name]) return haColor(name);
  if (/^#[0-9a-f]{3,8}$/i.test(v)) return v;
  return null;
};
const hashKey = (s) => {
  let h = 2166136261;
  for (const ch of s) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};
// Due values arrive as "YYYY-MM-DD" or as an ISO datetime ("YYYY-MM-DDTHH:MM:SS+01:00").
const dueDate = (due) => (due ? String(due).slice(0, 10) : "");
const dueHasTime = (due) => !!due && String(due).length > 10;
// Service data for a due date picked in the editor. Keeps the time of day if the item had one.
const dueField = (oldDue, newDate) => {
  if (!newDate) return { due_date: null };
  if (dueHasTime(oldDue)) return { due_datetime: newDate + String(oldDue).slice(10) };
  return { due_date: newDate };
};
const localToday = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Material Design Icons paths (the icon set Home Assistant uses).
const MDI = {
  plus: "M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z",
  close: "M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.41,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z",
  dots: "M12,16A2,2 0 0,1 14,18A2,2 0 0,1 12,20A2,2 0 0,1 10,18A2,2 0 0,1 12,16M12,10A2,2 0 0,1 14,12A2,2 0 0,1 12,14A2,2 0 0,1 10,12A2,2 0 0,1 12,10M12,4A2,2 0 0,1 14,6A2,2 0 0,1 12,8A2,2 0 0,1 10,6A2,2 0 0,1 12,4Z",
  sort: "M18,21L14,17H17V7H14L18,3L22,7H19V17H22M2,19V17H12V19M2,13V11H9V13M2,7V5H6V7H2Z",
  check: "M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z",
  clock: "M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2M16.2,16.2L11,13V7H12.5V12.2L17,14.9L16.2,16.2Z",
  chevronRight: "M8.59,16.58L13.17,12L8.59,7.41L10,6L16,12L10,18L8.59,16.58Z",
  chevronDown: "M7.41,8.58L12,13.17L16.59,8.58L18,10L12,16L6,10L7.41,8.58Z",
  chevronUp: "M7.41,15.41L12,10.83L16.59,15.41L18,14L12,8L6,14L7.41,15.41Z",
  drag: "M21,11H3V9H21V11M21,13H3V15H21V13Z",
  top: "M8,11H11V21H13V11H16L12,7L8,11M4,3V5H20V3H4Z",
  bottom: "M16,13H13V3H11V13H8L12,17L16,13M4,19V21H20V19H4Z",
  sweep: "M15,16H19V18H15V16M15,8H22V10H15V8M15,12H21V14H15V12M3,18A2,2 0 0,0 5,20H11A2,2 0 0,0 13,18V8H3V18M14,5H11L10,4H6L5,5H2V7H14V5Z",
  tag: "M5.5,7A1.5,1.5 0 0,1 4,5.5A1.5,1.5 0 0,1 5.5,4A1.5,1.5 0 0,1 7,5.5A1.5,1.5 0 0,1 5.5,7M21.41,11.58L12.41,2.58C12.05,2.22 11.55,2 11,2H4C2.89,2 2,2.89 2,4V11C2,11.55 2.22,12.05 2.59,12.41L11.58,21.41C11.95,21.77 12.45,22 13,22C13.55,22 14.05,21.77 14.41,21.41L21.41,14.41C21.78,14.05 22,13.55 22,13C22,12.44 21.77,11.94 21.41,11.58Z",
};
const icon = (name, size) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"${size ? ` style="width:${size}px;height:${size}px"` : ""}><path d="${MDI[name]}"></path></svg>`;

class SharedTodoCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._items = [];
    this._reorder = false;
    this._menu = null; // "main" | "completed" | null
    this._confirmClear = false;
    this._filter = null;
    this._showCompleted = false;
    this._adding = false;
    this._addTags = new Set(); // labels picked as chips while adding
    this._extraTags = new Set(); // new labels created in this session, not yet on any item
    this._editingUid = null;
    this._edTags = new Set();
    this._drag = null;
    this._pending = [];
    this._unsub = null;
    this._subscribing = false;
    this._built = false;
    this._error = null;
    this._lastCanMove = null;
    this._onDocClick = (ev) => this._closeMenusOnOutsideClick(ev);
    this._onViewport = () => this._checkKeyboardHidden();
    this._vvMin = null;
  }

  // ---------- Lovelace API ----------
  static getStubConfig(hass) {
    const entity = Object.keys(hass?.states || {}).find((id) => id.startsWith("todo."));
    return { entity: entity || "todo.PLACEHOLDER" };
  }

  setConfig(config) {
    if (!config || typeof config.entity !== "string" || !config.entity.startsWith("todo.")) {
      throw new Error("Set 'entity' to a todo.* entity");
    }
    const entityChanged = this._config && this._config.entity !== config.entity;
    this._config = { title: null, show_completed: true, lists: [], collapsible: false, start_collapsed: false, ...config };
    // Folding is per device and per page load: it always starts from start_collapsed.
    this._collapsed = this._config.collapsible === true && this._config.start_collapsed === true;
    if (entityChanged) this._resubscribe();
    if (this._built) this._renderAll();
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._built) this._build();
    if (!this._unsub) this._subscribe();
    // The entity state (and its supported_features) may arrive after the first render.
    const canMove = this._canMove();
    if (canMove !== this._lastCanMove) {
      this._lastCanMove = canMove;
      this._renderAll();
    }
  }

  connectedCallback() {
    document.addEventListener("click", this._onDocClick, true);
    window.visualViewport?.addEventListener("resize", this._onViewport);
    if (this._hass && !this._unsub) this._subscribe();
  }

  disconnectedCallback() {
    document.removeEventListener("click", this._onDocClick, true);
    window.visualViewport?.removeEventListener("resize", this._onViewport);
    this._unsubscribe();
  }

  // On Android, hiding the keyboard (back gesture or hide button) leaves the field
  // focused, so the next tap on a chip would show the keyboard again. While the field
  // has focus, track the smallest visible height (keyboard open); if the visible area
  // grows back clearly, the keyboard was hidden: let go of the focus.
  _checkKeyboardHidden() {
    const vv = window.visualViewport;
    const input = this._built ? this.shadowRoot.activeElement : null;
    if (!vv || !input || !["add-input", "add-newtag"].includes(input.id)) {
      this._vvMin = null;
      return;
    }
    if (this._vvMin === null || vv.height < this._vvMin) {
      this._vvMin = vv.height;
    } else if (vv.height - this._vvMin > 120) {
      this._vvMin = null;
      input.blur();
    }
  }

  getCardSize() {
    if (this._collapsed) return 1;
    return 2 + Math.min(this._activeItems().length, 10);
  }

  getGridOptions() {
    // A foldable card must be allowed down to the height of its title row.
    return { columns: 12, min_columns: 6, min_rows: this._config?.collapsible ? 1 : 3 };
  }

  // ---------- Subscription ----------
  async _subscribe() {
    if (this._subscribing || this._unsub || !this._hass || !this._config || !this.isConnected) return;
    this._subscribing = true;
    try {
      const unsub = await this._hass.connection.subscribeMessage(
        (msg) => this._onItems(msg.items || []),
        { type: "todo/item/subscribe", entity_id: this._config.entity }
      );
      if (!this.isConnected) {
        unsub();
      } else {
        this._unsub = unsub;
        this._error = null;
      }
    } catch (e) {
      this._error = e?.message || String(e);
      this._renderAll();
    } finally {
      this._subscribing = false;
    }
  }

  _unsubscribe() {
    if (this._unsub) {
      const u = this._unsub;
      this._unsub = null;
      Promise.resolve(u()).catch(() => {});
    }
  }

  _resubscribe() {
    this._unsubscribe();
    this._items = [];
    this._subscribe();
  }

  _onItems(items) {
    this._items = items;
    this._checkPending();
    // Don't redraw rows under the user's finger; the drop renders.
    if (this._drag) return;
    this._renderList();
    this._renderPick();
  }

  // ---------- Helpers ----------
  _activeItems() {
    return this._items.filter((i) => i.status !== "completed");
  }
  _completedItems() {
    return this._items.filter((i) => i.status === "completed");
  }
  _visibleActive() {
    return this._activeItems().filter((i) => this._matchesFilter(i));
  }
  // Labels used on any item (plus, if asked, ones created while adding), one spelling per
  // label, sorted.
  _allTags(withExtra = true) {
    const byKey = new Map();
    const add = (t) => byKey.has(tagKey(t)) || byKey.set(tagKey(t), t);
    for (const i of this._items) parseTags(i.description).forEach(add);
    if (withExtra) this._extraTags.forEach(add);
    return [...byKey.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  }
  // The spelling already in use for this label, if any.
  _canonTag(t) {
    const k = tagKey(t);
    return this._allTags().find((x) => tagKey(x) === k) || normTag(t);
  }
  // CSS colour of a label: from label_colors in the YAML, else one picked from its name.
  _tagColor(t) {
    const k = tagKey(t);
    const map = this._config?.label_colors;
    if (map && typeof map === "object") {
      for (const [label, c] of Object.entries(map)) {
        if (tagKey(label) === k) {
          const css = resolveColor(c);
          if (css) return css;
        }
      }
    }
    return haColor(AUTO_COLORS[hashKey(k) % AUTO_COLORS.length]);
  }
  _dot(t) {
    return `<span class="dot" style="--c:${esc(this._tagColor(t))}"></span>`;
  }
  // Items that still have labels in the pre-0.4.0 "#label" form.
  _legacyItems() {
    return this._items.filter((i) => !parseTags(i.description).length && legacySplit(i.description));
  }
  // Reorder and add-to-top need todo/item/move, which only entities with MOVE_TODO_ITEM support.
  _canMove() {
    const features = this._hass?.states[this._config?.entity]?.attributes?.supported_features || 0;
    return (features & FEATURE_MOVE) !== 0;
  }
  _matchesFilter(item) {
    return !this._filter || parseTags(item.description).some((t) => tagKey(t) === this._filter);
  }
  _call(service, data) {
    return this._hass
      .callService("todo", service, data, { entity_id: this._config.entity })
      .catch((e) => this._toast(e?.message || String(e)));
  }
  _toast(message) {
    this.dispatchEvent(new CustomEvent("hass-notification", { detail: { message }, bubbles: true, composed: true }));
  }
  _formatDue(due) {
    const d = dueDate(due);
    if (!d) return "";
    const [y, m, day] = d.split("-").map(Number);
    const lang = this._hass?.locale?.language || navigator.language;
    let out;
    try {
      out = new Date(y, m - 1, day).toLocaleDateString(lang, { day: "numeric", month: "short" });
    } catch (e) {
      out = d;
    }
    return dueHasTime(due) ? `${out} ${String(due).slice(11, 16)}` : out;
  }
  $(id) {
    return this.shadowRoot.getElementById(id);
  }

  // ---------- Actions ----------
  async _addItem(summary, tags, position) {
    if (!summary) return;
    const data = { item: summary };
    const desc = buildDescription(tags, "");
    if (desc) data.description = desc;

    const waitForUid = position === "top" && this._canMove() ? this._waitForNew(summary) : null;
    await this._call("add_item", data);
    if (waitForUid) {
      const uid = await waitForUid;
      if (uid) await this._move(uid, undefined);
    }
  }

  // Resolves with the uid of the new item once it appears in the subscription.
  _waitForNew(summary) {
    const known = new Set(this._items.map((i) => i.uid));
    return new Promise((resolve) => {
      const entry = { summary, known, resolve };
      entry.timer = setTimeout(() => {
        this._pending = this._pending.filter((x) => x !== entry);
        this._toast("Item added, but it could not be moved to the top");
        resolve(null);
      }, 5000);
      this._pending.push(entry);
    });
  }

  _checkPending() {
    for (const entry of [...this._pending]) {
      const found = this._items.find((i) => !entry.known.has(i.uid) && i.summary === entry.summary);
      if (found) {
        clearTimeout(entry.timer);
        this._pending = this._pending.filter((x) => x !== entry);
        entry.resolve(found.uid);
      }
    }
  }

  _move(uid, previousUid) {
    const msg = { type: "todo/item/move", entity_id: this._config.entity, uid };
    if (previousUid) msg.previous_uid = previousUid;
    return this._hass.callWS(msg).catch((e) => this._toast(e?.message || String(e)));
  }

  // Moves an item to position k of the visible active list (the list as filtered).
  // The new position is resolved against the full list, and applied locally at once
  // so the row does not jump back while the server catches up.
  _moveTo(uid, k) {
    if (!this._canMove()) return;
    const others = this._visibleActive().filter((i) => i.uid !== uid);
    if (k < 0 || k > others.length) return;
    const full = this._items.filter((i) => i.uid !== uid);
    let prevUid;
    if (k > 0) {
      prevUid = others[k - 1].uid;
    } else {
      if (!others.length) return;
      const fi = full.findIndex((i) => i.uid === others[0].uid);
      prevUid = fi > 0 ? full[fi - 1].uid : undefined;
    }
    const item = this._items.find((i) => i.uid === uid);
    if (!item) return;
    const at = prevUid ? full.findIndex((i) => i.uid === prevUid) + 1 : 0;
    full.splice(at, 0, item);
    this._items = full;
    this._renderList();
    this._move(uid, prevUid);
  }

  _toggle(uid) {
    const item = this._items.find((i) => i.uid === uid);
    if (!item) return;
    this._call("update_item", {
      item: uid,
      status: item.status === "completed" ? "needs_action" : "completed",
    });
  }

  // ---------- Build ----------
  _build() {
    this._built = true;
    this.shadowRoot.innerHTML = `
      <style>${SharedTodoCard.styles}</style>
      <ha-card id="card">
        <div class="header">
          <h1 class="title" id="title"></h1>
          <button class="icon add-btn" id="add-btn" aria-label="Add item">${icon("plus")}</button>
          <button class="icon" id="menu-btn" aria-label="Menu" aria-haspopup="menu">${icon("dots")}</button>
          <button class="tonal" id="reorder-done" hidden>Done</button>
          <div class="menu" id="menu" role="menu" hidden>
            <button role="menuitem" id="m-reorder">${icon("sort")}<span>Reorder items</span></button>
            <button role="menuitem" id="m-convert" hidden></button>
          </div>
          <form class="add" id="add" hidden autocomplete="off" aria-label="Add item">
          <input id="add-input" type="text" enterkeyhint="done" aria-label="New item" placeholder="Item, e.g. milk" />
          <div class="pick" id="pick" role="group" aria-label="Labels">
            <span class="pick-chips" id="pick-chips"></span>
            <span class="newtag" id="add-newtag-wrap" hidden>
              <input id="add-newtag" type="text" enterkeyhint="done" maxlength="40" aria-label="New label" placeholder="New label" />
              <button type="button" class="newtag-ok" id="add-newtag-ok" aria-label="Add label">${icon("check", 20)}</button>
            </span>
          </div>
          <div class="add-actions">
            <button type="button" class="outline" id="add-top">${icon("top", 18)}<span>Add to top</span></button>
            <button type="submit" class="filled" id="add-bottom">${icon("bottom", 18)}<span id="add-bottom-label">Add to bottom</span></button>
          </div>
          </form>
        </div>
        <div class="chips" id="chips"></div>
        <div class="error" id="error" hidden></div>
        <ul class="list" id="active"></ul>
        <div class="done-wrap" id="done-wrap">
          <div class="done-head">
            <button class="done-toggle" id="done-toggle"></button>
            <button class="icon" id="done-menu-btn" aria-label="Completed items menu" aria-haspopup="menu">${icon("dots")}</button>
            <div class="menu" id="done-menu" role="menu" hidden>
              <button role="menuitem" id="m-clear"></button>
            </div>
          </div>
          <ul class="list" id="completed" hidden></ul>
        </div>
        <dialog id="editor" aria-labelledby="ed-title"></dialog>
      </ha-card>`;

    const $ = (id) => this.$(id);

    // Header and menus
    $("title").addEventListener("click", (ev) => {
      if (ev.target.closest("#title-btn")) this._setCollapsed(!this._collapsed);
    });
    $("add-btn").addEventListener("click", () => (this._adding ? this._closeAdd() : this._openAdd()));
    $("menu-btn").addEventListener("click", () => this._toggleMenu("main"));
    $("done-menu-btn").addEventListener("click", () => this._toggleMenu("completed"));
    $("m-reorder").addEventListener("click", () => {
      this._menu = null;
      this._closeAdd(false);
      this._reorder = true;
      this._renderAll();
    });
    $("reorder-done").addEventListener("click", () => {
      this._reorder = false;
      this._renderAll();
    });
    $("m-convert").addEventListener("click", () => {
      this._closeMenus();
      this._convertLegacy();
    });
    $("m-clear").addEventListener("click", () => {
      const n = this._completedItems().length;
      if (!n) return this._closeMenus();
      if (!this._confirmClear) {
        this._confirmClear = true;
        return this._renderMenus();
      }
      this._closeMenus();
      this._call("remove_completed_items", {});
    });

    // Add panel
    const input = $("add-input");
    $("add").addEventListener("submit", (ev) => {
      ev.preventDefault();
      this._submitAdd("bottom");
    });
    $("add-top").addEventListener("click", () => this._submitAdd("top"));
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") this._closeAdd();
    });
    const newTag = $("add-newtag");
    newTag.addEventListener("keydown", (ev) => {
      // Enter creates the label (it must not submit the form and add the item).
      if (ev.key === "Enter") {
        ev.preventDefault();
        this._commitAddTag();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        this._closeAddTagField();
        input.focus();
      }
    });
    // Height before the keyboard opens; the resize that opens it then lowers _vvMin.
    for (const field of [input, newTag]) {
      field.addEventListener("focus", () => (this._vvMin = window.visualViewport?.height ?? null));
    }
    // Tapping chips and the add buttons must not take focus from the field, or the
    // phone keyboard closes and reopens while typing.
    for (const id of ["pick", "add-top", "add-bottom"]) {
      for (const type of ["pointerdown", "mousedown"]) {
        $(id).addEventListener(type, (ev) => {
          if (ev.target.closest("button")) ev.preventDefault();
        });
      }
    }
    $("pick").addEventListener("click", (ev) => {
      const btn = ev.target.closest("button");
      if (!btn) return;
      if (btn.id === "add-newtag-ok") return this._commitAddTag();
      if (btn.dataset.pickNew !== undefined) {
        // "+ New" turns into a small field; this is a request to type, so the keyboard opens.
        $("add-newtag-wrap").hidden = false;
        this._renderPick();
        newTag.focus();
        return;
      }
      const tag = btn.dataset.pick;
      if (this._addTags.has(tag)) this._addTags.delete(tag);
      else this._addTags.add(tag);
      this._renderPick();
    });

    // Filter chips, completed toggle
    $("chips").addEventListener("click", (ev) => {
      const tag = ev.target.closest("[data-tag]")?.dataset.tag;
      if (tag === undefined) return;
      this._filter = this._filter === tag || tag === "" ? null : tag;
      this._renderList();
    });
    $("done-toggle").addEventListener("click", () => {
      this._showCompleted = !this._showCompleted;
      this._renderList();
    });

    // Rows
    for (const id of ["active", "completed"]) {
      $(id).addEventListener("click", (ev) => {
        const row = ev.target.closest("[data-uid]");
        if (!row) return;
        const action = ev.target.closest("[data-action]")?.dataset.action;
        if (action === "toggle") this._toggle(row.dataset.uid);
        else if (action === "edit" && !this._reorder) this._openEditor(row.dataset.uid);
      });
    }
    $("active").addEventListener("pointerdown", (ev) => this._dragStart(ev));
    $("active").addEventListener("keydown", (ev) => this._handleKey(ev));

    // Editor dialog
    const ed = $("editor");
    ed.addEventListener("close", () => {
      this._editingUid = null;
      ed.innerHTML = "";
    });
    // A click on the backdrop lands on the <dialog> itself.
    ed.addEventListener("click", (ev) => {
      if (ev.target === ed) ed.close();
    });

    this._renderAll();
  }

  // ---------- Folding ----------
  _setCollapsed(collapsed) {
    this._collapsed = collapsed;
    if (collapsed) {
      // Folding closes the add panel and menus; it never opens the keyboard.
      if (this._adding) this._closeAdd(false);
      this._menu = null;
      this._confirmClear = false;
    }
    this._renderAll(); // _renderTitle keeps keyboard focus on the button
  }

  _renderTitle() {
    const name =
      this._config.title ?? this._hass?.states[this._config.entity]?.attributes.friendly_name ?? this._config.entity;
    const title = this.$("title");
    const foldable = this._config.collapsible === true && !this._reorder;
    title.classList.toggle("foldable", foldable);
    if (!foldable) {
      title.textContent = this._reorder ? "Reorder items" : name;
      return;
    }
    const n = this._activeItems().length;
    const count = this._collapsed
      ? `<span class="count${n ? "" : " zero"}" aria-hidden="true">${n}</span><span class="sr">, ${n} to do</span>`
      : "";
    const html = `<button type="button" class="title-btn" id="title-btn" aria-expanded="${!this._collapsed}">` +
      `<span class="title-text">${esc(name)}</span>${count}${icon(this._collapsed ? "chevronDown" : "chevronUp")}</button>`;
    // Only redraw when something changed, so keyboard focus stays on the button.
    if (title.innerHTML !== html) {
      const hadFocus = this.shadowRoot.activeElement?.id === "title-btn";
      title.innerHTML = html;
      if (hadFocus) this.$("title-btn").focus({ preventScroll: true });
    }
  }

  // ---------- Menus ----------
  _toggleMenu(which) {
    this._menu = this._menu === which ? null : which;
    this._confirmClear = false;
    this._renderMenus();
  }
  _closeMenus() {
    if (!this._menu) return;
    this._menu = null;
    this._confirmClear = false;
    this._renderMenus();
  }
  _closeMenusOnOutsideClick(ev) {
    const path = ev.composedPath();
    // The add panel floats over the list; a tap anywhere else closes it.
    if (this._adding && !path.includes(this.$("add")) && !path.includes(this.$("add-btn"))) {
      this._closeAdd();
      // Inside the card, the closing tap does nothing else (no accidental tick or edit).
      if (path.includes(this)) {
        ev.stopPropagation();
        ev.preventDefault();
      }
      return;
    }
    if (!this._menu) return;
    const keep = this._menu === "main" ? ["menu", "menu-btn"] : ["done-menu", "done-menu-btn"];
    if (!keep.some((id) => path.includes(this.$(id)))) this._closeMenus();
  }
  _renderMenus() {
    if (!this._built || !this._config) return;
    const $ = (id) => this.$(id);
    // ⋮ holds Reorder (needs MOVE support) and, while old #labels exist, Convert.
    const canMove = this._canMove();
    const legacy = this._legacyItems().length;
    const folded = this._collapsed && !this._reorder;
    $("menu-btn").hidden = this._reorder || folded || (!canMove && !legacy);
    $("m-reorder").hidden = !canMove;
    $("m-convert").hidden = !legacy;
    $("m-convert").innerHTML = `${icon("tag")}<span>Convert old #labels (${legacy} ${legacy === 1 ? "item" : "items"})</span>`;
    if ($("menu-btn").hidden && this._menu === "main") this._menu = null;
    $("menu").hidden = this._menu !== "main";
    $("done-menu").hidden = this._menu !== "completed";
    $("menu-btn").setAttribute("aria-expanded", String(this._menu === "main"));
    $("done-menu-btn").setAttribute("aria-expanded", String(this._menu === "completed"));
    const n = this._completedItems().length;
    $("m-clear").innerHTML = this._confirmClear
      ? `${icon("sweep")}<span>Tap again to delete ${n}</span>`
      : `${icon("sweep")}<span>Clear completed</span>`;
    $("m-clear").classList.toggle("danger", this._confirmClear);
  }

  // ---------- Adding ----------
  _openAdd() {
    this._adding = true;
    this._menu = null;
    this._renderAll();
    this.$("add-input").focus();
  }

  _closeAdd(render = true) {
    this._adding = false;
    this._addTags.clear();
    this._extraTags.clear();
    this._closeAddTagField();
    const input = this.$("add-input");
    if (input) {
      input.value = "";
      input.blur();
    }
    if (render) this._renderAll();
  }

  _submitAdd(position) {
    const input = this.$("add-input");
    const summary = input.value.trim();
    if (!summary) {
      input.focus();
      return;
    }
    // A label typed in the "new label" field but not confirmed still counts.
    const pending = normTag(this.$("add-newtag").value);
    if (pending) this._addTags.add(this._canonTag(pending));
    const tags = [...this._addTags];
    input.value = "";
    this._addItem(summary, tags, position);
    // One item per opening: close the panel (and the keyboard) once it is added.
    this._closeAdd();
  }

  // Adds the label typed in the "new label" field, picked, and goes back to the item field.
  _commitAddTag() {
    const field = this.$("add-newtag");
    const t = normTag(field.value);
    if (t) {
      const name = this._canonTag(t);
      this._extraTags.add(name);
      this._addTags.add(name);
    }
    this._closeAddTagField();
    this._renderPick();
    this.$("add-input").focus();
  }

  _closeAddTagField() {
    const field = this.$("add-newtag");
    if (!field) return;
    field.value = "";
    this.$("add-newtag-wrap").hidden = true;
  }

  // Label chips: a coloured dot, or a check mark when picked; "+ New" while its field is closed.
  _tagChipsHtml(tags, picked, showNew) {
    return (
      tags
        .map((t) => {
          const on = picked.has(t);
          return `<button type="button" class="chip ${on ? "on" : "dotted"}" data-pick="${esc(t)}" aria-pressed="${on}">${on ? icon("check", 18) : this._dot(t)}${esc(t)}</button>`;
        })
        .join("") + (showNew ? `<button type="button" class="chip new" data-pick-new>${icon("plus", 18)}New</button>` : "")
    );
  }

  _renderPick() {
    if (!this._built || !this._adding) return;
    this.$("pick-chips").innerHTML = this._tagChipsHtml(this._allTags(), this._addTags, this.$("add-newtag-wrap").hidden);
  }

  // Rewrites "#label" first lines (before v0.4.0) to the 🏷️ form, for everyone.
  async _convertLegacy() {
    const items = this._legacyItems();
    for (const item of items) {
      const { tags, notes } = legacySplit(item.description);
      await this._call("update_item", { item: item.uid, description: buildDescription(tags, notes) });
    }
    if (items.length) this._toast(`Labels converted on ${items.length} ${items.length === 1 ? "item" : "items"}`);
  }

  // ---------- Drag to reorder ----------
  _dragStart(ev) {
    const handle = ev.target.closest('[data-action="drag"]');
    if (!handle || !this._reorder || (ev.button !== undefined && ev.button > 0)) return;
    ev.preventDefault();
    const row = handle.closest(".row");
    const rows = [...this.$("active").querySelectorAll(".row")];
    const idx = rows.indexOf(row);
    if (idx < 0) return;
    const rects = rows.map((r) => r.getBoundingClientRect());
    this._drag = { uid: row.dataset.uid, row, rows, rects, idx, target: idx, startY: ev.clientY };
    row.classList.add("dragging");
    try {
      handle.setPointerCapture(ev.pointerId);
    } catch (e) {
      /* pointer capture is best effort */
    }
    const move = (e) => this._dragMove(e);
    const end = (e) => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      this._dragEnd(e.type === "pointercancel");
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }

  _dragMove(ev) {
    const d = this._drag;
    if (!d) return;
    const dy = ev.clientY - d.startY;
    d.row.style.transform = `translateY(${dy}px)`;
    const own = d.rects[d.idx];
    const center = own.top + own.height / 2 + dy;
    let target = 0;
    d.rects.forEach((r, j) => {
      if (j !== d.idx && r.top + r.height / 2 < center) target++;
    });
    d.target = target;
    const h = own.height;
    d.rows.forEach((r, j) => {
      if (j === d.idx) return;
      let shift = 0;
      if (d.idx < target && j > d.idx && j <= target) shift = -h;
      else if (target < d.idx && j >= target && j < d.idx) shift = h;
      r.style.transform = shift ? `translateY(${shift}px)` : "";
    });
  }

  _dragEnd(cancelled) {
    const d = this._drag;
    this._drag = null;
    if (!d) return;
    d.rows.forEach((r) => {
      r.style.transform = "";
      r.classList.remove("dragging");
    });
    if (!cancelled && d.target !== d.idx) this._moveTo(d.uid, d.target);
    else this._renderList();
  }

  // Keyboard fallback: arrow keys on a focused handle move the item one step.
  _handleKey(ev) {
    const handle = ev.target.closest('[data-action="drag"]');
    if (!handle || (ev.key !== "ArrowUp" && ev.key !== "ArrowDown")) return;
    ev.preventDefault();
    const uid = handle.closest(".row").dataset.uid;
    const visible = this._visibleActive();
    const idx = visible.findIndex((i) => i.uid === uid);
    const k = ev.key === "ArrowUp" ? idx - 1 : idx + 1;
    if (idx < 0 || k < 0 || k >= visible.length) return;
    this._moveTo(uid, k); // _renderList keeps the focus on this handle
  }

  // ---------- Rendering ----------
  _renderAll() {
    if (!this._built || !this._config) return;
    const $ = (id) => this.$(id);
    const canMove = this._canMove();
    if (!canMove) this._reorder = false;
    const folded = this._collapsed && !this._reorder;
    if (folded) {
      this._adding = false;
      this._menu = null;
    }
    this.$("card").classList.toggle("folded", folded);

    $("add-btn").hidden = this._reorder || folded;
    $("add-btn").classList.toggle("on", this._adding);
    $("add-btn").setAttribute("aria-label", this._adding ? "Close adding" : "Add item");
    $("add-btn").innerHTML = icon(this._adding ? "close" : "plus");
    $("reorder-done").hidden = !this._reorder;

    $("add").hidden = !this._adding || this._reorder;
    $("add-top").hidden = !canMove;
    $("add-bottom-label").textContent = canMove ? "Add to bottom" : "Add";

    this._renderMenus();
    this._renderPick();
    this._renderList();
  }

  _renderList() {
    if (!this._built || !this._config) return;
    const $ = (id) => this.$(id);
    this._renderTitle();
    this._renderMenus();

    $("error").hidden = !this._error;
    $("error").textContent = this._error ? `Could not load ${this._config.entity}: ${this._error}` : "";

    // Filter chips (the filter is kept as the label's lower-case key)
    const allTags = this._allTags(false);
    if (this._filter && !allTags.some((t) => tagKey(t) === this._filter)) this._filter = null;
    $("chips").hidden = allTags.length === 0;
    $("chips").innerHTML = allTags.length
      ? `<button class="chip ${this._filter ? "" : "on"}" data-tag="" aria-pressed="${!this._filter}">All</button>` +
        allTags
          .map((t) => {
            const on = this._filter === tagKey(t);
            return `<button class="chip dotted ${on ? "on" : ""}" data-tag="${esc(tagKey(t))}" aria-pressed="${on}">${this._dot(t)}${esc(t)}</button>`;
          })
          .join("")
      : "";

    const active = this._visibleActive();
    // Keep keyboard focus on a drag handle across redraws (arrow-key reordering).
    const focusedHandle = this.shadowRoot.activeElement?.closest?.('[data-action="drag"]');
    const focusUid = focusedHandle?.closest(".row")?.dataset.uid;
    $("active").classList.toggle("reorder", this._reorder);
    $("active").innerHTML = active.length
      ? active.map((i) => this._rowHtml(i, false)).join("")
      : `<li class="empty">${this._filter ? "No items with this label" : "Nothing to do"}</li>`;
    if (focusUid) {
      const row = [...$("active").querySelectorAll(".row")].find((r) => r.dataset.uid === focusUid);
      row?.querySelector('[data-action="drag"]')?.focus();
    }

    const completed = this._completedItems().filter((i) => this._matchesFilter(i));
    $("done-wrap").hidden = this._reorder || !this._config.show_completed || completed.length === 0;
    $("done-toggle").innerHTML = `${icon(this._showCompleted ? "chevronDown" : "chevronRight", 20)}<span>Completed (${completed.length})</span>`;
    $("done-toggle").setAttribute("aria-expanded", String(this._showCompleted));
    $("completed").hidden = !this._showCompleted;
    $("completed").innerHTML = this._showCompleted ? completed.map((i) => this._rowHtml(i, true)).join("") : "";

    if (this._editingUid && !this._items.some((i) => i.uid === this._editingUid)) this.$("editor").close();
  }

  _rowHtml(item, done) {
    const { tags, notes: allNotes } = splitDescription(item.description);
    const notes = allNotes.split("\n")[0];
    const due = dueDate(item.due);
    const overdue = due && !done && due < localToday();
    const reorder = this._reorder && !done;
    const meta =
      tags.length || due || notes
        ? `<span class="meta">
            ${tags.map((t) => `<span class="tag" style="--c:${esc(this._tagColor(t))}">${esc(t)}</span>`).join("")}
            ${due ? `<span class="due ${overdue ? "overdue" : ""}">${icon("clock", 14)}${esc(this._formatDue(item.due))}</span>` : ""}
            ${notes ? `<span class="notes">${esc(notes)}</span>` : ""}
          </span>`
        : "";
    return `
      <li class="row ${done ? "is-done" : ""}" data-uid="${esc(item.uid)}">
        ${reorder ? "" : `<button class="check" data-action="toggle" aria-label="${done ? "Mark as not done" : "Mark as done"}: ${esc(item.summary)}">${done ? icon("check", 16) : ""}</button>`}
        ${reorder
          ? `<span class="body"><span class="summary">${esc(item.summary)}</span>${meta}</span>
             <button class="icon handle" data-action="drag" aria-label="Move ${esc(item.summary)}. Drag, or use the arrow keys.">${icon("drag")}</button>`
          : `<button class="body" data-action="edit"><span class="summary">${esc(item.summary)}</span>${meta}</button>`}
      </li>`;
  }

  // ---------- Editor ----------
  _openEditor(uid) {
    const item = this._items.find((i) => i.uid === uid);
    if (!item) return;
    this._editingUid = uid;
    // An item with old "#labels" opens with them as labels, so saving converts it.
    const parts = (!parseTags(item.description).length && legacySplit(item.description)) || splitDescription(item.description);
    this._edTags = new Set(parts.tags.map((t) => this._canonTag(t)));
    const lists = (this._config.lists || []).filter((e) => e !== this._config.entity);
    const ed = this.$("editor");
    const timeNote = dueHasTime(item.due) ? ` <span class="hint">(time ${esc(String(item.due).slice(11, 16))} is kept)</span>` : "";
    ed.innerHTML = `
      <form method="dialog" class="dlg" id="ed-form" tabindex="-1" autofocus>
        <div class="dlg-head">
          <button type="button" class="icon" id="ed-close" aria-label="Close">${icon("close")}</button>
          <h2 id="ed-title">Edit item</h2>
        </div>
        <div class="dlg-body">
          <label class="field"><span class="label">Name</span><input id="ed-summary" type="text" value="${esc(item.summary)}" /></label>
          <div class="field"><span class="label" id="ed-tags-label">Labels</span>
            <div class="pick" id="ed-tags" role="group" aria-labelledby="ed-tags-label">
              <span class="pick-chips" id="ed-tag-chips"></span>
              <span class="newtag" id="ed-newtag-wrap" hidden>
                <input id="ed-newtag" type="text" enterkeyhint="done" maxlength="40" aria-label="New label" placeholder="New label" />
                <button type="button" class="newtag-ok" id="ed-newtag-ok" aria-label="Add label">${icon("check", 20)}</button>
              </span>
            </div>
          </div>
          <label class="field"><span class="label">Due date${timeNote}</span><input id="ed-due" type="date" value="${esc(dueDate(item.due))}" /></label>
          <label class="field"><span class="label">Notes</span><textarea id="ed-notes" rows="4">${esc(parts.notes)}</textarea></label>
          ${lists.length
            ? `<label class="field"><span class="label">Move to list</span><select id="ed-move"><option value="">${esc(this._listName(this._config.entity))} (this list)</option>${lists
                .map((e) => `<option value="${esc(e)}">${esc(this._listName(e))}</option>`)
                .join("")}</select></label>`
            : ""}
        </div>
        <div class="dlg-foot">
          <button type="button" class="text danger" id="ed-delete">Delete</button>
          <span class="spacer"></span>
          <button type="button" class="text" id="ed-cancel">Cancel</button>
          <button type="button" class="filled" id="ed-save">Save</button>
        </div>
      </form>`;
    this._renderEdTags();
    const q = (sel) => ed.querySelector(sel);
    q("#ed-close").addEventListener("click", () => ed.close());
    q("#ed-cancel").addEventListener("click", () => ed.close());
    q("#ed-save").addEventListener("click", () => this._saveEdit());
    q("#ed-delete").addEventListener("click", () => this._deleteEditing());
    q("#ed-move")?.addEventListener("change", (ev) => this._moveToList(ev.target.value));
    const commitTag = () => {
      const t = normTag(q("#ed-newtag").value);
      if (t) this._edTags.add(this._canonTag(t));
      q("#ed-newtag").value = "";
      q("#ed-newtag-wrap").hidden = true;
      this._renderEdTags();
    };
    q("#ed-tags").addEventListener("click", (ev) => {
      const btn = ev.target.closest("button");
      if (!btn) return;
      if (btn.id === "ed-newtag-ok") return commitTag();
      if (btn.dataset.pickNew !== undefined) {
        q("#ed-newtag-wrap").hidden = false;
        this._renderEdTags();
        q("#ed-newtag").focus();
        return;
      }
      const t = btn.dataset.pick;
      if (this._edTags.has(t)) this._edTags.delete(t);
      else this._edTags.add(t);
      this._renderEdTags();
    });
    q("#ed-newtag").addEventListener("keydown", (ev) => {
      // Enter adds the label; Escape closes only this field, not the dialog.
      if (ev.key === "Enter") {
        ev.preventDefault();
        commitTag();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        q("#ed-newtag").value = "";
        q("#ed-newtag-wrap").hidden = true;
        this._renderEdTags();
      }
    });
    ed.showModal();
  }

  _listName(entity) {
    return this._hass?.states[entity]?.attributes.friendly_name || entity;
  }

  _renderEdTags() {
    const ed = this.$("editor");
    const box = ed.querySelector("#ed-tag-chips");
    if (!box) return;
    const byKey = new Map(this._allTags().map((t) => [tagKey(t), t]));
    for (const t of this._edTags) if (!byKey.has(tagKey(t))) byKey.set(tagKey(t), t);
    const tags = [...byKey.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    box.innerHTML = this._tagChipsHtml(tags, this._edTags, ed.querySelector("#ed-newtag-wrap").hidden);
  }

  async _saveEdit() {
    const ed = this.$("editor");
    const item = this._items.find((i) => i.uid === this._editingUid);
    if (!item) return ed.close();
    const q = (sel) => ed.querySelector(sel);
    const summary = q("#ed-summary").value.trim();
    if (!summary) return this._toast("The item needs a name");
    // A label typed in the "new label" field but not confirmed with Enter still counts.
    const pendingTag = normTag(q("#ed-newtag").value);
    if (pendingTag) this._edTags.add(this._canonTag(pendingTag));
    const notes = q("#ed-notes").value;
    const due = q("#ed-due").value;
    const data = { item: item.uid, description: buildDescription([...this._edTags], notes) };
    if (summary !== item.summary) data.rename = summary;
    // Only touch the due field when the date changed, so a due time set elsewhere survives a save.
    if (due !== dueDate(item.due)) Object.assign(data, dueField(item.due, due));
    await this._call("update_item", data);
    ed.close();
  }

  async _deleteEditing() {
    const uid = this._editingUid;
    this.$("editor").close();
    if (uid) await this._call("remove_item", { item: uid });
  }

  // Add to the target list, then remove from this one (no native cross-list move).
  async _moveToList(target) {
    const item = this._items.find((i) => i.uid === this._editingUid);
    if (!item || !target) return;
    const data = { item: item.summary };
    if (item.description) data.description = item.description;
    if (item.due) {
      if (dueHasTime(item.due)) data.due_datetime = String(item.due);
      else data.due_date = dueDate(item.due);
    }
    try {
      await this._hass.callService("todo", "add_item", data, { entity_id: target });
      await this._hass.callService("todo", "remove_item", { item: item.uid }, { entity_id: this._config.entity });
      this.$("editor").close();
    } catch (e) {
      this._toast(e?.message || String(e));
    }
  }

  // ---------- Styles ----------
  // Only Home Assistant theme variables, with HA's defaults as fallbacks.
  static get styles() {
    return `
      :host {
        display: block;
        --stc-primary: var(--primary-color, #009ac7);
        --stc-tint: color-mix(in srgb, var(--primary-color, #009ac7) 15%, transparent);
        --stc-text: var(--primary-text-color, #141414);
        --stc-text2: var(--secondary-text-color, #5e5e5e);
        --stc-divider: var(--divider-color, rgba(0, 0, 0, 0.12));
        --stc-surface: var(--ha-card-background, var(--card-background-color, #fff));
        --stc-hover: color-mix(in srgb, var(--primary-text-color, #141414) 6%, transparent);
        --stc-radius-md: var(--ha-border-radius-md, 8px);
        --stc-fs-s: var(--ha-font-size-s, 12px);
        --stc-fs-m: var(--ha-font-size-m, 14px);
        --stc-fs-l: var(--ha-font-size-l, 16px);
        --stc-fw-medium: var(--ha-font-weight-medium, 500);
      }
      ha-card { position: relative; font-size: var(--stc-fs-m); color: var(--stc-text); padding-bottom: 4px; }
      [hidden] { display: none !important; }
      button { font: inherit; color: inherit; background: none; border: none; padding: 0; margin: 0; cursor: pointer; }
      button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible {
        outline: 2px solid var(--stc-primary); outline-offset: 1px; }
      svg { width: 24px; height: 24px; fill: currentColor; flex: none; display: block; }

      /* Header */
      .header { position: relative; display: flex; align-items: center; padding: 6px 4px 0 0; }
      .title { flex: 1; min-width: 0; margin: 0; padding: 12px 16px; font-size: var(--ha-card-header-font-size, var(--ha-font-size-2xl, 24px));
        font-weight: var(--ha-font-weight-normal, 400); line-height: var(--ha-line-height-condensed, 1.2); letter-spacing: -0.012em;
        color: var(--ha-card-header-color, var(--stc-text)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      /* Foldable title: the whole row is one button; folded shows the count of items to do */
      .title.foldable { padding: 0; }
      .title-btn { width: 100%; display: flex; align-items: center; gap: 10px; padding: 12px 8px 12px 16px; text-align: left;
        border-radius: 12px; font: inherit; letter-spacing: inherit; color: inherit; }
      .title-btn svg { margin-left: auto; color: var(--stc-text2); }
      .title-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .count { flex: none; min-width: 24px; height: 24px; box-sizing: border-box; padding: 0 8px; border-radius: 12px;
        background: var(--stc-tint); color: var(--stc-primary); font-size: 13px; font-weight: var(--stc-fw-medium);
        line-height: 24px; letter-spacing: normal; text-align: center; }
      .count.zero { background: color-mix(in srgb, var(--stc-text) 8%, transparent); color: var(--stc-text2); }
      .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
      .folded .header ~ *:not(dialog) { display: none !important; }
      .folded .header { padding-right: 8px; }
      .icon { width: 48px; height: 48px; border-radius: 50%; display: flex; align-items: center; justify-content: center;
        color: var(--stc-text2); flex: none; }
      .icon:hover { background: var(--stc-hover); }
      .add-btn { color: var(--stc-primary); }
      .add-btn.on { background: var(--stc-tint); }
      .tonal { height: 36px; padding: 0 16px; margin-right: 8px; border-radius: 9999px; background: var(--stc-tint);
        color: var(--stc-primary); font-weight: var(--stc-fw-medium); }

      /* Floating menus: they overlay the card and never change its size */
      .menu { position: absolute; top: 100%; right: 8px; z-index: 5; min-width: 200px; padding: 6px 0;
        background: var(--stc-surface); border: 1px solid var(--stc-divider); border-radius: 12px;
        box-shadow: 0 4px 16px rgba(0, 0, 0, 0.24); }
      .menu button { width: 100%; height: 48px; display: flex; align-items: center; gap: 16px; padding: 0 16px;
        text-align: left; white-space: nowrap; }
      .menu button svg { color: var(--stc-text2); }
      .menu button:hover { background: var(--stc-hover); }
      .menu button.danger, .menu button.danger svg { color: var(--error-color, #db4437); }

      /* Add panel: floats over the list under the header, so the card keeps its size */
      .add { position: absolute; top: 100%; left: 8px; right: 8px; z-index: 5; display: flex; flex-direction: column; gap: 10px;
        padding: 14px; background: var(--stc-surface); border: 1px solid var(--stc-divider); border-radius: 12px;
        box-shadow: 0 6px 24px rgba(0, 0, 0, 0.28); }
      input, textarea, select { font: inherit; font-size: var(--stc-fs-l); color: var(--stc-text); background: transparent;
        border: 1px solid var(--stc-divider); border-radius: var(--stc-radius-md); box-sizing: border-box; width: 100%; }
      input, select { height: 48px; padding: 0 12px; }
      /* iOS draws date fields with its own minimum width and centred text */
      input[type="date"] { -webkit-appearance: none; appearance: none; display: block; min-width: 0; line-height: 46px; }
      input[type="date"]::-webkit-date-and-time-value { text-align: left; }
      textarea { padding: 12px; line-height: 1.4; resize: vertical; }
      #add-input { border: 2px solid var(--stc-primary); padding: 0 11px; }
      input:focus, textarea:focus, select:focus { outline: none; border-color: var(--stc-primary); }
      .pick { display: flex; flex-wrap: wrap; gap: 8px; }
      .add-actions { display: flex; gap: 8px; }
      .outline, .filled { flex: 1; height: 40px; padding: 0 16px; border-radius: 9999px; display: flex; align-items: center;
        justify-content: center; gap: 6px; font-weight: var(--stc-fw-medium); white-space: nowrap; }
      .outline { border: 1px solid var(--stc-divider); color: var(--stc-primary); }
      .filled { background: var(--stc-primary); color: var(--text-primary-color, #fff); }
      /* "+ New" turns into this small field */
      .pick-chips { display: contents; }
      .newtag { height: 32px; width: 170px; box-sizing: border-box; display: inline-flex; align-items: center; gap: 2px;
        padding: 0 2px 0 10px; border: 2px solid var(--stc-primary); border-radius: var(--stc-radius-md); }
      .newtag input { flex: 1; min-width: 0; height: 28px; padding: 0; border: none; border-radius: 0; }
      .newtag-ok { flex: none; width: 28px; height: 28px; display: flex; align-items: center; justify-content: center;
        border-radius: 6px; color: var(--stc-primary); }

      /* Chips (HA shape: 8 px corners) */
      .chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 8px 16px 4px; }
      .chip { height: 32px; padding: 0 12px; border-radius: var(--stc-radius-md); border: 1px solid var(--stc-divider);
        display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
      .chip.on { background: var(--stc-tint); color: var(--stc-primary); border-color: transparent; padding-left: 8px; }
      .chips .chip.on { padding-left: 12px; }
      .chip.new { border-style: dashed; color: var(--stc-text2); padding-left: 8px; }
      /* Label colours: HA's named colours, a dot on chips and a tinted pill on rows */
      .chip.dotted { padding-left: 10px; gap: 6px; }
      .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--c); }
      .tag { height: 20px; box-sizing: border-box; padding: 0 7px; border-radius: 6px; display: inline-flex; align-items: center;
        white-space: nowrap; color: var(--stc-text); background: color-mix(in srgb, var(--c) 22%, transparent); }

      /* Rows */
      .error { color: var(--error-color, #db4437); padding: 0 16px 8px; }
      .list { list-style: none; margin: 0; padding: 0; }
      .row { display: flex; align-items: flex-start; gap: 8px; min-height: 40px; padding: 2px 20px 2px 10px;
        background: var(--stc-surface); transition: transform 0.15s ease; }
      .check { flex: none; width: 40px; height: 40px; display: flex; align-items: center; justify-content: center; }
      .check::before { content: ""; width: 18px; height: 18px; box-sizing: border-box; border: 2px solid var(--stc-text2); border-radius: 2px; }
      .is-done .check::before { display: none; }
      .is-done .check svg { width: 18px; height: 18px; border-radius: 2px; background: var(--stc-primary); color: var(--text-primary-color, #fff); }
      .body { flex: 1; min-width: 0; display: flex; flex-direction: column; padding: 10px 0 8px; text-align: left; }
      .summary { line-height: 20px; overflow-wrap: anywhere; }
      .is-done .summary { text-decoration: line-through; color: var(--stc-text2); }
      .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; margin-top: 4px;
        font-size: var(--stc-fs-s); line-height: 16px; color: var(--stc-text2); }
      .due { display: inline-flex; align-items: center; gap: 3px; }
      .due.overdue { color: var(--warning-color, #ffa600); }
      .notes { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
      .empty { padding: 12px 20px; color: var(--stc-text2); }
      .reorder .row { align-items: center; padding: 0 4px 0 20px; border-top: 1px solid var(--stc-divider); }
      .reorder .body { padding: 10px 0; }
      .handle { touch-action: none; cursor: grab; }
      .row.dragging { position: relative; z-index: 2; transition: none; border-radius: var(--stc-radius-md);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28); }
      .row.dragging .handle { color: var(--stc-primary); cursor: grabbing; }

      /* Completed */
      .done-wrap { margin-top: 8px; border-top: 1px solid var(--stc-divider); }
      .done-head { position: relative; display: flex; align-items: center; padding: 0 4px 0 16px; }
      .done-toggle { flex: 1; height: 48px; display: flex; align-items: center; gap: 6px; font-weight: var(--stc-fw-medium); text-align: left; }
      .done-toggle svg { color: var(--stc-text2); }

      /* Edit dialog: HA's sizes. Full screen on phones, centred otherwise. */
      dialog { border: none; padding: 0; color: var(--stc-text); background: var(--ha-dialog-surface-background, var(--card-background-color, #fff));
        border-radius: var(--ha-border-radius-3xl, 24px); width: min(580px, 95vw); max-width: 95vw; max-height: calc(100dvh - 80px);
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.3); font-size: var(--stc-fs-m); }
      dialog::backdrop { background: rgba(0, 0, 0, 0.32); }
      @media (max-width: 450px), (max-height: 500px) {
        /* Keep clear of the notch, status bar and home indicator, as HA's dialogs do */
        dialog { width: 100vw; max-width: 100vw; height: 100dvh; max-height: 100dvh; margin: 0; border-radius: 0; box-sizing: border-box;
          padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px); }
      }
      .dlg { display: flex; flex-direction: column; height: 100%; max-height: inherit; }
      /* The dialog focuses the form itself on open (no keyboard, no focus ring) */
      .dlg:focus { outline: none; }
      .dlg-head { display: flex; align-items: center; gap: 4px; padding: 12px 16px 8px 4px; }
      .dlg-head .icon { color: var(--stc-text); }
      .dlg-head h2 { margin: 0; font-size: var(--ha-font-size-2xl, 24px); font-weight: var(--ha-font-weight-normal, 400); line-height: 1.2; }
      .dlg-body { flex: 1; overflow: auto; display: flex; flex-direction: column; gap: 18px; padding: 8px 24px 24px; }
      .field { display: flex; flex-direction: column; gap: 6px; }
      .label { font-size: var(--stc-fs-s); font-weight: var(--stc-fw-medium); color: var(--stc-text2); }
      .hint { font-weight: var(--ha-font-weight-normal, 400); }
      .dlg-foot { display: flex; align-items: center; gap: 8px; padding: 12px 16px 16px; border-top: 1px solid var(--stc-divider); }
      .dlg-foot .filled { flex: none; padding: 0 20px; }
      .text { height: 40px; padding: 0 12px; color: var(--stc-primary); font-weight: var(--stc-fw-medium); }
      .text.danger { color: var(--error-color, #db4437); }
      .spacer { flex: 1; }
    `;
  }
}

customElements.define("shared-todo-card", SharedTodoCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: "shared-todo-card",
  name: "Shared To-do Card",
  description: "To-do list with add-to-top, coloured labels, drag-to-reorder behind a menu, and folding.",
  preview: false,
});
console.info(`%c SHARED-TODO-CARD %c v${CARD_VERSION} `, "background:#03a9f4;color:#fff", "");
