#!/usr/bin/env node
/**
 * Attach hints to existing phrases in src/phrases.json.
 *
 * Usage:  node scripts/add-hints.mjs hints/food-drink.json [more.json ...]
 *
 * A hints file maps categories to { "Exact Phrase": "hint", ... }.
 * The phrase is matched case-insensitively against every tier in that
 * category; matched entries become ["Phrase", "hint"] pairs (an existing
 * hint is replaced). A hint that contains a significant word (4+ letters)
 * of its own phrase is rejected as a giveaway.
 *
 * Prints applied / replaced / rejected / unmatched counts, listing the
 * unmatched phrases so they can be fixed. Run `npm run validate` after.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const phrasesPath = join(__dirname, "..", "src", "phrases.json");

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("Usage: node scripts/add-hints.mjs <hints.json> [more.json ...]");
  process.exit(1);
}

const data = JSON.parse(readFileSync(phrasesPath, "utf8"));
const norm = (s) => s.trim().toLowerCase();

let applied = 0, replaced = 0, rejected = 0;
const unmatched = [];

const givesAway = (phrase, hint) => {
  const words = phrase.toLowerCase().match(/[a-z]{4,}/g) || [];
  const h = hint.toLowerCase();
  return words.find((w) => h.includes(w)) || null;
};

for (const file of files) {
  let hints;
  try {
    hints = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`❌ ${file} is not valid JSON: ${e.message}`);
    process.exit(1);
  }
  console.log(`\n💡 Applying ${file}...`);

  for (const cat of Object.keys(hints)) {
    if (!data[cat]) {
      console.warn(`⚠️  [${cat}] is not a category in phrases.json — skipped.`);
      continue;
    }
    let catApplied = 0;
    for (const [phrase, hint] of Object.entries(hints[cat])) {
      if (typeof hint !== "string" || !hint.trim()) { rejected++; continue; }
      const leak = givesAway(phrase, hint);
      if (leak) {
        console.warn(`  🚫 [${cat}] hint for "${phrase}" rejected — contains "${leak}".`);
        rejected++;
        continue;
      }
      const key = norm(phrase);
      let found = false;
      for (const tier of Object.keys(data[cat])) {
        const list = data[cat][tier];
        for (let i = 0; i < list.length; i++) {
          const entry = list[i];
          const p = Array.isArray(entry) ? entry[0] : entry;
          if (norm(p) === key) {
            if (Array.isArray(entry)) replaced++;
            else applied++;
            list[i] = [p, hint.trim()];
            found = true;
          }
        }
      }
      if (found) catApplied++;
      else unmatched.push(`[${cat}] ${phrase}`);
    }
    console.log(`  ${cat}: ${catApplied} hints attached`);
  }
}

writeFileSync(phrasesPath, JSON.stringify(data, null, 2));

let hintedTotal = 0, grand = 0;
for (const cat of Object.keys(data))
  for (const tier of Object.keys(data[cat]))
    for (const e of data[cat][tier]) { grand++; if (Array.isArray(e)) hintedTotal++; }

console.log(`\n✅ ${applied} hints added, ${replaced} replaced, ${rejected} rejected.`);
console.log(`   ${hintedTotal.toLocaleString()} of ${grand.toLocaleString()} phrases now carry hints.`);
if (unmatched.length) {
  console.warn(`\n⚠️  ${unmatched.length} phrases not found:`);
  for (const u of unmatched) console.warn(`   - ${u}`);
}
console.log("   Run `npm run validate` before deploying.");
