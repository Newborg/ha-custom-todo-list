# Shared To-do Card – handover

A Home Assistant dashboard card for shared family to-do lists. It sits on top of the native **Local To-do** integration (`todo.*` entities), so the data stays in HA. Sharing works through HA users and the Companion app.

Status: **draft v0.1.1**. It has only been smoke-tested with jsdom and a mocked `hass`, never against a real HA instance.

## Requirements

Must-have
- Add item to top
- Add item to bottom
- Reorder locked behind a menu
- Shared with other HA users

Nice-to-have
- Labels (decided: stored as `#tags` in the item description)
- Target date
- Move item to another list

Also: the phone keyboard should only open when the user asks to add or edit something.

## Files

- `shared-todo-card.js` – the whole card. Vanilla JS custom element with no build step and no dependencies.

## Install (manual)

1. Copy `shared-todo-card.js` to `<config>/www/` (restart HA if `www` is new).
2. Settings > Dashboards > ⋮ > Resources: add `/local/shared-todo-card.js`, type **module**.
3. Add a card:

```yaml
type: custom:shared-todo-card
entity: todo.PLACEHOLDER_shared        # required, a Local To-do entity
title: Shared list                     # optional, defaults to friendly name
show_completed: true                   # optional
lists:                                 # optional, enables "Move to list"
  - todo.PLACEHOLDER_shared
  - todo.PLACEHOLDER_other
```

## HA APIs used (checked against home-assistant/core `dev`, 2026-12-04)

| Need | API | Note |
|---|---|---|
| Live items | WS `todo/item/subscribe {entity_id}` | Pushes `{items:[{uid, summary, status, due, description}]}` |
| Reorder / add-to-top | WS `todo/item/move {entity_id, uid, previous_uid?}` | No `previous_uid` = first position (`local_todo`). Needs feature flag MOVE_TODO_ITEM (8). Not in the user docs. |
| Add | `todo.add_item` `{item, description?, due_date?}` | Local To-do appends to the end. Add-to-top = add, wait for the new uid in the subscription, then move. |
| Edit | `todo.update_item` `{item: uid, rename?, status?, due_date?, description?}` | `due_date: null` / `description: null` clear the field |
| Delete | `todo.remove_item`, `todo.remove_completed_items` | |
| Move to list | `add_item` on target + `remove_item` on source | There is no native cross-list move |

## Design decisions

- **Labels:** stored as `#tag` tokens on the first line of the description, with notes after them. Tags are lowercased and may use Danish letters. Outside this card (the native card, Companion widget, voice) they show as plain text.
- **Quick add:** `milk #groceries` becomes summary `milk` and description `#groceries`.
- **Reorder:** ▲/▼ buttons that only appear in reorder mode (⋮ > Reorder items). No drag-and-drop, so nothing can be moved by accident.
- **Keyboard:** the textbox is hidden until "+ Add to top" or "+ Add to bottom" is tapped, then stays open for adding several items. Tapping an item opens the editor; tapping the checkbox toggles it.
- **Filter:** label chips above the list. "All" clears the filter. Moving up or down works within the filtered view.
- **Due times:** the editor only has a date field. Saving sends the due field only when the date changed, and a due time set elsewhere (native card, automation) is kept.
- **Clear completed:** needs two taps ("Tap again to delete N completed"), because the list is shared and the deletion cannot be undone.
- **Feature check:** reorder and add-to-top are hidden when the entity lacks MOVE_TODO_ITEM (8); the add button then reads "+ Add item".
- **Overdue:** compared against the local date of the device, not UTC.

## Known limitations / open items

1. Add-to-top matches the new item by summary and a uid it hasn't seen before, with a 5 s timeout. If two people add the same text at the same moment, the wrong one may move.
2. Items added outside the card (widget, voice, automations) land at the bottom.
3. "Move to list" copies summary, description and due date only. The item gets a new uid in the target list.
4. The editor overlay is a simple absolute panel inside the card. Check it on a small phone in a Sections view.
5. Before relying on the APIs, re-check them against the HA version actually installed (HA is updated monthly).
6. No visual config editor (`getConfigForm`) yet. Configure the card in YAML.
7. Optional: a repo layout that the HA Marketplace (formerly HACS, built in since 2026.11) can install from. Check the current Marketplace docs before adding `hacs.json` or similar.

## Changelog

- 0.1.1: keep due time on edit and move-to-list; two-tap Clear completed; hide reorder/add-to-top without MOVE support; overdue uses local date.
- 0.1.0: first draft.

## Test checklist (real HA, phone + desktop)

- [ ] Add to top and add to bottom, both with and without `#tags`
- [ ] A second HA user sees changes live
- [ ] Reorder mode on and off; ▲/▼ at the list edges, and while filtered
- [ ] Edit: rename, labels, due date set and cleared, notes, delete
- [ ] Edit an item whose due has a time (set in the native card): time survives a save, and survives a date change
- [ ] Clear completed asks for a second tap
- [ ] Move to another list
- [ ] Completed section, and Clear completed
- [ ] Dark and light theme, Companion app on Android and iOS
