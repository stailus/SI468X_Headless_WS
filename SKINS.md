# Creating a skin

A skin changes how the main page looks (fonts, colors, spacing, borders, effects and,
optionally, the arrangement of the panels) without touching the HTML or JavaScript.
Two skins ship with the webserver:

| Skin | File | Notes |
|---|---|---|
| Classic | `public/css/skins/classic.css` | The original look (formerly "Neon"). |
| Modern | `public/css/skins/modern.css` | Titillium Web + Roboto Mono, calm palette, radio-like layout on desktop. Default. |

The setup pages are not affected by skins.

## 1. Where a skin lives and how it shows up

- One file: `public/css/skins/<id>.css`. `<id>` may contain only lowercase letters,
  digits, `-` and `_`.
- The display name comes from a comment at the top of the file:

  ```css
  /* @skin-name: My Skin */
  ```

- The server lists the skins automatically from that folder (`GET /skins.json`).
  No restart is needed after adding or changing a skin.
- **Setup → UI Theme → Skin** sets the server default (`ui.skin` in `config.json`).
- The **palette button** on the main page lets each browser pick its own skin
  (saved in `localStorage`). "Use server skin" goes back to the default. The Skin
  section only appears when more than one skin exists.

## 2. What is already provided and what the skin must do

- `public/css/base.css` is the **structure**: page grid, positioning, sizes,
  flex/grid behavior, overflow, z-index and the mobile breakpoints. It is always
  loaded, before the skin.
- The skin provides **everything visual**: fonts, colors, spacing, borders, shadows,
  animations, text sizes.
- When a skin is selected, **nothing from Classic is loaded**. A skin must therefore
  style every element; anything it skips appears unstyled (no background, no
  borders, browser default font).
- The easiest start is a copy of `classic.css` or `modern.css`, then change the values.
- Because the skin is loaded after `base.css`, it may also rearrange the page
  (grid placement, order, sizes, hiding panels). `modern.css` does this on desktop.

## 3. Rules that keep the page working

- **Do not change the HTML or the JavaScript.** Element IDs and class names are the
  contract between the page and the skins.
- **Mode columns** (`.col-left`, `.col-center`, `.col-services` with `.fm-only` /
  `.dab-only`) are shown and hidden by JavaScript through `style.display`. Never
  force their `display` unless the selector is tied to the active mode:

  ```css
  .layout.fm-mode > .col-left.fm-only { ... }
  .layout:not(.fm-mode) > .col-left.dab-only { ... }
  ```

- **Breakpoints** used by `base.css`: 1000px, 760px, 600px and 380px. For
  desktop-only layout changes use `@media (min-width: 1001px)`.
- **EPG**: `epg.js` injects its own CSS after the skin. To restyle EPG elements use
  more specific selectors, e.g. `html .header #epgBtn`.
- A few structural styles are still set inline on elements (mostly `display`,
  widths). They can only be overridden with `!important`; avoid that unless needed.
- The **More Info** dialog uses the classes `.mi-k` (label), `.mi-v` (value),
  `.mi-sec` (section title), `.mi-txt` (text block), `.mi-tk` / `.mi-tv`
  (tag rows) and `.mi-empty`.

## 4. CSS variables read by the page

Define these in `:root`. JavaScript reads several of them for canvas drawings and
generated HTML.

| Variable | Used for |
|---|---|
| `--font-display`, `--font-ui`, `--font-mono` | Fonts. Also used by JavaScript (spectrum labels, More Info, EPG, HD map). |
| `--bg`, `--bg2`, `--bg3`, `--panel` | Backgrounds (page, cards, inner boxes, dialogs). |
| `--text`, `--text-dim`, `--text-bright`, `--muted` | Text colors. |
| `--border`, `--border-strong` | Borders and separators. |
| `--accent`, `--accent-rgb`, `--accent2`, `--accent3` | Accent colors. **The color themes from the palette override these**, so always use `var(--accent)` / `rgba(var(--accent-rgb), a)` instead of fixed colors. |
| `--green`, `--red`, `--warn` | Status colors. |
| `--sig-weak`, `--sig-mid`, `--sig-strong` | Signal colors in the charts. |
| `--spectrum-autoscale` | `1` = FM spectrum scaled from the noise floor to the strongest signal (Clean). Anything else = fixed 0–60 dBµV scale. |
| `--spectrum-style` | `line` (default) or `bars` for the FM band scan. |
| `--spectrum-marker` | Color of the current-frequency line in the `bars` style. |

## 5. Fonts

- Serve fonts **locally** from `public/fonts/` with `@font-face` in the skin. Do not
  load them from Google Fonts or other CDNs: receivers may run without internet or
  in restricted networks.
- Include the `latin-ext` subset as well, so that diacritics (e.g. Romanian ă, ș, ț,
  German umlauts) render in the same font. See the top of `modern.css` for an
  example with `unicode-range`.
- Check the font license before adding it (Titillium Web: OFL, Roboto Mono: Apache 2.0).

## 6. What to check before publishing a skin

- DAB, FM, and FM with HD Radio.
- The More Info dialog (RDS tab and HD Radio tab) and the EPG.
- Mobile width (390px) and desktop.
- An RBDS server (United States): `html.rbds` hides AF, TP and TA.
- Two or three color themes from the palette.
- A hard reload (Ctrl+F5): the page must never appear unstyled.

## 7. Keeping skins up to date

New elements added to the page in future versions must also be styled in every
existing skin, otherwise they appear unstyled when that skin is active. When
adding a feature, update `classic.css`, `modern.css` and any other skin in the folder.
