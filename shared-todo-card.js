/*
 * Shared To-do Card for Home Assistant
 * v0.3.1 - built on the native Local To-do integration (todo.* entities).
 *
 * Layout follows design "Option D", with adding as "Option E1":
 *  - Header: title, + (add) and ⋮ (Reorder items). The add panel only opens on +.
 *  - Optional folding (collapsible: true): tapping the title folds the card to one row
 *    with the number of items to do; start_collapsed: true starts it folded.
 *  - Add panel: floats over the list (the card keeps its size). Text field, existing
 *    labels as toggle chips, "#" suggestions, Add to top / Add to bottom. Closes once
 *    the item is added; ✕, Escape or a tap outside also close it.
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

const CARD_VERSION = "0.3.1";
const FEATURE_MOVE = 8; // TodoListEntityFeature.MOVE_TODO_ITEM
const TAG_RE = /(^|\s)#([\p{L}\p{N}_-]+)/gu;
const TAG_AT_CARET_RE = /(^|\s)#([\p{L}\p{N}_-]*)$/u;

// ---------- Pure helpers ----------
const parseTags = (text) => {
  const tags = [];
  for (const m of (text || "").matchAll(TAG_RE)) tags.push(m[2].toLowerCase());
  return [...new Set(tags)];
};
const stripTags = (text) =>
  (text || "").replace(TAG_RE, "$1").replace(/[ \t]{2,}/g, " ").trim();
const buildDescription = (tags, notes) => {
  const tagLine = tags.map((t) => "#" + t).join(" ");
  const out = [tagLine, (notes || "").trim()].filter(Boolean).join("\n");
  return out || null;
};
const normTag = (t) => String(t || "").trim().replace(/^#+/, "").toLowerCase();
const validTag = (t) => /^[\p{L}\p{N}_-]+$/u.test(t);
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
    const input = this._built ? this.$("add-input") : null;
    if (!vv || !input || this.shadowRoot.activeElement !== input) {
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
  // Labels used on any item, plus ones created while adding, sorted.
  _allTags() {
    const set = new Set(this._items.flatMap((i) => parseTags(i.description)));
    for (const t of this._extraTags) set.add(t);
    return [...set].sort();
  }
  _tagCount(tag) {
    return this._items.filter((i) => parseTags(i.description).includes(tag)).length;
  }
  // Reorder and add-to-top need todo/item/move, which only entities with MOVE_TODO_ITEM support.
  _canMove() {
    const features = this._hass?.states[this._config?.entity]?.attributes?.supported_features || 0;
    return (features & FEATURE_MOVE) !== 0;
  }
  _matchesFilter(item) {
    return !this._filter || parseTags(item.description).includes(this._filter);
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
          </div>
          <form class="add" id="add" hidden autocomplete="off" aria-label="Add item">
          <div class="field-wrap">
            <input id="add-input" type="text" enterkeyhint="done" aria-label="New item" placeholder="Item, e.g. milk" />
            <div class="suggest" id="suggest" role="listbox" hidden></div>
          </div>
          <div class="pick" id="pick"></div>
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
      if (!$("suggest").hidden) {
        const first = $("suggest").querySelector("[data-sugg]");
        if (first) return this._applySuggestion(first.dataset.sugg, first.dataset.new === "1");
      }
      this._submitAdd("bottom");
    });
    $("add-top").addEventListener("click", () => this._submitAdd("top"));
    input.addEventListener("input", () => this._renderSuggest());
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        if (!$("suggest").hidden) $("suggest").hidden = true;
        else this._closeAdd();
      }
    });
    input.addEventListener("blur", () => setTimeout(() => ($("suggest").hidden = true), 150));
    // Height before the keyboard opens; the resize that opens it then lowers _vvMin.
    input.addEventListener("focus", () => (this._vvMin = window.visualViewport?.height ?? null));
    // Tapping chips, suggestions and the add buttons must not take focus from the
    // field, or the phone keyboard closes and reopens while typing.
    for (const id of ["pick", "suggest", "add-top", "add-bottom"]) {
      for (const type of ["pointerdown", "mousedown"]) {
        $(id).addEventListener(type, (ev) => {
          if (ev.target.closest("button")) ev.preventDefault();
        });
      }
    }
    $("pick").addEventListener("click", (ev) => {
      const btn = ev.target.closest("button");
      if (!btn) return;
      if (btn.dataset.pickNew !== undefined) {
        const v = input.value;
        input.value = v + (v && !/\s$/.test(v) ? " #" : "#");
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        this._renderSuggest();
        return;
      }
      const tag = btn.dataset.pick;
      if (this._addTags.has(tag)) this._addTags.delete(tag);
      else this._addTags.add(tag);
      this._renderPick();
    });
    $("suggest").addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-sugg]");
      if (btn) this._applySuggestion(btn.dataset.sugg, btn.dataset.new === "1");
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
    if (!this._built) return;
    const $ = (id) => this.$(id);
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
    const input = this.$("add-input");
    if (input) {
      input.value = "";
      input.blur();
    }
    if (render) this._renderAll();
  }

  _submitAdd(position) {
    const input = this.$("add-input");
    const text = input.value;
    const summary = stripTags(text);
    if (!summary) {
      input.focus();
      return;
    }
    const tags = [...new Set([...this._addTags, ...parseTags(text)])];
    input.value = "";
    this.$("suggest").hidden = true;
    this._addItem(summary, tags, position);
    // One item per opening: close the panel (and the keyboard) once it is added.
    this._closeAdd();
  }

  // The "#word" being typed at the caret, if any.
  _tagQuery() {
    const input = this.$("add-input");
    const before = input.value.slice(0, input.selectionStart ?? input.value.length);
    const m = before.match(TAG_AT_CARET_RE);
    return m ? m[2].toLowerCase() : null;
  }

  _renderSuggest() {
    const box = this.$("suggest");
    const q = this._tagQuery();
    if (q === null) {
      box.hidden = true;
      return;
    }
    const tags = this._allTags();
    const matches = tags.filter((t) => t.startsWith(q) && !this._addTags.has(t)).slice(0, 5);
    const canCreate = q && validTag(q) && !tags.includes(q);
    if (!matches.length && !canCreate) {
      box.hidden = true;
      return;
    }
    box.innerHTML =
      `<div class="suggest-head">Labels</div>` +
      matches
        .map((t) => {
          const n = this._tagCount(t);
          return `<button type="button" role="option" data-sugg="${esc(t)}">${icon("tag")}<span class="grow"><b>#${esc(t.slice(0, q.length))}</b>${esc(t.slice(q.length))}</span><span class="count">${n} ${n === 1 ? "item" : "items"}</span></button>`;
        })
        .join("") +
      (canCreate
        ? `<button type="button" role="option" class="create" data-sugg="${esc(q)}" data-new="1">${icon("plus")}<span class="grow">Create label #${esc(q)}</span></button>`
        : "");
    box.hidden = false;
  }

  // Removes the "#word" at the caret from the field and picks the label as a chip.
  _applySuggestion(tag, isNew) {
    const input = this.$("add-input");
    const caret = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, caret).replace(TAG_AT_CARET_RE, "$1");
    const after = input.value.slice(caret);
    input.value = before + after;
    input.setSelectionRange(before.length, before.length);
    if (isNew) this._extraTags.add(tag);
    this._addTags.add(tag);
    this.$("suggest").hidden = true;
    this._renderPick();
    input.focus();
  }

  _renderPick() {
    if (!this._built || !this._adding) return;
    const tags = this._allTags();
    this.$("pick").innerHTML =
      tags
        .map((t) => {
          const on = this._addTags.has(t);
          return `<button type="button" class="chip ${on ? "on" : ""}" data-pick="${esc(t)}" aria-pressed="${on}">${on ? icon("check", 18) : ""}#${esc(t)}</button>`;
        })
        .join("") + `<button type="button" class="chip new" data-pick-new>${icon("plus", 18)}New</button>`;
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
    $("menu-btn").hidden = this._reorder || !canMove || folded;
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

    $("error").hidden = !this._error;
    $("error").textContent = this._error ? `Could not load ${this._config.entity}: ${this._error}` : "";

    // Filter chips
    const allTags = [...new Set(this._items.flatMap((i) => parseTags(i.description)))].sort();
    if (this._filter && !allTags.includes(this._filter)) this._filter = null;
    $("chips").hidden = allTags.length === 0;
    $("chips").innerHTML = allTags.length
      ? `<button class="chip ${this._filter ? "" : "on"}" data-tag="" aria-pressed="${!this._filter}">All</button>` +
        allTags
          .map((t) => `<button class="chip ${this._filter === t ? "on" : ""}" data-tag="${esc(t)}" aria-pressed="${this._filter === t}">#${esc(t)}</button>`)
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
    const tags = parseTags(item.description);
    const notes = stripTags(item.description).split("\n")[0];
    const due = dueDate(item.due);
    const overdue = due && !done && due < localToday();
    const reorder = this._reorder && !done;
    const meta =
      tags.length || due || notes
        ? `<span class="meta">
            ${tags.length ? `<span class="tags">${tags.map((t) => "#" + esc(t)).join(" ")}</span>` : ""}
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
    this._edTags = new Set(parseTags(item.description));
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
            <div class="pick" id="ed-tags" role="group" aria-labelledby="ed-tags-label"></div>
            <input id="ed-newtag" type="text" placeholder="New label, then Enter" hidden enterkeyhint="done" aria-label="New label" />
          </div>
          <label class="field"><span class="label">Due date${timeNote}</span><input id="ed-due" type="date" value="${esc(dueDate(item.due))}" /></label>
          <label class="field"><span class="label">Notes</span><textarea id="ed-notes" rows="4">${esc(stripTags(item.description))}</textarea></label>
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
    q("#ed-tags").addEventListener("click", (ev) => {
      const btn = ev.target.closest("button");
      if (!btn) return;
      if (btn.dataset.pickNew !== undefined) {
        q("#ed-newtag").hidden = false;
        q("#ed-newtag").focus();
        return;
      }
      const t = btn.dataset.pick;
      if (this._edTags.has(t)) this._edTags.delete(t);
      else this._edTags.add(t);
      this._renderEdTags();
    });
    q("#ed-newtag").addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter") return;
      ev.preventDefault();
      const t = normTag(ev.target.value);
      if (t && validTag(t)) {
        this._edTags.add(t);
        ev.target.value = "";
        ev.target.hidden = true;
        this._renderEdTags();
      } else if (t) {
        this._toast("Labels can only use letters, numbers, - and _");
      }
    });
    ed.showModal();
  }

  _listName(entity) {
    return this._hass?.states[entity]?.attributes.friendly_name || entity;
  }

  _renderEdTags() {
    const box = this.$("editor").querySelector("#ed-tags");
    if (!box) return;
    const tags = [...new Set([...this._allTags(), ...this._edTags])].sort();
    box.innerHTML =
      tags
        .map((t) => {
          const on = this._edTags.has(t);
          return `<button type="button" class="chip ${on ? "on" : ""}" data-pick="${esc(t)}" aria-pressed="${on}">${on ? icon("check", 18) : ""}#${esc(t)}</button>`;
        })
        .join("") + `<button type="button" class="chip new" data-pick-new>${icon("plus", 18)}New</button>`;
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
    if (pendingTag && validTag(pendingTag)) this._edTags.add(pendingTag);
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
      .field-wrap { position: relative; }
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
      .suggest { position: absolute; top: calc(100% + 6px); left: 0; right: 0; z-index: 6; padding: 6px 0;
        background: var(--stc-surface); border: 1px solid var(--stc-divider); border-radius: 12px;
        box-shadow: 0 4px 16px rgba(0, 0, 0, 0.24); }
      .suggest-head { padding: 6px 16px 4px; font-size: var(--stc-fs-s); font-weight: var(--stc-fw-medium); color: var(--stc-text2); }
      .suggest button { width: 100%; min-height: 48px; display: flex; align-items: center; gap: 12px; padding: 0 16px; text-align: left; }
      .suggest button svg { color: var(--stc-text2); }
      .suggest button:hover { background: var(--stc-hover); }
      .suggest .create, .suggest .create svg { color: var(--stc-primary); }
      .grow { flex: 1; min-width: 0; }
      .count { font-size: var(--stc-fs-s); color: var(--stc-text2); }

      /* Chips (HA shape: 8 px corners) */
      .chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 8px 16px 4px; }
      .chip { height: 32px; padding: 0 12px; border-radius: var(--stc-radius-md); border: 1px solid var(--stc-divider);
        display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
      .chip.on { background: var(--stc-tint); color: var(--stc-primary); border-color: transparent; padding-left: 8px; }
      .chips .chip.on { padding-left: 12px; }
      .chip.new { border-style: dashed; color: var(--stc-text2); padding-left: 8px; }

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
      .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin-top: 2px;
        font-size: var(--stc-fs-s); line-height: 16px; color: var(--stc-text2); }
      .tags { color: var(--stc-primary); }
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
  description: "To-do list with add-to-top, label picker, drag-to-reorder behind a menu, and #tag labels.",
  preview: false,
});
console.info(`%c SHARED-TODO-CARD %c v${CARD_VERSION} `, "background:#03a9f4;color:#fff", "");
