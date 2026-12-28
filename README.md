# Shared To-do Card – handover

A Home Assistant dashboard card for shared family to-do lists. It sits on top of the native **Local To-do** integration (`todo.*` entities), so the data stays in HA. Sharing works through HA users and the Companion app.

Status: **v0.4.2**. Tested in a browser against a mocked `hass` (`dev/demo.html`). v0.1.x ran on a real HA instance; v0.2.0 has (see checklist); v0.2.1 (floating add panel) and v0.2.2 have too. v0.3.0 folding and the v0.3.1 spacing have too, and the v0.2.3 edit dialog fixes have been checked on an iPhone. v0.4.x runs on a real HA (see checklist), and the v0.4.2 keyboard fix works on a phone with Companion app 2026.12.3.

Design: Option D on the design canvas ("Shared To-do Card – three design options"): option A's native look with + in the header, a label picker, and drag to reorder. Adding follows Option E1 (a floating panel), folding follows Option F1, labels follow Option G1 (coloured pills).

## Requirements

Must-have
- Add item to top
- Add item to bottom
- Reorder locked behind a menu
- Shared with other HA users

Nice-to-have
- Labels (decided: stored as `🏷️label` on the first line of the item description)
- Target date
- Move item to another list

Also: the phone keyboard should only open when the user asks to add or edit something.

## Files

- `shared-todo-card.js` – the whole card. Vanilla JS custom element with no build step and no dependencies.
- `dev/demo.html` – local demo with a mocked `hass`. Serve the repo folder with any static file server and open `/dev/demo.html` (`?dark=1`, `?mushroom=1`, `?fold=1` or `?fold=2`, `?colors=1`). Not installed in HA.
- `docs/ha-style-reference.md` – Home Assistant and Mushroom style values the card follows.

## Install (manual)

1. Copy `shared-todo-card.js` to `<config>/www/` (restart HA if `www` is new).
2. Settings > Dashboards > ⋮ > Resources: add `/local/shared-todo-card.js`, type **module**.
3. Add a card:

```yaml
type: custom:shared-todo-card
entity: todo.PLACEHOLDER_shared        # required, a Local To-do entity
title: Shared list                     # optional, defaults to friendly name
show_completed: true                   # optional
collapsible: true                      # optional, tap the title to fold the card
start_collapsed: true                  # optional, start folded (needs collapsible)
label_colors:                          # optional, otherwise picked from the label name
  groceries: green                     # an HA colour name or a hex value like "#4caf50"
  weekend jobs: light-blue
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

- **Look:** follows HA's own To-do card and uses only HA theme variables (with HA's defaults as fallbacks), so themes such as Mushroom Shadow apply. Chips use HA's 8 px corners.
- **Header:** title, + and ⋮. The add panel is hidden until + is tapped, which saves the height of an always-visible field.
- **Add panel:** floats over the list under the header, like the ⋮ menu, so the card never changes size. ✕, Escape or a tap outside closes it. A tap inside the card that closes the panel does nothing else, so it can't tick or open an item by accident.
- **Adding:** a field, the list's labels as toggle chips, and Add to top / Add to bottom. Enter adds to the bottom. One item per opening: the panel closes (and the keyboard with it) once the item is added. While typing, tapping a chip or button does not take focus from the field, so the keyboard does not flicker.
- **Hidden keyboard:** on Android, hiding the keyboard keeps the field focused, so the next tap on a chip would bring the keyboard back. The card records the visible screen height while adding. On a tap on a chip or add button it checks whether the keyboard was hidden (more than 120 px above the smallest height, and back at about full height); only then does the field let go of focus. A resize alone never takes focus: the height can jump while the keyboard opens (Companion app 2026.12.3 resizes its WebView, home-assistant/android#7917). Tapping the field or "+ New" opens the keyboard again on purpose.
- **Labels:** stored on the first line of the description, each starting with the 🏷️ emoji (`🏷️groceries 🏷️weekend jobs`), with notes on the next lines. The card never shows the emoji, and `#` is plain text everywhere (item names and notes). Reading accepts the emoji with or without its invisible variation selector, since some apps drop it. A label may contain spaces and keeps the case it was typed in; labels match regardless of case, and the first spelling seen is shown. Outside this card (the native card, Companion widget) the first line shows as `🏷️groceries`.
- **New labels:** only through "+ New" (in the add panel and the Edit dialog). It turns into a small field; Enter or ✓ adds the label, picked. Enter there never adds the item. A name typed but not confirmed still counts when the item is added or saved.
- **Label colours:** pills under items and a dot on chips, in HA's named colours (`--red-color` etc., so themes can change them). Each label gets one of 12 colours picked from its name, the same for every user; two labels can share a colour. `label_colors` in the YAML sets them by HA colour name or hex.
- **Reorder:** ⋮ › Reorder items. Rows get a drag handle; only the handle drags (`touch-action: none`), so scrolling elsewhere stays normal. Arrow keys on a focused handle move one step. The new order is shown at once and then sent with `todo/item/move`. With a label filter on, moves happen within the filtered view.
- **Folding (optional):** with `collapsible: true` the title row is one button with a chevron on the right. Folded, the card shows only the title and a badge with the number of items to do (grey at 0), which updates live. + and ⋮ are hidden while folded, so a tap meant to unfold can't start adding. Folding closes the add panel and menus and never opens the keyboard. It is per device and not remembered: every page load starts as `start_collapsed` says. In a Sections view the card may shrink to one row.
- **Menus:** float over the card and never change its size. The Completed section has its own ⋮ with Clear completed, which needs two taps because the list is shared and deletion cannot be undone.
- **Edit dialog:** a `<dialog>` in the browser's top layer with HA's dialog sizes: full screen when the screen is at most 450 px wide or 500 px tall, otherwise a centred 580 px dialog with 24 px corners. Full screen keeps clear of the notch, status bar and home indicator (safe-area insets). Focus starts on the form itself, so the keyboard does not open by itself and no focus ring shows. The date field drops iOS's own styling so it fits the width. Labels use the same chips as adding.
- **Due times:** the editor only has a date field. Saving sends the due field only when the date changed, and a due time set elsewhere is kept (shown as "time 14:30 is kept").
- **Feature check:** reorder and add-to-top are hidden when the entity lacks MOVE_TODO_ITEM (8); the add button then reads "Add".
- **Overdue:** compared against the local date of the device, in HA's warning colour.

