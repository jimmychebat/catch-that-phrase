# Catch That Phrase 🎉

A fast-talking party word game. Teams, a countdown timer, four difficulty levels, and 2,880 phrases across 9 categories. Built as an installable web app (PWA) — works on any phone, no app store required.

## Quick start (local)

```bash
npm install
npm run dev        # opens at http://localhost:5173
```

## Deploy to the web (pick one)

### Option A — Vercel (recommended, ~10 minutes)
1. Push this folder to a GitHub repo
2. Go to [vercel.com](https://vercel.com) → "Add New Project" → import the repo
3. Vercel auto-detects Vite. Click Deploy. Done — you get a live URL like `catch-that-phrase.vercel.app`
4. Optional: Settings → Domains to attach a custom domain

Every future `git push` auto-deploys. This is how you ship phrase updates.

### Option B — Netlify Drop (no account setup, ~5 minutes)
1. Run `npm install && npm run build` locally
2. Drag the generated `dist/` folder onto [app.netlify.com/drop](https://app.netlify.com/drop)
3. You get a live URL immediately

### Option C — Vercel CLI (fastest for developers)
```bash
npm install && npx vercel --prod
```

## Installing on phones

Once deployed, open the URL on any phone:
- **iPhone:** Safari → Share button → "Add to Home Screen"
- **Android:** Chrome → menu (⋮) → "Add to Home Screen" / "Install app"

It installs with an icon, launches fullscreen, and **works offline** after the first visit. Used phrases and game settings persist on each device via localStorage.

## Scaling the content (the whole point of this architecture)

All phrases live in **`src/phrases.json`** — no code changes needed to grow the game.

Structure:
```json
{
  "Category Name": {
    "Easy":     ["phrase", "phrase", ...],
    "Medium":   ["..."],
    "Hard":     ["..."],
    "Advanced": ["..."]
  }
}
```

**To add phrases:** append strings to any tier's array.
**To add a category:** add a new top-level key with all four tiers. It appears in the game automatically.
**To add a difficulty tier:** add the same new tier key to *every* category (validation enforces consistency).

### Validation (run before deploying content changes)
```bash
npm run validate
```
Checks for: invalid JSON, duplicate phrases within a tier, phrases duplicated across tiers, empty entries, phrases too long for the screen, mismatched tiers between categories, and uneven tier sizes. `npm run build` runs it automatically and **fails the build on errors**, so bad content can't ship.

### Content workflow
1. Ask Claude: *"Generate 100 new Hard-tier phrases for Sports & Games that aren't in this file"* (paste or attach `phrases.json`)
2. Paste the new phrases into the JSON
3. `npm run validate` → fix anything flagged
4. `git push` (Vercel auto-deploys)

## Project layout
```
├── index.html                    # entry HTML, mobile/PWA meta tags
├── vite.config.js                # build + PWA manifest config
├── public/icons/                 # app icons (home screen)
├── scripts/validate-phrases.mjs  # content quality gate
└── src/
    ├── main.jsx                  # mounts app, registers service worker
    ├── App.jsx                   # all game logic & UI
    └── phrases.json              # ⭐ THE CONTENT — edit this to scale
```

## Game rules (as built)
- Teams alternate turns; each team plays the selected number of rounds
- One random category per round (changeable before the round's first turn); same category for all teams in a round
- Turn timer: 60–120 seconds (10s steps), set for the whole game
- Got It = +1 · Skip = first free per turn, −1 after · alarm + spoken countdown for final 5 seconds
- Difficulty (Easy / Medium / Hard / Advanced) set per game; used phrases tracked per category × difficulty and persist between sessions until "Refresh phrase pool"
