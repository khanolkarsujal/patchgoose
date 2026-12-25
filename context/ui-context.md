# UI Context

## Theme

Light only. Warm, friendly and spacious: cream background, large serif headlines, one bold orange accent, rounded cards and pill buttons. An original Patchgoose design. Do not copy another site's logo, artwork, text or page layout.

## Colors

| Role            | CSS Variable       | Value     |
| --------------- | ------------------ | --------- |
| Page background | `--bg-base`        | `#FBF8F2` |
| Surface         | `--bg-surface`     | `#FFFFFF` |
| Primary text    | `--text-primary`   | `#1C1A17` |
| Muted text      | `--text-muted`     | `#5F5A52` |
| Primary accent  | `--accent-primary` | `#C2410C` |
| Border          | `--border-default` | `#E8E1D5` |
| Error           | `--state-error`    | `#B91C1C` |
| Success         | `--state-success`  | `#166534` |

## Typography

| Role      | Font             | Variable       |
| --------- | ---------------- | -------------- |
| Headlines | Instrument Serif | `--font-serif` |
| UI text   | Inter            | `--font-sans`  |
| Code/mono | JetBrains Mono   | `--font-mono`  |

Sizes: hero 56 px (36 px on phones), section title 32 px, body 16 px, small 14 px.

## Border Radius

| Context           | Value  |
| ----------------- | ------ |
| Inline / small UI | 8 px   |
| Cards / panels    | 16 px  |
| Buttons           | 999 px |
| Modals / overlays | 20 px  |

## Component Library

None. Small custom CSS in `static/styles.css`.

## Layout Patterns

- Top bar: name on the left, "Report a problem" button on the right.
- Home: centred headline, one button, then the map and complaint cards.
- Report: one-column form.
- Detail: before and after photos side by side (stacked on phones).
- Admin: table sorted by honk level.

## Icons

Lucide, stroke style: 16 px inline, 20 px in buttons.