## Known limitations / open items

1. Add-to-top matches the new item by summary and a uid it hasn't seen before, with a 5 s timeout. If two people add the same text at the same moment, the wrong one may move.
2. Items added outside the card (widget, voice, automations) land at the bottom.
3. "Move to list" copies summary, description and due date only. The item gets a new uid in the target list.
4. Dragging does not scroll the page. On a long list, drag in steps, or filter by label first.
5. Before relying on the APIs, re-check them against the HA version actually installed (HA is updated monthly).
6. No visual config editor (`getConfigForm`) yet. Configure the card in YAML.
7. Optional: a repo layout that the HA Marketplace (formerly HACS, built in since 2026.11) can install from. Check the current Marketplace docs before adding `hacs.json` or similar.

## Later (ideas, not planned yet)

Card settings, set in YAML or a visual editor:
- Keep the new item panel open to quickly add several items (the 0.2.1 behaviour)
- Show list name (show or hide the title)
- Visual config editor (`getConfigForm`) for these settings and the existing ones

## Changelog

- 0.4.2: fixes the keyboard closing right after + (seen with Companion app 2026.12.3 on Android): a change in screen height no longer takes focus from the field.
- 0.4.1: removes Convert old #labels; `#labels` from before 0.4.0 now show as plain notes.
- 0.4.0: labels stored with 🏷️ instead of #, shown as coloured pills; "+ New" field for new labels; `label_colors`; Convert old #labels in ⋮; `#` is plain text; typed #labels and # suggestions removed. Also fixes the folded count badge colour.
- 0.3.1: more space between the title and the label chips.
- 0.3.0: optional folding: `collapsible` and `start_collapsed`; folded shows the title and the number of items to do.
- 0.2.3: edit dialog on iPhone: header clears the status bar, no focus ring on ✕, due date field fits the screen.
- 0.2.2: add panel closes after adding one item; hiding the keyboard releases the field, so tapping a label no longer reopens the keyboard.
- 0.2.1: add panel floats over the list instead of pushing the card taller; tap outside closes it.
- 0.2.0: Option D layout: + in the header, label chips and # suggestions when adding, drag to reorder, completed section menu, HA-sized edit dialog, HA theme variables throughout.
- 0.1.1: keep due time on edit and move-to-list; two-tap Clear completed; hide reorder/add-to-top without MOVE support; overdue uses local date.
- 0.1.0: first draft.

## Test checklist (real HA, phone + desktop)

- [ ] + opens the add panel and the keyboard; nothing else opens the keyboard
- [x] Add panel floats over the list (card keeps its size), also on a short list in a Sections view (checked on a phone)
- [ ] Tap outside the add panel closes it without ticking anything
- [x] New label from "+ New" while adding; `#` in names and notes stays text (checked on real HA)
- [ ] Add to top and add to bottom, each with picked chips
- [x] Labels: colours on pills and chips (checked on a phone)
- [ ] Labels: `label_colors` in YAML; other apps show `🏷️label`
- [x] Keyboard stays open while typing and tapping chips (one phone so far; other platform not yet)
- [x] Panel closes after adding (Add to top, Add to bottom, Enter)
- [x] v0.4.2, Companion app 2026.12.3: keyboard stays open after + (checked on a phone)
- [ ] v0.4.2: keyboard stays open after "+ New"
- [ ] v0.4.2: type, hide the keyboard, tap a label: keyboard stays hidden (worked on a phone in v0.2.2, check reworked since)
- [ ] A second HA user sees changes live
- [x] Reorder: drag on the phone
- [ ] Reorder at the list edges and while filtered; normal scrolling still works
- [ ] Edit: rename, labels (pick and new), due date set and cleared, notes, delete
- [x] Edit an item whose due has a time: time survives a save and a date change
- [ ] Edit dialog is full screen on the phone and centred on desktop
- [x] iPhone: edit dialog header below the status bar, no ring around ✕, due date field inside the screen
- [x] Folding: tap the title folds and unfolds; the count updates live; `start_collapsed` applies on every load; cards below move up in Sections (checked on a phone)
- [ ] Move to another list
- [ ] Completed section, its ⋮, and two-tap Clear completed
- [ ] Mushroom Shadow and default theme, light and dark, Companion app on Android and iOS
