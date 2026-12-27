#!/usr/bin/env node
/**
 * Merge a phrase pack into src/phrases.json, removing duplicates.
 *
 * Usage:  node scripts/merge-pack.mjs packs/pack-1.json [more-packs.json ...]
 *
 * A pack has the same shape as phrases.json:
 *   { "Category": { "Kids": ["phrase", ...], "Easy": [...] } }
 *
 * Rules:
 *  - A phrase is a duplicate if it already exists ANYWHERE in the same
 *    category (any tier), compared case-insensitively and trimmed.
 *  - Duplicates inside the pack itself are also dropped.
 *  - New tiers (e.g. "Kids") are created in every category they appear in.
 *  - Nothing is ever removed from phrases.json — packs only add.
 *
 * Prints a per-category report of added vs skipped, then total counts.
 * Run `npm run validate` after merging; `npm run build` does it automatically.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const phrasesPath = join(__dirname, "..", "src", "phrases.json");

const args = process.argv.slice(2);
const allowNew = args.includes("--new-categories");
const packPaths = args.filter((a) => a !== "--new-categories");
if (packPaths.length === 0) {
  console.error("Usage: node scripts/merge-pack.mjs [--new-categories] <pack.json> [pack2.json ...]");
  console.error("  --new-categories  allow packs to create categories that don't exist yet");
  process.exit(1);
}

const data = JSON.parse(readFileSync(phrasesPath, "utf8"));
const norm = (s) => s.trim().toLowerCase();
/* An entry is "phrase" or ["phrase", "hint"] */
const phraseOf = (e) => (Array.isArray(e) ? e[0] : e);

let totalAdded = 0, totalSkipped = 0;

for (const packPath of packPaths) {
  let pack;
  try {
    pack = JSON.parse(readFileSync(packPath, "utf8"));
  } catch (e) {
    console.error(`❌ ${packPath} is not valid JSON: ${e.message}`);
    process.exit(1);
  }
  console.log(`\n📦 Merging ${packPath}...`);

  for (const cat of Object.keys(pack)) {
    if (!data[cat]) {
      if (!allowNew) {
        console.warn(`⚠️  [${cat}] is not a category in phrases.json — skipped (use --new-categories to create it).`);
        continue;
      }
      data[cat] = {};
      console.log(`  🆕 Created new category: ${cat}`);
    }
    /* every phrase already in this category, any tier */
    const existing = new Set();
    for (const tier of Object.keys(data[cat])) {
      for (const p of data[cat][tier]) existing.add(norm(phraseOf(p)));
    }
    const parts = [];
    for (const tier of Object.keys(pack[cat])) {
      const list = pack[cat][tier];
      if (!Array.isArray(list)) continue;
      if (!data[cat][tier]) data[cat][tier] = [];
      let added = 0, skipped = 0;
      for (const raw of list) {
        const isPair = Array.isArray(raw) && raw.length === 2 && typeof raw[0] === "string" && typeof raw[1] === "string";
        const phrase = isPair ? raw[0] : raw;
        if (typeof phrase !== "string" || !phrase.trim()) { skipped++; continue; }
        const key = norm(phrase);
        if (existing.has(key)) { skipped++; continue; }
        existing.add(key);
        data[cat][tier].push(isPair ? [phrase.trim(), raw[1].trim()] : phrase.trim());
        added++;
      }
      totalAdded += added; totalSkipped += skipped;
      parts.push(`${tier} +${added}${skipped ? ` (${skipped} dupes dropped)` : ""}`);
    }
    console.log(`  ${cat}: ${parts.join(" · ")}`);
  }
}

/* keep tier ordering consistent in every category */
const TIER_ORDER = ["Kids", "Easy", "Medium", "Hard", "Advanced"];
for (const cat of Object.keys(data)) {
  const ordered = {};
  const tiers = Object.keys(data[cat]);
  for (const t of TIER_ORDER) if (tiers.includes(t)) ordered[t] = data[cat][t];
  for (const t of tiers) if (!TIER_ORDER.includes(t)) ordered[t] = data[cat][t];
  data[cat] = ordered;
}

writeFileSync(phrasesPath, JSON.stringify(data, null, 2));
const grand = Object.values(data).reduce((a, c) => a + Object.values(c).reduce((b, l) => b + l.length, 0), 0);
console.log(`\n✅ Added ${totalAdded}, dropped ${totalSkipped} duplicates. phrases.json now holds ${grand.toLocaleString()} phrases.`);
console.log("   Run `npm run validate` to double-check before deploying.");
