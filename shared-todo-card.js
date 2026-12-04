/*
 * Shared To-do Card for Home Assistant
 * Draft v0.1.0 - built on the native Local To-do integration (todo.* entities).
 *
 * Features:
 *  - Add item to top or bottom (keyboard only opens when you tap an add button)
 *  - Reorder locked behind the menu (up/down buttons only in reorder mode)
 *  - Labels stored as #tags in the item description, shown as chips, filterable
 *  - Due date, notes, rename, delete in an edit panel
 *  - Optional: move item to another to-do list
 *
 * HA APIs used (checked against home-assistant/core dev branch, 2026-12-04):
 *  - websocket todo/item/subscribe {entity_id}         -> live item list
 *  - websocket todo/item/move {entity_id, uid, previous_uid?}
 *      previous_uid omitted = move to first position (local_todo)
 *  - services todo.add_item / update_item / remove_item / remove_completed_items
 *      update_item accepts due_date: null and description: null to clear them
 */

const CARD_VERSION = "0.1.1";
const FEATURE_MOVE = 8; // TodoListEntityFeature.MOVE_TODO_ITEM
const TAG_RE = /(^|\s)#([\p{L}\p{N}_-]+)/gu;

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

class SharedTodoCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._items = [];
    this._reorder = false;
    this._menuOpen = false;
    this._confirmClear = false;
    this._lastCanMove = null;
    this._filter = null;
    this._showCompleted = false;
    this._addPos = null; // "top" | "bottom" | null
    this._editingUid = null;
    this._pending = [];
    this._unsub = null;
    this._subscribing = false;
    this._built = false;
    this._error = null;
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
    this._config = { title: null, show_completed: true, lists: [], ...config };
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
    if (this._hass && !this._unsub) this._subscribe();
  }

  disconnectedCallback() {
    this._unsubscribe();
  }

  getCardSize() {
    return 3 + Math.min(this._activeItems().length, 10);
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6, min_rows: 3 };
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
    this._renderList();
  }

  // ---------- Helpers ----------
  _activeItems() {
    return this._items.filter((i) => i.status !== "completed");
  }
  _completedItems() {
    return this._items.filter((i) => i.status === "completed");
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

  // ---------- Actions ----------
  async _addItem(text, position) {
    const tags = parseTags(text);
    const summary = stripTags(text);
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

  // Moves within the visible active list; positions are resolved against the full list.
  _moveStep(uid, dir) {
    if (!this._canMove()) return;
    const visible = this._activeItems().filter((i) => this._matchesFilter(i));
    const idx = visible.findIndex((i) => i.uid === uid);
    if (idx < 0) return;
    if (dir < 0 && idx > 0) {
      const target = visible[idx - 1];
      const fullIdx = this._items.findIndex((i) => i.uid === target.uid);
      const prev = fullIdx > 0 ? this._items[fullIdx - 1].uid : undefined;
      this._move(uid, prev === uid ? undefined : prev);
    } else if (dir > 0 && idx < visible.length - 1) {
      this._move(uid, visible[idx + 1].uid);
    }
  }

  _toggle(uid) {
    const item = this._items.find((i) => i.uid === uid);
    if (!item) return;
    this._call("update_item", {
      item: uid,
      status: item.status === "completed" ? "needs_action" : "completed",
    });
  }

  async _saveEdit() {
    const item = this._items.find((i) => i.uid === this._editingUid);
    if (!item) return this._closeEditor();
    const root = this.shadowRoot;
    const summary = root.querySelector("#ed-summary").value.trim();
    const tags = parseTags(
      root.querySelector("#ed-tags").value.split(/[\s,]+/).filter(Boolean).map((t) => (t.startsWith("#") ? t : "#" + t)).join(" ")
    );
    const notes = root.querySelector("#ed-notes").value;
    const due = root.querySelector("#ed-due").value;
    if (!summary) return this._toast("The item needs a name");
    const data = { item: item.uid, description: buildDescription(tags, notes) };
    if (summary !== item.summary) data.rename = summary;
    // Only touch the due field when the date changed, so a due time set elsewhere survives a save.
    if (due !== dueDate(item.due)) Object.assign(data, dueField(item.due, due));
    await this._call("update_item", data);
    this._closeEditor();
  }

  async _deleteEditing() {
    const uid = this._editingUid;
    this._closeEditor();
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
      this._closeEditor();
    } catch (e) {
      this._toast(e?.message || String(e));
    }
  }

  // ---------- Rendering ----------
  _build() {
    this._built = true;
    this.shadowRoot.innerHTML = `
      <style>${SharedTodoCard.styles}</style>
      <ha-card>
        <div class="header">
          <div class="title"></div>
          <button class="icon" id="menu-btn" aria-label="Menu">⋮</button>
        </div>
        <div class="menu" id="menu" hidden>
          <button id="m-reorder"></button>
          <button id="m-clear">Clear completed</button>
        </div>
        <div class="reorder-banner" id="reorder-banner" hidden>
          Reorder mode <button id="reorder-done">Done</button>
        </div>
        <div class="add-bar" id="add-bar">
          <button id="add-top">+ Add to top</button>
          <button id="add-bottom">+ Add to bottom</button>
        </div>
        <form class="add-form" id="add-form" hidden>
          <input id="add-input" type="text" autocomplete="off" enterkeyhint="done" placeholder="Item, e.g. milk #groceries" />
          <button type="submit" class="primary" id="add-submit">Add</button>
          <button type="button" id="add-cancel">Cancel</button>
        </form>
        <div class="chips" id="chips"></div>
        <div class="error" id="error" hidden></div>
        <ul class="list" id="active"></ul>
        <div class="completed-wrap" id="completed-wrap">
          <button class="completed-toggle" id="completed-toggle"></button>
          <ul class="list done" id="completed" hidden></ul>
        </div>
        <div class="editor" id="editor" hidden></div>
      </ha-card>`;

    const $ = (id) => this.shadowRoot.getElementById(id);
    $("menu-btn").addEventListener("click", () => {
      this._menuOpen = !this._menuOpen;
      this._confirmClear = false;
      this._renderAll();
    });
    $("m-reorder").addEventListener("click", () => {
      this._reorder = !this._reorder;
      this._menuOpen = false;
      this._renderAll();
    });
    $("reorder-done").addEventListener("click", () => {
      this._reorder = false;
      this._renderAll();
    });
    // Two taps: the list is shared and the deletion cannot be undone.
    $("m-clear").addEventListener("click", () => {
      if (!this._completedItems().length) {
        this._menuOpen = false;
        this._renderAll();
        return;
      }
      if (!this._confirmClear) {
        this._confirmClear = true;
        this._renderAll();
        return;
      }
      this._confirmClear = false;
      this._menuOpen = false;
      this._renderAll();
      this._call("remove_completed_items", {});
    });
    $("add-top").addEventListener("click", () => this._openAdd("top"));
    $("add-bottom").addEventListener("click", () => this._openAdd("bottom"));
    $("add-cancel").addEventListener("click", () => this._closeAdd());
    $("add-form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      const input = $("add-input");
      const text = input.value;
      input.value = "";
      if (text.trim()) this._addItem(text, this._addPos);
      // Keep the form open for the next item; input keeps focus.
      input.focus();
    });
    $("completed-toggle").addEventListener("click", () => {
      this._showCompleted = !this._showCompleted;
      this._renderList();
    });
    $("chips").addEventListener("click", (ev) => {
      const tag = ev.target.closest("[data-tag]")?.dataset.tag;
      if (tag === undefined) return;
      this._filter = this._filter === tag || tag === "" ? null : tag;
      this._renderList();
    });
    for (const id of ["active", "completed"]) {
      $(id).addEventListener("click", (ev) => {
        const row = ev.target.closest("[data-uid]");
        if (!row) return;
        const uid = row.dataset.uid;
        const action = ev.target.closest("[data-action]")?.dataset.action;
        if (action === "toggle") this._toggle(uid);
        else if (action === "up") this._moveStep(uid, -1);
        else if (action === "down") this._moveStep(uid, 1);
        else if (action === "edit" && !this._reorder) this._openEditor(uid);
      });
    }
    this._renderAll();
  }

  _openAdd(pos) {
    this._addPos = pos;
    this._renderAll();
    this.shadowRoot.getElementById("add-input").focus();
  }

  _closeAdd() {
    this._addPos = null;
    this.shadowRoot.getElementById("add-input").value = "";
    this._renderAll();
  }

  _renderAll() {
    if (!this._built || !this._config) return;
    const $ = (id) => this.shadowRoot.getElementById(id);
    const title = this._config.title ?? this._hass?.states[this._config.entity]?.attributes.friendly_name ?? this._config.entity;
    this.shadowRoot.querySelector(".title").textContent = title;
    const canMove = this._canMove();
    if (!canMove) this._reorder = false;
    $("menu").hidden = !this._menuOpen;
    $("m-reorder").hidden = !canMove;
    $("m-reorder").textContent = this._reorder ? "Stop reordering" : "Reorder items";
    const nDone = this._completedItems().length;
    $("m-clear").textContent = this._confirmClear
      ? `Tap again to delete ${nDone} completed`
      : "Clear completed";
    $("m-clear").classList.toggle("danger", this._confirmClear);
    $("reorder-banner").hidden = !this._reorder;
    $("add-bar").hidden = !!this._addPos || this._reorder;
    $("add-top").hidden = !canMove;
    $("add-bottom").textContent = canMove ? "+ Add to bottom" : "+ Add item";
    $("add-form").hidden = !this._addPos;
    $("add-submit").textContent = !canMove ? "Add" : this._addPos === "top" ? "Add to top" : "Add to bottom";
    this._renderList();
  }

  _renderList() {
    if (!this._built || !this._config) return;
    const $ = (id) => this.shadowRoot.getElementById(id);

    $("error").hidden = !this._error;
    $("error").textContent = this._error ? `Could not load ${this._config.entity}: ${this._error}` : "";

    // Label chips
    const allTags = [...new Set(this._items.flatMap((i) => parseTags(i.description)))].sort();
    if (this._filter && !allTags.includes(this._filter)) this._filter = null;
    $("chips").hidden = allTags.length === 0;
    $("chips").innerHTML = allTags.length
      ? `<button class="chip ${this._filter ? "" : "on"}" data-tag="">All</button>` +
        allTags.map((t) => `<button class="chip ${this._filter === t ? "on" : ""}" data-tag="${esc(t)}">#${esc(t)}</button>`).join("")
      : "";

    const active = this._activeItems().filter((i) => this._matchesFilter(i));
    $("active").innerHTML = active.length
      ? active.map((i, idx) => this._rowHtml(i, idx, active.length)).join("")
      : `<li class="empty">${this._filter ? "No items with this label" : "Nothing to do"}</li>`;

    const completed = this._completedItems().filter((i) => this._matchesFilter(i));
    $("completed-wrap").hidden = !this._config.show_completed || completed.length === 0;
    $("completed-toggle").textContent = `${this._showCompleted ? "▾" : "▸"} Completed (${completed.length})`;
    $("completed").hidden = !this._showCompleted;
    $("completed").innerHTML = this._showCompleted ? completed.map((i) => this._rowHtml(i, 0, 0, true)).join("") : "";

    if (this._editingUid && !this._items.some((i) => i.uid === this._editingUid)) this._closeEditor();
  }

  _rowHtml(item, idx, count, done = false) {
    const tags = parseTags(item.description);
    const notes = stripTags(item.description);
    const due = dueDate(item.due);
    const overdue = due && !done && due < localToday();
    const reorder = this._reorder && this._canMove() && !done;
    return `
      <li class="row ${done ? "is-done" : ""}" data-uid="${esc(item.uid)}">
        <button class="check" data-action="toggle" aria-label="${done ? "Mark as not done" : "Mark as done"}">${done ? "✓" : ""}</button>
        <div class="body" data-action="edit">
          <div class="summary">${esc(item.summary)}</div>
          ${tags.length || due || notes ? `<div class="meta">
            ${tags.map((t) => `<span class="tag">#${esc(t)}</span>`).join("")}
            ${due ? `<span class="due ${overdue ? "overdue" : ""}">${esc(due)}</span>` : ""}
            ${notes ? `<span class="notes">${esc(notes)}</span>` : ""}
          </div>` : ""}
        </div>
        ${reorder ? `
          <button class="icon" data-action="up" ${idx === 0 ? "disabled" : ""} aria-label="Move up">▲</button>
          <button class="icon" data-action="down" ${idx === count - 1 ? "disabled" : ""} aria-label="Move down">▼</button>` : ""}
      </li>`;
  }

  _openEditor(uid) {
    const item = this._items.find((i) => i.uid === uid);
    if (!item) return;
    this._editingUid = uid;
    const lists = (this._config.lists || []).filter((e) => e !== this._config.entity);
    const ed = this.shadowRoot.getElementById("editor");
    ed.innerHTML = `
      <div class="panel">
        <label>Name<input id="ed-summary" type="text" value="${esc(item.summary)}" /></label>
        <label>Labels<input id="ed-tags" type="text" value="${esc(parseTags(item.description).join(" "))}" placeholder="groceries urgent" /></label>
        <label>Due date${dueHasTime(item.due) ? ` (time ${esc(String(item.due).slice(11, 16))} is kept)` : ""}<input id="ed-due" type="date" value="${esc(dueDate(item.due))}" /></label>
        <label>Notes<textarea id="ed-notes" rows="2">${esc(stripTags(item.description))}</textarea></label>
        ${lists.length ? `<label>Move to list<select id="ed-move"><option value="">—</option>${lists
          .map((e) => `<option value="${esc(e)}">${esc(this._hass.states[e]?.attributes.friendly_name || e)}</option>`)
          .join("")}</select></label>` : ""}
        <div class="actions">
          <button id="ed-delete" class="danger">Delete</button>
          <span class="spacer"></span>
          <button id="ed-cancel">Cancel</button>
          <button id="ed-save" class="primary">Save</button>
        </div>
      </div>`;
    ed.hidden = false;
    this.shadowRoot.querySelector("ha-card").classList.add("editing");
    ed.querySelector("#ed-save").addEventListener("click", () => this._saveEdit());
    ed.querySelector("#ed-cancel").addEventListener("click", () => this._closeEditor());
    ed.querySelector("#ed-delete").addEventListener("click", () => this._deleteEditing());
    ed.querySelector("#ed-move")?.addEventListener("change", (ev) => this._moveToList(ev.target.value));
  }

  _closeEditor() {
    this._editingUid = null;
    const ed = this.shadowRoot.getElementById("editor");
    ed.hidden = true;
    ed.innerHTML = "";
    this.shadowRoot.querySelector("ha-card")?.classList.remove("editing");
  }

  static get styles() {
    return `
      :host { display: block; }
      ha-card { padding: 8px 0; overflow: hidden; position: relative; }
      ha-card.editing { min-height: 440px; }
      [hidden] { display: none !important; }
      button { font: inherit; color: inherit; background: none; border: none; cursor: pointer; }
      .header { display: flex; align-items: center; padding: 4px 8px 4px 16px; }
      .title { flex: 1; font-size: 1.25em; font-weight: 500; }
      .icon { min-width: 40px; min-height: 40px; border-radius: 50%; font-size: 1.1em; }
      .icon:disabled { opacity: .3; }
      .menu { display: flex; flex-direction: column; margin: 0 8px 8px auto; width: max-content;
        background: var(--card-background-color); border: 1px solid var(--divider-color); border-radius: 8px; }
      .menu button { padding: 12px 16px; text-align: left; }
      .reorder-banner { display: flex; align-items: center; justify-content: space-between; margin: 0 16px 8px;
        padding: 6px 12px; border-radius: 8px; background: var(--secondary-background-color); }
      .reorder-banner button { color: var(--primary-color); font-weight: 500; padding: 6px; }
      .add-bar { display: flex; gap: 8px; padding: 0 16px 8px; }
      .add-bar button { flex: 1; padding: 10px; border-radius: 8px; border: 1px dashed var(--divider-color);
        color: var(--primary-color); }
      .add-form { display: flex; gap: 8px; padding: 0 16px 8px; }
      .add-form input { flex: 1; min-width: 0; }
      input, textarea, select { font: inherit; padding: 8px 10px; border-radius: 6px; color: var(--primary-text-color);
        border: 1px solid var(--divider-color); background: var(--card-background-color); box-sizing: border-box; width: 100%; }
      .add-form button { padding: 8px 12px; border-radius: 6px; white-space: nowrap; }
      .primary { background: var(--primary-color) !important; color: var(--text-primary-color, #fff) !important; border-radius: 6px; }
      .danger { color: var(--error-color); }
      .chips { display: flex; gap: 6px; flex-wrap: wrap; padding: 0 16px 8px; }
      .chip { padding: 4px 10px; border-radius: 14px; border: 1px solid var(--divider-color); font-size: .85em; }
      .chip.on { background: var(--primary-color); color: var(--text-primary-color, #fff); border-color: transparent; }
      .error { color: var(--error-color); padding: 0 16px 8px; }
      .list { list-style: none; margin: 0; padding: 0; }
      .row { display: flex; align-items: center; gap: 4px; padding: 2px 8px 2px 12px; min-height: 44px; }
      .check { flex: 0 0 auto; width: 24px; height: 24px; margin: 8px; border-radius: 6px;
        border: 2px solid var(--secondary-text-color); font-size: .8em; line-height: 1; padding: 0; }
      .is-done .check { background: var(--primary-color); border-color: var(--primary-color); color: var(--text-primary-color, #fff); }
      .body { flex: 1; min-width: 0; padding: 6px 0; cursor: pointer; }
      .is-done .summary { text-decoration: line-through; color: var(--secondary-text-color); }
      .meta { display: flex; gap: 6px; flex-wrap: wrap; font-size: .8em; color: var(--secondary-text-color); margin-top: 2px; }
      .tag { color: var(--primary-color); }
      .due.overdue { color: var(--error-color); }
      .notes { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
      .empty { padding: 12px 16px; color: var(--secondary-text-color); }
      .completed-wrap { border-top: 1px solid var(--divider-color); margin-top: 8px; }
      .completed-toggle { padding: 12px 16px; width: 100%; text-align: left; color: var(--secondary-text-color); }
      .editor { position: absolute; inset: 0; background: rgba(0,0,0,.35); display: flex; align-items: flex-start; justify-content: center; overflow: auto; }
      .panel { background: var(--card-background-color); margin: 16px; padding: 16px; border-radius: 12px; width: 100%;
        max-width: 420px; display: flex; flex-direction: column; gap: 10px; box-shadow: 0 4px 16px rgba(0,0,0,.3); }
      .panel label { display: flex; flex-direction: column; gap: 4px; font-size: .85em; color: var(--secondary-text-color); }
      .actions { display: flex; gap: 8px; align-items: center; }
      .actions button { padding: 8px 12px; }
      .spacer { flex: 1; }
    `;
  }
}

customElements.define("shared-todo-card", SharedTodoCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: "shared-todo-card",
  name: "Shared To-do Card",
  description: "To-do list with add-to-top, locked reorder and #tag labels.",
  preview: false,
});
console.info(`%c SHARED-TODO-CARD %c v${CARD_VERSION} `, "background:#03a9f4;color:#fff", "");
