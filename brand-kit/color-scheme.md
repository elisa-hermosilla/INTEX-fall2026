# SR&C Color Scheme

Vibrant lagoon palette from the "New colors" tab of the SR&C Mockups canvas.

## Core palette

| Role | Hex | Where it's used |
| --- | --- | --- |
| Background | `#F1F7FB` | Page background (light blue) |
| Surface | `#FFFFFF` | Cards, nav bar, form fields |
| Text | `#0E3038` | Headings and body text |
| Muted text | `#46606A` | Secondary text, labels |
| Border | `#D3E2EA` | Card and table borders |
| Teal (accent) | `#007F86` | Buttons, links, icons |
| Teal (band) | `#006C73` | Results band, admin sidebar, app header |
| Teal (dark) | `#0B4A52` | Public site footer |
| Teal tint | `#CDEFF0` | Icon backgrounds, call-to-action band |
| Orange | `#FF6B3D` | Donate button, app upload badge |
| Text on teal | `#FFFFFF` | Button and band text |
| Muted text on teal | `#D9F2F2` | Secondary text on teal bands |
| Placeholder fill | `#E3EEF5` | Photo placeholders |

Text on the orange uses the dark text color (`#0E3038`), not white, to meet the WCAG AA contrast requirement.

## Status pills

| Status | Background | Text |
| --- | --- | --- |
| New, Editor | `#DCEFEC` | `#0E3F45` |
| Contacted, Field staff | `#EFE5D2` | `#4A3B1C` |
| In conversation | `#E3E9F7` | `#27407A` |
| Partner/Donor, Approved, Published, Online | `#DDEFD9` | `#235A2A` |
| Closed, Viewer | `#E8E6E1` | `#45453F` |
| Pending, Draft, Offline | `#FFF1CC` | `#6B4E00` |
| Overdue, Rejected, Conflict | `#FBE3DC` | `#8F2E1B` |

## CSS tokens

```css
:root {
  --canvas: #F1F7FB;
  --surface: #FFFFFF;
  --ink: #0E3038;
  --ink-muted: #46606A;
  --border: #D3E2EA;
  --accent: #007F86;
  --accent-text: #FFFFFF;
  --accent-band: #006C73;
  --accent-dark: #0B4A52;
  --accent-tint: #CDEFF0;
  --on-accent-muted: #D9F2F2;
  --cta: #FF6B3D;
  --cta-text: #0E3038;
  --placeholder: #E3EEF5;
}
```

## Fonts

No fonts are downloaded, because downloads cost data in the Solomon Islands.

- Headings on the public site and admin site: Georgia
- All other text, and the whole Solomon app: the device's own system font
