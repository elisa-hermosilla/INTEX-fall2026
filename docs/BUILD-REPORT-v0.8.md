# Build report: v0.8

December 3, 2026. Written by Claude for the SR&C INTEX team.

v0.8 is one change: the logo files are organized into one brand kit, `brand-kit/`, and the kit is now in the repository. The client asked for editable source files plus SVG, PNG and PDF exports; all four are there. The website itself did not change. The full regression suite passes with no failures.

Three things to know first:

1. **The kit adds about 8 MB to the repository** (202 files). It is outside `public/`, so the site does not serve it and page sizes are the same.
2. **The first logo set from v0.3 and `brand-board.png` were deleted**, as Jared decided. That set had the misspelled horizontal logo. `project-instructions/Logos/` now holds only a note pointing to `brand-kit/`. OneDrive will ask about the removed files: choose **Delete**.
3. **The ownership wording needs a decision** (see "Decisions to review").

The work is on the git branch `v0.8` (made from `v0.7`; nothing pushed, nothing merged into `main`). No database change, so there is nothing to run on AWS.

## How the work was organized

| Who | Model | Work | Commits |
| --- | --- | --- | --- |
| Main session | Fable | Everything | `197c421`, and the commit that holds this report |

No agents: the task was moving files, one script path and a few doc lines.

## What changed

### The brand kit

```
brand-kit/
  README.md          what is here and which file to use for what
  BRAND.md           ownership, logo use, colors and fonts, photo style, cultural fit
  color-scheme.md    palette and contrast
  png/               full-logos/, compact-logos/, icons/, app-sizes/
  svg/               full-logos/, compact-logos/, icons/
  pdf/               full-logos/, compact-logos/, icons/
  source/            the editable vector masters, same three folders
  elements/          leaf, sun and wave accents
```

- **Counts:** 76 PNG logo files (40 logos plus 36 app-size icons), 40 SVG, 40 PDF, 40 editable source, 3 element PNGs, 3 Markdown files.
- **Nothing was renamed.** Every file keeps its name; only the folders above it changed. Each logo has the same name in `png/`, `svg/`, `pdf/` and `source/`.
- **Nothing was lost in the move.** Before the old folders were removed, each set in the new place had the same checksum as in the old place.
- **One README** replaces the three older ones and keeps their facts: the vector files were traced from the PNGs, so small differences are possible; the lettering is outlined, not live text; the files in `source/` are the same vector masters as in `svg/`; the app sizes exist as PNG only.
- `BRAND.md` (written in v0.7) moved here and now points at the format folders. `color-scheme.md` is the copy that says "SR&C"; the other copy differed only in saying "SRCA".

### The logo build

`npm run brand:build` now reads `brand-kit/png/`. Rebuilt from the new place, every file in `public/brand/` came out identical (Git shows no change there), so the icon version from v0.7 is the same and nothing on the site moved. A fresh clone can now run the build, which it could not before.

### Documents

`README.md`, `docs/runbook.md` (changing the artwork) and `docs/technical-guide.md` name the new folder. Earlier build reports are left as written, so they still mention the old path.

## Test results

All tests ran on throwaway local databases.

`npm run test:regressions`: **2,082 checks passed, 0 failed, in 80 test files.** This is also the first full run since the last v0.7 changes (the photo step, the keyboard scroll, the triage owner), which had only been run with their own related tests. The six acceptance tests were not run again for v0.8; they last passed on the v0.7 code, and nothing they exercise changed here.

- **Fresh clone** (`npm run check:clone`): passed. It proves the app runs from the committed files. It does not run the logo build; that the kit is committed was checked separately (`git ls-files brand-kit` lists all 202 files).
- **Page weight:** the field app is 85 KB and Home is 46 KB on first load, as in v0.7 (the limit is 1 MB).
- **File check:** every SVG is a vector file with no embedded picture, every PDF and PNG starts with the right file signature.

## Decisions to review

1. **Ownership wording.** `BRAND.md` keeps the plain line "Solomon Rise & Care Association owns all rights to this logo, its versions and these brand files." Under it I added a note marked "For the team, before handoff", taken from the README that came with the new formats: the team assigns its rights to SR&C, this should be confirmed in writing at handoff, and because parts of the artwork were made with AI tools it is not a guarantee of exclusive copyright. Remove the note before the kit goes to SR&C, or keep it, as the team decides; I did not want to drop a caveat someone wrote on purpose.
2. **The folder is called `brand-kit/`**, not `brand/`, so it is not confused with `public/brand/` (the small files the site shows).
3. **Organized by format** (png, svg, pdf, source), the way the client's brief lists the deliverables, with the logo types inside each.
4. **`source/` is kept although its files are the same as `svg/`**, so there is a set of masters nobody exports over.

## Open risks: not tested

- The SVG and PDF files were not opened in Illustrator, Figma, Inkscape or a print shop's software. They are valid files; how they print is not confirmed.
- The vectors are tracings of the PNGs, not the designer's original drawings. A print proof is the check.
- Text files in the kit (SVG, Markdown) are stored with Git's usual line-ending handling, so on Windows their bytes differ from the files Jared added. The pictures they draw are the same.
- Everything listed in the earlier reports still stands.

## What I need from you

1. Decide on the ownership note in `brand-kit/BRAND.md`.
2. Open one SVG and one PDF from the kit in the program SR&C or a printer would use.
3. When OneDrive asks about the removed files, choose **Delete**.
