# SR&C brand kit

The logo of Solomon Rise & Care Association in every format, with the brand guide. This folder is the hand-over of the brand to SR&C. The website does not read it while it runs; the small logo files the site shows are made from it (see "How the website uses this" below).

Start with [BRAND.md](BRAND.md): who owns the logo, which version goes where, sizes, photo style and what the mark means. The colors are in [color-scheme.md](color-scheme.md).

## What is here

| Folder | Format | Use it for |
| --- | --- | --- |
| `png/` | PNG pictures | Websites, documents, email, social media. Ready to use |
| `svg/` | SVG vector files | Websites and anything that must stay sharp at any size |
| `pdf/` | PDF vector files | Printers, signs, T-shirts, anything sent to a print shop |
| `source/` | Editable vector masters (SVG) | Changing the artwork. Open in Figma, Inkscape or Illustrator |
| `elements/` | PNG pictures | The leaf, sun and wave accents, for decoration |

Inside `png/`, `svg/`, `pdf/` and `source/` the folders and file names are the same:

| Folder | What it holds |
| --- | --- |
| `full-logos/` | The icon with the name beside it (horizontal) |
| `compact-logos/` | The icon with the name under it (stacked) |
| `icons/` | The icon alone |
| `app-sizes/` (PNG only) | The icon at 32, 192 and 512 pixels, for app and browser icons |

Each of those has two folders:

- `transparent/`: no background. Use on white, on a color, or on a photo.
- `white-background/`: on a solid white panel. The white versions here sit on a black panel so they can be seen.

## File names

`<what>-<corners>-<color>`, for example `full-rounded-color.png`.

- **what:** `full`, `compact` or `icon`
- **corners:** `rounded` or `square`. Use rounded in most places. Use square where something else rounds the corners for you, such as a phone's app icon.
- **color:** `color`, `black` (one color, for black and white printing) or `white` (for dark backgrounds). The icons also come as `white-outlined`, a black-on-white alternative.

There are 40 logo files in each format: 12 full, 12 compact and 16 icons.

## Good to know

- **The vector files were traced from the PNG pictures.** Shapes are filled paths, not embedded pictures. Small differences in outline and color from the PNGs are possible. Check a proof before a large print run.
- **The lettering is outlined, not live text.** The name cannot be retyped in the vector files; it can be reshaped like any other outline.
- **`source/` holds the same vector masters as `svg/`.** They are kept apart so the masters stay untouched when someone exports or optimizes the SVG files.
- **The app sizes exist as PNG only.** For another size, export from the vector icon.
- **In the transparent color and black icons, the white details inside are solid white**, so the icon reads correctly on a colored background.

## How the website uses this

`npm run brand:build` (`scripts/build-brand.js`) reads `png/` and writes the small files in `public/brand/` that the pages, emails and the field app show. Those small files are in the repository too, so the site never needs this folder to run. Run the command again only after changing the artwork, and keep the file names the same.
