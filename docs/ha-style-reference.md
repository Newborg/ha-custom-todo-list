# Home Assistant style reference

Values read from `home-assistant/frontend` (branch `dev`) on 2026-12-04, for making the card look native. Re-check against the installed HA version before relying on them.

## Theme tokens (`src/resources/theme/color/color.globals.ts`, `typography.globals.ts`, `core.globals.ts`)

| Token | Light | Dark |
|---|---|---|
| `--primary-color` | #009ac7 | #009ac7 |
| `--primary-background-color` | #fafafa | #111111 |
| `--card-background-color` | #ffffff | #1c1c1c |
| `--primary-text-color` | #141414 | #e1e1e1 |
| `--secondary-text-color` | #5e5e5e | #9b9b9b |
| `--divider-color` | rgba(0,0,0,.12) | rgba(225,225,225,.12) |
| `--error-color` | #db4437 | #db4437 |

- Font: `--ha-font-family-body: Roboto, Noto, sans-serif`; root font size 14px.
- `--ha-font-size-*`: xs 10, s 12, m 14, l 16, xl 20, 2xl 24, 3xl 28, 4xl 32, 5xl 40 (px).
- `--ha-font-weight-*`: light 300, normal 400, medium 500, bold 700.
- `--ha-line-height-*`: condensed 1.2, normal 1.6, expanded 2.
- `--ha-border-radius-*`: sm 4, md 8, lg 12, xl 16, 2xl 20, 3xl 24, 4xl 28, pill 9999.
- `--ha-space-1`…`--ha-space-20` in 4px steps.
- Assist chip active background: `rgba(var(--rgb-primary-color), 0.15)`. Chip size not found in source.

Use the variables in the card (`var(--ha-font-size-m, 14px)` etc.), never the hex values, so user themes keep working.

## ha-card (`src/components/ha-card.ts`)

- Background `var(--ha-card-background, var(--card-background-color))`, radius `var(--ha-card-border-radius, 12px)`, border `var(--ha-card-border-width, 1px) solid var(--ha-card-border-color, var(--divider-color))`, shadow `var(--ha-card-box-shadow, none)`.
- Header: 24px, weight 400, line-height 1.2, letter-spacing -0.012em, padding 20px 16px 24px.

## Native to-do card (`src/panels/lovelace/cards/hui-todo-list-card.ts`)

- Add row: `ha-input` with trailing `mdiPlus` icon button, padding 16px 16px 0.
- Rows: min-height 40px, padding-inline 20px; summary inherits 14px; description and due 12px secondary; due has `mdiClock` at 14px; overdue uses `--warning-color`.
- Header ⋮ (`mdiDotsVertical`) → "Reorder items" (`mdiSort`), only when the entity supports MOVE_TODO_ITEM. Reorder mode shows drag handles.
- Completed section header has its own ⋮ → "Clear" (`mdiDeleteSweep`, danger) → HA confirmation dialog.

## Dialog (`src/components/ha-dialog.ts`, used by `dialog-todo-item-editor.ts`)

- Full screen (radius 0, 100vw × 100dvh) when `max-width: 450px` or `max-height: 500px`.
- Otherwise radius 24px, default width min(580px, …); title 24px/400; body padding 0 24px 24px; footer padding 12px 16px 16px.

## Mushroom Shadow theme (`piitaya/lovelace-mushroom-themes`, `themes/mushroom-shadow.yaml`)

The theme sets only two variables, with empty light and dark modes:

- `ha-card-box-shadow: 0px 2px 4px 0px rgba(0,0,0,0.16)`
- `ha-card-border-width: 0`

Everything else (colours, radius, fonts, dialogs) is HA's default theme. A card drawn with `<ha-card>` picks both up automatically.

### Mushroom card defaults (`piitaya/lovelace-mushroom`, `src/utils/theme.ts`)

These are set inside Mushroom's own cards, not globally. Another card only sees them if a theme defines them, so read them with a fallback: `var(--mush-chip-border-radius, <own default>)`.

| Variable | Default |
|---|---|
| `--mush-spacing` | 10px |
| `--mush-icon-size` | 36px |
| `--mush-icon-border-radius` | 50% |
| `--mush-control-border-radius` | 12px |
| `--mush-control-height` | 42px |
| `--mush-chip-height` | 36px |
| `--mush-chip-border-radius` | 19px |
| `--mush-chip-spacing` | 8px |
| `--mush-card-primary-font-size` / weight / line-height | 14px / 500 / 20px |
| `--mush-card-secondary-font-size` / weight / line-height | 12px / 400 / 16px |
| `--mush-title-font-size` | 24px |

## Tile card (`ha-tile-container.ts`, `ha-tile-icon.ts`, `ha-tile-info.ts`)

- Content padding 0 10px, min-height 56px, gap 10px.
- Icon box 36px, pill radius, icon 24px, background = tile colour at 0.2 opacity.
- Primary line 14px/500, line-height 1.6, letter-spacing 0.1px. Secondary 12px/400, line-height 1.2, letter-spacing 0.4px, primary text colour.
