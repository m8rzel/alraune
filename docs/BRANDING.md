# Brands and logos in Alraune

## Harness and vendor logos

The icons are generated into `src/renderer/src/lib/brand-icons.ts` (static SVG markup only, no
npm package at runtime). The sources are two maintained icon packages that take the icons from the vendors' official
brand pages and repositories:

- **@lobehub/icons-static-svg 1.107.0** (MIT, <https://github.com/lobehub/lobe-icons>) for AI vendors
- **simple-icons 16.41.0** (CC0 1.0, <https://simpleicons.org>) for GitHub, Docker, Tailscale, OpenRouter

| ID | Brand | Package: icon | Rendering |
|---|---|---|---|
| `claude-code` | Claude Code (Anthropic) | lobehub: `claudecode-color` | brand color #D97757 |
| `claude` | Claude (Anthropic) | lobehub: `claude-color` | brand color #D97757 |
| `codex` | Codex (OpenAI) | lobehub: `codex` | monochrome, text color |
| `openai` | OpenAI | lobehub: `openai` | monochrome, text color |
| `gemini` | Google Gemini | lobehub: `gemini-color` | original gradient |
| `opencode` | OpenCode | lobehub: `opencode` | monochrome, text color |
| `ollama` | Ollama | lobehub: `ollama` | monochrome, text color |
| `grok` | Grok (xAI) | lobehub: `grok` | monochrome, text color |
| `xai` | xAI | lobehub: `xai` | monochrome, text color |
| `openrouter` | OpenRouter | simple-icons: `openrouter` | brand color |
| `github` | GitHub | simple-icons: `github` | monochrome, text color |
| `docker` | Docker | simple-icons: `docker` | brand color |
| `tailscale` | Tailscale | simple-icons: `tailscale` | monochrome, text color |

Monochrome (black) brands are drawn in the text color so they stay legible in light and dark
mode; multicolor icons stay unchanged. Logos are never distorted. Where they appear:
harness picker in the input field (with the vendor icon per model), thread cards and badges, routing,
Harnesses & subscriptions with login cards and quotas, setup, library source, Docker location,
Tailscale devices for SSH.

To regenerate: fetch both packages with `npm pack` into a folder, unpack them (as `lobe/` and `si/`) and
run `node scripts/gen-brand-icons.cjs <folder>`; this replaces `brand-icons.ts` entirely.

## Important before distributing

CC0 (simple-icons) and MIT (lobe-icons) only cover the copyright in the SVG data; MIT requires lobe-icons' license notice when distributing. **Trademark rights remain with the vendors**
(Anthropic, Google, OpenAI, xAI, OpenCode, Ollama, OpenRouter, GitHub, Docker, Tailscale); simple-icons points this out explicitly in its `DISCLAIMER.md`,
and so does lobe-icons. Alraune is intended for private use; as long as it stays that way, this is uncritical. **Before the app
is distributed, published or sold, the vendors' brand guidelines must be
checked** – in particular whether the logos may be used in a third-party product to indicate the integration,
and which clear space, colors and notices are required.

### Checked on 2026-12-29

| Vendor | Logo in a third-party app without a separate approval | Source |
|---|---|---|
| Anthropic | no, only as permitted and in materials approved beforehand | anthropic.com/legal/trademark-guidelines |
| OpenAI | no, only under their usage terms or with permission; the plain name is fine with a note that the product is independent | openai.com/brand |
| Google | no, product icons need a request; plain text such as "works with" is fine | partnermarketinghub.withgoogle.com |
| OpenCode | not clearly; only a "Works with" badge for docs and websites | opencode.ai/brand |
| xAI | not checked, the page refuses automated reading | x.ai/legal/brand-guidelines |

The phone app therefore shows no vendor logos, only the names and neutral initials (`HarnessBadge` in `mobile/src/components/ui.tsx`,
`tests/mobile-harness-badge.test.ts`). The desktop app and the browser extension still show the logos.

## App identity: Alraune

The app is called **Alraune** (decided on 2026-12-18; before that "Konrad" from 2026-12-17, originally "Leitstand"). Its mark is
**K1**, the knot of three loops in its original version (design canvas "Names and logos", page
"Knot & aperture", chosen on 2026-12-18, confirmed as final by Marcel the same day). Layout and interaction still follow claude.ai; no
Claude or Anthropic logo is used as the app identity.

### K1 mark

- **Source:** `build/brand/konrad-k1.svg`, unchanged from the canvas. In code: `src/shared/brand.ts`
  (`MARK_PATHS`), drawn by `BrandMark` (`src/renderer/src/components/BrandMark.tsx`).
- **Construction:** viewBox 120 × 120. A closed thread (stroke width 11, round joins) crosses itself
  three times; at each crossing one strand lies on top. The lower strand gets a gap there (width 20,
  butt ends), and the upper piece is redrawn over it – slightly longer than the gap
  (`MARK_OVER_INK`) so no hairline remains at the ends.
- **Color:** only ink `#111113` and white, no accent color. In the UI the mark uses
  `currentColor` with truly transparent gaps (SVG mask), so it adapts to light and dark mode by itself and
  is the monochrome version at the same time.
- **Clear space:** at least a quarter of the mark's height free on all sides (5 px at 20 px). Do not rotate,
  do not distort, no outlines, shadows or gradients in the mark.
- **Minimum size:** mark from 16 px, app icon from 32 px.

### Wordmark

"Alraune" in **Space Grotesk**, weight 600, tracking −2.5 %, embedded locally via
`@fontsource-variable/space-grotesk` (no loading from the network; CSS variable `--font-brand`). Lockup:
mark on the left, about 1.15 × the font size high, spacing one third of the font size (`BrandLockup`).
Sidebar, setup and the About dialog use the lockup; home screen and chat use the mark alone.

### Fonts

All fonts are bundled locally in the package (Fontsource, bundled as woff2 in `out/renderer`); nothing is loaded at
runtime. All are under the **SIL Open Font License 1.1**; the license texts are in
`build/licenses/fonts/` and ship with the app via `extraResources` as `Contents/Resources/licenses/fonts/`.

| Role | Font | Package | CSS variable / class |
|---|---|---|---|
| Headings | Space Grotesk 500, tracking −2 to −3 %, sizes 64/40/28/20 | `@fontsource-variable/space-grotesk` | `--font-display`, `.title-64/40/28/20` |
| Wordmark | Space Grotesk 600 | (same) | `--font-brand` |
| UI, body text | Inter 400/500, 14–15 px | `@fontsource-variable/inter` | `--font-sans` |
| Harness names, short labels, timestamps | Space Mono | `@fontsource/space-mono` | `--font-label`, `.label-mono` |
| Code blocks, terminal | JetBrains Mono | `@fontsource-variable/jetbrains-mono` | `--font-mono` |

Newsreader and Inter Tight have been removed.

### Colors

Neutral grays, **one** accent. All values are tokens in `src/renderer/src/styles.css`
(`--c-*`, in Tailwind as `bg-surface`, `text-muted`, `border-line` …); `theme-legacy.css` maps older fixed color
classes onto the tokens.

| Role | Light | Dark |
|---|---|---|
| Background | `#FFFFFF` | `#1B1B1E` |
| Sidebar | `#F5F5F6` | `#161619` |
| Surface | `#F5F5F6` | `#232327` |
| Raised | `#F0F0F2` | `#2B2B30` |
| Line | `#E2E2E5` | `#35353B` |
| Text | `#111113` | `#EDEDEF` |
| Muted text | `#5F5F67` | `#A3A3AB` |

- **Accent signal blue `#3E63FF`** with white text (contrast 4.7:1), only for the primary button, active selection,
  focus ring and links. As text/link in dark mode `#7B93FF` (6.9:1), because `#3E63FF` would only reach 4.1:1 there.
- **Sidebar dots** as in Claude: working gray and pulsing, unread blue, needs you `#F5A524`.
- **Status** as dot/area: running `#2FBF71`, waiting `#F5A524` (text on it `#111113`), error `#F0524F`.
  As text color in light mode, darker shades of the same color (`#177A45`, `#9A5B00`, `#BF2B28`, each ≥ 5:1 on white).
- The logo stays ink/white. Harness colors (e.g. Claude Code's orange) are the vendors' brand colors
  and stay on the desktop (the phone app uses none); so do the freely selectable project and board colors.

### App icon

`build/icon.icns` (16–1024 px, each also at 2×) from `scripts/make-icon.cjs`
(`npx electron scripts/make-icon.cjs`). Tile following the macOS grid: 824 px tile on 1024 px,
corner radius 27/120, subtle shadow.

| Version | Tile | Knot | Scale |
|---|---|---|---|
| Dark (default, macOS) | `#111113` | white | 0.6 around the center |
| Light (assets, docs) | white | `#111113` | 0.66 |

At 32 px the knot is optically enlarged to 0.7, at 16 px to 0.82, so it stays legible.
Assets: `build/brand/konrad-icon-dark.{svg,png}`, `konrad-icon-light.{svg,png}`, `build/icon.png`
(1024 px, also the Dock icon in development mode).

### The name in one place

`PRODUCT_NAME` in `src/shared/brand.ts` drives the window title, app menu, About dialog, sidebar,
notifications, OAuth sign-in and all body text in the app (including the text sent to harnesses); `productName` in
`electron-builder.yml` drives the bundle name. `tests/brand.test.ts` ensures that neither
"Leitstand" nor "Konrad"/"Alraune" appears as hard-coded text in the code (`src/**/*.ts(x)`).

For another rename, besides `PRODUCT_NAME` update these by hand:
- `electron-builder.yml`: `productName` and the three `NS*UsageDescription`
- `native/dictation/Info.plist`: `CFBundleName` and the two permission texts
- `src/renderer/index.html`: `<title>` (only visible until startup; afterwards `main.tsx` sets it from `PRODUCT_NAME`)
- `scripts/check-first-start.cjs`: path to the app
- `BLOCKED_APP_NAMES` in `src/main/accessibility/app-control.ts`: add the new name, keep the old ones
- Docs (README, docs/)
The file name `build/brand/konrad-k1.svg` stays (internal).

### What is still called "leitstand" internally (on purpose)

So that no user state and no granted permission is lost:

- Electron name `INTERNAL_NAME = 'leitstand'` (lowercase as `name` in package.json used to be) and with it the keychain entry
  "leitstand Safe Storage" – capitalized, a new key would be created and stored connector secrets would be lost.
  Since 0.2 the data folder is `~/Library/Application Support/Alraune` (`DATA_FOLDER_NAME`); the old `leitstand` folder
  is copied and verified on first start and kept as a backup (`src/main/user-data-migration.ts`).
  Internal identifiers such as the partition `persist:leitstand-browser`, the MCP server name `leitstand` and `.leitstand` folders
  stay – renaming them would have cost sign-ins or harness settings.
- Bundle identifier `io.spacelane.leitstand` (microphone, speech recognition and accessibility permissions are tied to it)
- Environment variables `LEITSTAND_*`, project folder `.leitstand/`, protocols `leitstand-artifact:` and
  `leitstand-attachment:`, MCP server name `leitstand` (tools `mcp__leitstand__*`)
- Device handoff protocol (`/leitstand/…`, `x-leitstand`), default folder `~/Leitstand-Projekte` on the target
- Dictation helper `leitstand-dictation`, package name `leitstand`, repo folder `~/Projekte/leitstand`
- Git identity of the internal probe commits when applying changes ("Leitstand-Probe", never visible in the project)
