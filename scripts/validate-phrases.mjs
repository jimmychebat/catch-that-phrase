#!/usr/bin/env node
/**
 * Validates src/phrases.json before every build.
 * Checks: valid JSON, consistent difficulty tiers, no duplicates within a tier,
 * warns on duplicates across tiers in the same category, flags empty/whitespace
 * entries and very long phrases, and prints a count report.
 *
 * Run manually:  npm run validate
 * Runs automatically as part of:  npm run build
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const file = join(__dirname, "..", "src", "phrases.json");

let data;
try {
  data = JSON.parse(readFileSync(file, "utf8"));
} catch (e) {
  console.error("❌ phrases.json is not valid JSON:", e.message);
  process.exit(1);
}

let errors = 0;
let warnings = 0;
const categories = Object.keys(data);
if (categories.length === 0) {
  console.error("❌ No categories found.");
  process.exit(1);
}

// All categories should have the same set of difficulty tiers
const referenceTiers = Object.keys(data[categories[0]]).sort().join(",");
console.log(`\n📋 Validating ${categories.length} categories...\n`);

let grandTotal = 0;
for (const cat of categories) {
  const tiers = data[cat];
  const tierNames = Object.keys(tiers);

  if (tierNames.sort().join(",") !== referenceTiers) {
    console.error(`❌ [${cat}] has tiers (${tierNames.join(", ")}) that don't match the first category's tiers.`);
    errors++;
  }

  const seenInCategory = new Map(); // phrase(lowercase) -> tier
  const counts = [];
  let hinted = 0;

  for (const tier of Object.keys(tiers)) {
    const list = tiers[tier];
    if (!Array.isArray(list)) {
      console.error(`❌ [${cat} > ${tier}] is not an array.`);
      errors++;
      continue;
    }
    const seenInTier = new Set();
    for (const entry of list) {
      /* An entry is "phrase" or ["phrase", "hint"] */
      let p = entry, hint = null;
      if (Array.isArray(entry)) {
        if (entry.length !== 2 || typeof entry[0] !== "string" || typeof entry[1] !== "string") {
          console.error(`❌ [${cat} > ${tier}] malformed [phrase, hint] entry: ${JSON.stringify(entry)}`);
          errors++;
          continue;
        }
        p = entry[0]; hint = entry[1];
      }
      if (typeof p !== "string" || p.trim() === "") {
        console.error(`❌ [${cat} > ${tier}] contains an empty or non-string entry.`);
        errors++;
        continue;
      }
      if (hint !== null) {
        hinted++;
        if (hint.trim() === "") {
          console.error(`❌ [${cat} > ${tier}] "${p}" has an empty hint.`);
          errors++;
        }
        /* A hint must never contain a significant word of the phrase itself */
        const words = p.toLowerCase().match(/[a-z]{4,}/g) || [];
        const h = hint.toLowerCase();
        for (const w of words) {
          if (h.includes(w)) {
            console.error(`❌ [${cat} > ${tier}] hint for "${p}" gives the answer away (contains "${w}").`);
            errors++;
          }
        }
        if (hint.length > 90) {
          console.warn(`⚠️  [${cat} > ${tier}] very long hint for "${p}".`);
          warnings++;
        }
      }
      const norm = p.trim().toLowerCase();
      if (seenInTier.has(norm)) {
        console.error(`❌ [${cat} > ${tier}] duplicate within tier: "${p}"`);
        errors++;
      }
      seenInTier.add(norm);
      if (seenInCategory.has(norm) && seenInCategory.get(norm) !== tier) {
        console.warn(`⚠️  [${cat}] "${p}" appears in both ${seenInCategory.get(norm)} and ${tier}.`);
        warnings++;
      }
      seenInCategory.set(norm, tier);
      if (p.length > 40) {
        console.warn(`⚠️  [${cat} > ${tier}] very long phrase (may not fit on screen): "${p}"`);
        warnings++;
      }
    }
    counts.push(`${tier}: ${list.length}`);
    grandTotal += list.length;
  }

  // Flag uneven tier sizes (>25% spread) so one difficulty doesn't run dry early
  const sizes = Object.values(tiers).filter(Array.isArray).map((l) => l.length);
  const min = Math.min(...sizes), max = Math.max(...sizes);
  const unevenFlag = min > 0 && (max - min) / max > 0.25 ? "  ⚠️ uneven tier sizes" : "";
  if (unevenFlag) warnings++;

  console.log(`  ${cat}: ${counts.join(" · ")}${unevenFlag}`);
}

console.log(`\n📊 Total: ${grandTotal.toLocaleString()} phrases`);
if (errors > 0) {
  console.error(`\n❌ ${errors} error(s), ${warnings} warning(s). Fix errors before deploying.`);
  process.exit(1);
}
console.log(`✅ Validation passed${warnings ? ` with ${warnings} warning(s)` : ""}.\n`);
