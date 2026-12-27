import React, { useState, useEffect, useRef, useCallback } from "react";
import PHRASES from "./phrases.json";
import { Haptics, ImpactStyle } from "@capacitor/haptics";

/* Native haptic feedback (iOS). Every call is fire-and-forget and swallowed
   on the web, where the plugin may be unavailable or unsupported. */
const haptic = {
  light() { try { Haptics.impact({ style: ImpactStyle.Light }).catch(() => {}); } catch {} },
  medium() { try { Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {}); } catch {} },
  heavy() { try { Haptics.impact({ style: ImpactStyle.Heavy }).catch(() => {}); } catch {} },
};

/* Normalize phrase entries. An entry is either a plain string or a
   ["phrase", "hint"] pair. Banks are flattened back to strings (so used-phrase
   tracking, dedupe and counts are unchanged) and hints move to a side lookup. */
const HINTS = {};
for (const c of Object.keys(PHRASES)) {
  for (const d of Object.keys(PHRASES[c])) {
    PHRASES[c][d] = PHRASES[c][d].map((e) => {
      if (Array.isArray(e)) { HINTS[`${c}‖${d}‖${e[0]}`] = e[1]; return e[0]; }
      return e;
    });
  }
}
const HINTS_PER_TURN = 2;

/* Categories and difficulties are derived from the data file. */
const CATEGORIES = Object.keys(PHRASES);
const DIFF_ORDER = ["Kids", "Easy", "Medium", "Hard", "Advanced"];
const DIFFICULTIES = (() => {
  const found = new Set();
  CATEGORIES.forEach((c) => Object.keys(PHRASES[c]).forEach((d) => found.add(d)));
  const ordered = DIFF_ORDER.filter((d) => found.has(d));
  found.forEach((d) => { if (!ordered.includes(d)) ordered.push(d); });
  return ordered;
})();
const DIFF_DESC = {
  Kids: "For ages 8–11 — school, toys, and kid-world favorites",
  Easy: "Single common words — great for casual play",
  Medium: "Familiar short phrases — the classic experience",
  Hard: "Idioms & trickier terms — for seasoned players",
  Advanced: "Obscure & expert-level — bragging rights only",
};

/* Lifetime Player Rating always uses these standard weights, in every mode. */
const STD_WEIGHT = { Kids: 0.75, Easy: 1, Medium: 1.25, Hard: 1.5, Advanced: 2 };
/* High Stakes mode: match points per correct, and skip penalty after the free one. */
const HS_POINTS = { Kids: 1, Easy: 1, Medium: 2, Hard: 3, Advanced: 5 };
const HS_PENALTY = { Kids: 1, Easy: 1, Medium: 1, Hard: 2, Advanced: 3 };

const MIN_SECONDS = 30;
const MAX_SECONDS = 120;
const RATING_MIN_TURNS = 10;
const DUO_MIN_TURNS = 6;
const CLUTCH_WINDOW = 10; // seconds

const GAME_TYPES = [
  { id: "same", name: "Classic", desc: "Teams of two, one difficulty for everyone. The classic race against the clock." },
  { id: "handicap", name: "Handicap", desc: "Teams of two, each playing its own difficulty. Level the playing field." },
  { id: "highstakes", name: "High Stakes", desc: "Teams of two. Pick your difficulty every turn — harder words are worth more points." },
  { id: "squads", name: "Squads", desc: "Two big teams, 2–8 players each. One gives clues, the whole squad guesses, and the giver rotates every round." },
];
const SQUAD_MAX = 8;

/* ============================= PERSISTENCE ============================= */
const USED_KEY = "ctp_used_v1";
const SETTINGS_KEY = "ctp_settings_v4";
const OLD_SETTINGS_KEY = "ctp_settings_v3";
const ROSTER_KEY = "ctp_roster_v1";
const STATS_KEY = "ctp_stats_v1";
const HOWTO_KEY = "fm_howto_seen_v1";

const loadJSON = (key, fallback) => {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; }
  catch (e) { return fallback; }
};
const saveJSON = (key, val) => { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {} };

const loadUsed = () => {
  const obj = loadJSON(USED_KEY, {});
  const out = {};
  for (const k in obj) out[k] = new Set(obj[k]);
  return out;
};
const saveUsed = (used) => {
  const obj = {};
  for (const k in used) obj[k] = [...used[k]];
  saveJSON(USED_KEY, obj);
};

const newId = (prefix) => `${prefix}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;

const emptyPlayerStats = (name) => ({
  name,
  giverTurns: 0, giverCorrects: 0,
  guesserTurns: 0, guesserCorrects: 0,
  skips: 0, penaltyPoints: 0, clutch: 0,
  weightedPoints: 0, minutes: 0,
  gamesPlayed: 0, gamesWon: 0,
  currentStreak: 0, bestStreak: 0,
  bestTurn: null,
});
const emptyDuoStats = (names) => ({
  names,
  turns: 0, minutes: 0, weightedPoints: 0,
  gamesPlayed: 0, gamesWon: 0,
});
const duoKeyOf = (a, b) => [a, b].sort().join("|");

const makeTeam = () => ({
  players: [null, null],
  firstGiver: 0,
  score: 0,
  diff: "Medium",
  hsDiff: "Medium",
});
const makeSquad = (n) => ({ name: `Team ${n}`, players: [], firstGiver: 0, score: 0 });

/* ============================= SOUND ============================= */
function useSounds() {
  const ctxRef = useRef(null);
  const getCtx = () => {
    if (!ctxRef.current) {
      const AC = window.AudioContext || window.webkitAudioContext;
      ctxRef.current = new AC();
    }
    if (ctxRef.current.state === "suspended") ctxRef.current.resume();
    return ctxRef.current;
  };
  const tone = (freq, start, dur, type = "square", vol = 0.12) => {
    const ctx = getCtx();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, ctx.currentTime + start);
    g.gain.exponentialRampToValueAtTime(vol, ctx.currentTime + start + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + dur);
    o.connect(g); g.connect(ctx.destination);
    o.start(ctx.currentTime + start); o.stop(ctx.currentTime + start + dur + 0.05);
  };
  const speak = (text, rate = 1.3) => {
    try {
      if (!window.speechSynthesis) return false;
      const u = new SpeechSynthesisUtterance(text);
      u.rate = rate; u.pitch = 1.1; u.volume = 1;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
      return true;
    } catch (e) { return false; }
  };
  return {
    unlock: () => { try { getCtx(); if (window.speechSynthesis) { const u = new SpeechSynthesisUtterance(""); window.speechSynthesis.speak(u); } } catch (e) {} },
    correct: () => { try { tone(660, 0, 0.09, "square", 0.1); tone(990, 0.09, 0.14, "square", 0.1); } catch (e) {} },
    skip: () => { try { tone(220, 0, 0.16, "sawtooth", 0.09); } catch (e) {} },
    /* alternating tick / tock; louder & sharper in the final 10 seconds */
    tickTock: (high, urgent) => {
      try { tone(high ? 1680 : 1120, 0, 0.04, "square", urgent ? 0.14 : 0.08); } catch (e) {}
    },
    countBeep: (n) => {
      try {
        if (n === 3) tone(440, 0, 0.18, "square", 0.14);
        else if (n === 2) tone(554, 0, 0.18, "square", 0.14);
        else if (n === 1) tone(659, 0, 0.18, "square", 0.14);
        else { tone(880, 0, 0.35, "square", 0.16); tone(1108, 0, 0.35, "square", 0.1); }
      } catch (e) {}
    },
    countdownVoice: (n) => {
      const spoke = speak(String(n), 1.4);
      if (!spoke) { try { tone(1000, 0, 0.12, "square", 0.14); } catch (e) {} }
    },
    alarm: () => {
      try {
        for (let i = 0; i < 4; i++) {
          tone(415, i * 0.4, 0.3, "sawtooth", 0.24);
          tone(311, i * 0.4, 0.3, "square", 0.18);
        }
      } catch (e) {}
      speak("Time's up!", 1.1);
    },
  };
}

/* ============================= HELPERS ============================= */
const rand = (n) => Math.floor(Math.random() * n);
const poolKey = (cat, diff) => `${cat}‖${diff}`;
const fmtRate = (r) => (Math.round(r * 10) / 10).toFixed(1);
const teamLabel = (t) =>
  t.players[0] && t.players[1] ? `${t.players[0].name} & ${t.players[1].name}` : "Pick 2 players";

/* ============================= BRAND MARK ============================= */
/* The Fumble Mumble stopwatch-F: crown, zero marker, cyan ring, lime arc,
   tapered "!" stem as the F's spine, cyan arms. */
const Mark = ({ size = 120, marker = "#F3FAFF", ring = "#22D3EE", arc = "#A3E635", stem = "#A3E635", arms = "#22D3EE", label }) => (
  <svg width={size} height={size} viewBox="0 0 132 132"
    role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    <circle cx="66" cy="68" r="50" stroke={ring} strokeWidth="11" fill="none" />
    <circle cx="66" cy="68" r="50" stroke={arc} strokeWidth="11" fill="none"
      strokeLinecap="round" strokeDasharray="110 204" transform="rotate(-90 66 68)" />
    <circle cx="66" cy="18" r="7" fill={marker} />
    <rect x="56" y="1" width="20" height="8" rx="4" fill={ring} />
    <path d="M48 41 L56 41 Q60 41 59.7 45 L58.2 70 Q58 75 52 75 Q46 75 45.8 70 L44.3 45 Q44 41 48 41 Z" fill={stem} />
    <rect x="45.5" y="82" width="13" height="13" rx="4.5" fill={stem} />
    <path d="M65 41 L84 41 Q89 41 89 46 Q89 51 84 51 L65 52 Z" fill={arms} />
    <path d="M65 60 L77 60 Q82 60 82 64.5 Q82 69 77 69 L65 70 Z" fill={arms} />
  </svg>
);

/* ============================= APP ============================= */
export default function App() {
  /* ---------- persistent stores ---------- */
  const [roster, setRoster] = useState(() => loadJSON(ROSTER_KEY, { players: [] }));
  const [stats, setStats] = useState(() => loadJSON(STATS_KEY, { players: {}, duos: {}, recordBook: { bestTurn: null } }));
  useEffect(() => { saveJSON(ROSTER_KEY, roster); }, [roster]);
  useEffect(() => { saveJSON(STATS_KEY, stats); }, [stats]);

  /* ---------- settings (migrates from the previous version's key) ---------- */
  const saved = loadJSON(SETTINGS_KEY, null) || loadJSON(OLD_SETTINGS_KEY, null);
  const [screen, setScreen] = useState(() => {
    try { return localStorage.getItem(HOWTO_KEY) ? "title" : "howto"; } catch (e) { return "title"; }
  });
  const [teams, setTeams] = useState(() => {
    if (saved?.teams?.length >= 2) {
      return saved.teams.map((t) => ({
        ...makeTeam(),
        players: Array.isArray(t.players) ? t.players.slice(0, 2).map((p) => (p && p.id && p.name ? p : null)) : [null, null],
        firstGiver: t.firstGiver === 1 ? 1 : 0,
        diff: DIFFICULTIES.includes(t.diff) ? t.diff : "Medium",
        hsDiff: DIFFICULTIES.includes(t.hsDiff) ? t.hsDiff : "Medium",
      }));
    }
    return [makeTeam(), makeTeam()];
  });
  const [totalRounds, setTotalRounds] = useState(saved?.totalRounds ?? 4);
  const [turnSeconds, setTurnSeconds] = useState(() => {
    const s = saved?.turnSeconds ?? 60;
    return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, s));
  });
  const [difficulty, setDifficulty] = useState(
    DIFFICULTIES.includes(saved?.difficulty) ? saved.difficulty : "Medium"
  );
  const [diffMode, setDiffMode] = useState(
    ["same", "handicap", "highstakes", "squads"].includes(saved?.diffMode) ? saved.diffMode : "same"
  );
  const [squads, setSquads] = useState(() => {
    if (saved?.squads?.length === 2) {
      return saved.squads.map((s, i) => ({
        ...makeSquad(i + 1),
        name: typeof s.name === "string" && s.name.trim() ? s.name.slice(0, 16) : `Team ${i + 1}`,
        players: Array.isArray(s.players) ? s.players.filter((p) => p && p.id && p.name).slice(0, SQUAD_MAX) : [],
        firstGiver: Number.isInteger(s.firstGiver) ? s.firstGiver : 0,
      }));
    }
    return [makeSquad(1), makeSquad(2)];
  });
  const [tickOn, setTickOn] = useState(saved?.tickOn ?? true);

  /* ---------- game state ---------- */
  const [round, setRound] = useState(1);
  const [teamIdx, setTeamIdx] = useState(0);
  const [roundCategory, setRoundCategory] = useState(CATEGORIES[0]);
  const [usedCategories, setUsedCategories] = useState([]);
  const [usedPhrases, setUsedPhrases] = useState(loadUsed);
  const [phrase, setPhrase] = useState("");
  const [timeLeft, setTimeLeft] = useState(60);
  const [turnScore, setTurnScore] = useState(0);
  const [turnCounts, setTurnCounts] = useState({ correct: 0, skips: 0 });
  const [freeSkipUsed, setFreeSkipUsed] = useState(false);
  const [count, setCount] = useState(3);
  const [phraseKey, setPhraseKey] = useState(0);
  const [hintsLeft, setHintsLeft] = useState(HINTS_PER_TURN);
  const [hintShown, setHintShown] = useState(false);
  const [recycledNote, setRecycledNote] = useState(false);
  const [confirmAction, setConfirmAction] = useState(null); // "restart" | "end" | "resetstats" | {kind:"removeplayer",id,name}
  const [editScores, setEditScores] = useState(false);
  const [picker, setPicker] = useState(null);
  const [newName, setNewName] = useState("");
  const [lbTab, setLbTab] = useState("players");
  const [editingPlayer, setEditingPlayer] = useState(null); // { id, value }
  const [profile, setProfile] = useState(null); // { id, from } — player profile screen
  const sounds = useSounds();
  const timeLeftRef = useRef(60);
  const turnRecRef = useRef({ correct: 0, skips: 0, penalized: 0, clutch: 0 });
  const gameRef = useRef({ players: {}, committed: true });

  const activeDiff =
    diffMode === "handicap" ? (teams[teamIdx]?.diff || "Medium")
    : diffMode === "highstakes" ? (teams[teamIdx]?.hsDiff || "Medium")
    : difficulty;
  const ptsPer = diffMode === "highstakes" ? (HS_POINTS[activeDiff] || 1) : 1;
  const penPer = diffMode === "highstakes" ? (HS_PENALTY[activeDiff] || 1) : 1;

  const giverIdxOf = (team, r) => (team.firstGiver + (r - 1)) % 2;
  /* Squads mode plays on the `squads` pair; every other mode on duo `teams`. */
  const isSquads = diffMode === "squads";
  const gameTeams = isSquads ? squads : teams;
  const setGameTeams = isSquads ? setSquads : setTeams;
  const labelOf = (t) => (isSquads ? (t.name || "Team") : teamLabel(t));
  const giverOf = (team, r) => {
    if (!team) return null;
    if (!isSquads) return team.players[giverIdxOf(team, r)];
    if (team.players.length === 0) return null;
    return team.players[((team.firstGiver % team.players.length) + (r - 1)) % team.players.length];
  };
  const guesserOf = (team, r) => (isSquads ? null : team?.players[1 - giverIdxOf(team, r)]);
  const curTeam = gameTeams[teamIdx];
  const curGiver = giverOf(curTeam, round);
  const curGuesser = guesserOf(curTeam, round);

  useEffect(() => {
    saveJSON(SETTINGS_KEY, {
      teams: teams.map((t) => ({ players: t.players, firstGiver: t.firstGiver, diff: t.diff, hsDiff: t.hsDiff })),
      squads: squads.map((s) => ({ name: s.name, players: s.players, firstGiver: s.firstGiver })),
      totalRounds, turnSeconds, difficulty, diffMode, tickOn,
    });
  }, [teams, squads, totalRounds, turnSeconds, difficulty, diffMode, tickOn]);
  useEffect(() => { saveUsed(usedPhrases); }, [usedPhrases]);

  const totalPhraseCount = CATEGORIES.reduce(
    (a, c) => a + Object.values(PHRASES[c]).reduce((b, arr) => b + arr.length, 0), 0);
  const usedCount = Object.values(usedPhrases).reduce((a, s) => a + s.size, 0);

  /* ---------- phrase drawing ---------- */
  const drawPhrase = useCallback((category, diff, used) => {
    const bank = PHRASES[category][diff] || [];
    const key = poolKey(category, diff);
    let usedSet = used[key] || new Set();
    let available = bank.filter((p) => !usedSet.has(p));
    let recycled = false;
    if (available.length === 0) {
      usedSet = new Set();
      available = bank.slice();
      recycled = true;
    }
    const pick = available[rand(available.length)];
    const nextSet = new Set(usedSet); nextSet.add(pick);
    return { pick, nextUsed: { ...used, [key]: nextSet }, recycled };
  }, []);

  const nextPhrase = useCallback(() => {
    setUsedPhrases((prev) => {
      const { pick, nextUsed, recycled } = drawPhrase(roundCategory, activeDiff, prev);
      setPhrase(pick);
      setPhraseKey((k) => k + 1);
      setHintShown(false);
      if (recycled) setRecycledNote(true);
      return nextUsed;
    });
  }, [roundCategory, activeDiff, drawPhrase]);

  const pickRandomCategory = useCallback((exclude) => {
    let pool = CATEGORIES.filter((c) => !exclude.includes(c));
    if (pool.length === 0) pool = CATEGORIES.slice();
    return pool[rand(pool.length)];
  }, []);

  const canStart = isSquads
    ? squads.every((s) => s.players.length >= 2)
    : teams.length >= 2 && teams.every((t) => t.players[0] && t.players[1]);

  const beginGame = () => {
    if (!canStart) return;
    sounds.unlock();
    setTeams((t) => t.map((tm) => ({ ...tm, score: 0 })));
    setSquads((s) => s.map((sq) => ({ ...sq, score: 0 })));
    setRound(1); setTeamIdx(0);
    setEditScores(false); setConfirmAction(null);
    gameRef.current = { players: {}, committed: false };
    const cat = pickRandomCategory([]);
    setRoundCategory(cat); setUsedCategories([cat]);
    setScreen("preturn");
  };

  const endToTitle = () => {
    setEditScores(false); setConfirmAction(null);
    setRound(1); setTeamIdx(0);
    gameRef.current.committed = true; // abandoned games award no wins
    setScreen("title");
  };

  const dismissHowto = () => {
    try { localStorage.setItem(HOWTO_KEY, "1"); } catch (e) {}
    setScreen("title");
  };

  const shuffleCategory = () => {
    const cat = pickRandomCategory([...usedCategories.filter((c) => c !== roundCategory), roundCategory]);
    setUsedCategories((u) => [...u.filter((c) => c !== roundCategory), cat]);
    setRoundCategory(cat);
  };

  const chooseCategory = (cat) => {
    setUsedCategories((u) => [...u.filter((c) => c !== roundCategory), cat]);
    setRoundCategory(cat);
  };

  const startTurn = () => {
    sounds.unlock();
    setEditScores(false);
    setCount(3);
    setScreen("countdown");
  };

  /* ---------- 3-2-1 countdown with sound ---------- */
  useEffect(() => {
    if (screen !== "countdown") return;
    sounds.countBeep(count);
    if (count === 0) {
      const go = setTimeout(() => {
        setTurnScore(0); setTurnCounts({ correct: 0, skips: 0 }); setFreeSkipUsed(false);
        setHintsLeft(HINTS_PER_TURN); setHintShown(false);
        turnRecRef.current = { correct: 0, skips: 0, penalized: 0, clutch: 0, hints: 0 };
        setTimeLeft(turnSeconds);
        timeLeftRef.current = turnSeconds;
        setRecycledNote(false);
        setScreen("play");
      }, 600);
      return () => clearTimeout(go);
    }
    const t = setTimeout(() => setCount((c) => c - 1), 800);
    return () => clearTimeout(t);
  }, [screen, count]); // eslint-disable-line

  /* ---------- draw first phrase when play starts ---------- */
  useEffect(() => {
    if (screen === "play" && timeLeft === turnSeconds) nextPhrase();
  }, [screen]); // eslint-disable-line

  /* ---------- stats commit for one completed turn ---------- */
  const commitTurn = () => {
    const team = gameTeams[teamIdx];
    if (!team) return;
    const giver = giverOf(team, round);
    const guesser = guesserOf(team, round); // null in Squads — guessing credit is unattributable
    if (!giver || (!isSquads && !guesser)) return;
    const rec = turnRecRef.current;
    const w = STD_WEIGHT[activeDiff] || 1;
    const wPoints = rec.correct * w - rec.penalized;
    const minutes = turnSeconds / 60;
    const today = new Date().toISOString().slice(0, 10);

    const g = gameRef.current;
    [giver, guesser].filter(Boolean).forEach((p) => {
      if (!g.players[p.id]) g.players[p.id] = { name: p.name, weightedPoints: 0, minutes: 0, corrects: 0 };
      g.players[p.id].weightedPoints += wPoints;
      g.players[p.id].minutes += minutes;
      g.players[p.id].corrects += rec.correct;
    });

    setStats((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const touch = (p) => {
        if (p.guest) return null;
        if (!next.players[p.id]) next.players[p.id] = emptyPlayerStats(p.name);
        next.players[p.id].name = p.name;
        return next.players[p.id];
      };
      const partnerName = guesser ? guesser.name : labelOf(team);
      const sg = touch(giver);
      if (sg) {
        sg.giverTurns += 1; sg.giverCorrects += rec.correct;
        sg.skips += rec.skips; sg.penaltyPoints += rec.penalized;
        sg.hintsUsed = (sg.hintsUsed || 0) + (rec.hints || 0);
        sg.clutch += rec.clutch; sg.weightedPoints += wPoints; sg.minutes += minutes;
        if (!sg.bestTurn || rec.correct > sg.bestTurn.corrects)
          sg.bestTurn = { corrects: rec.correct, category: roundCategory, difficulty: activeDiff, partner: partnerName, role: "giver", date: today };
      }
      const su = guesser ? touch(guesser) : null;
      if (su) {
        su.guesserTurns += 1; su.guesserCorrects += rec.correct;
        su.skips += rec.skips; su.penaltyPoints += rec.penalized;
        su.clutch += rec.clutch; su.weightedPoints += wPoints; su.minutes += minutes;
        if (!su.bestTurn || rec.correct > su.bestTurn.corrects)
          su.bestTurn = { corrects: rec.correct, category: roundCategory, difficulty: activeDiff, partner: giver.name, role: "guesser", date: today };
      }
      if (guesser && !giver.guest && !guesser.guest) {
        const key = duoKeyOf(giver.id, guesser.id);
        if (!next.duos[key]) next.duos[key] = emptyDuoStats([giver.name, guesser.name].sort());
        const d = next.duos[key];
        d.turns += 1; d.minutes += minutes; d.weightedPoints += wPoints;
      }
      const modeName = isSquads ? "Squads" : diffMode === "highstakes" ? "High Stakes" : diffMode === "handicap" ? "Handicap" : "Classic";
      const stamp = {
        giver: giver.name, guesser: partnerName,
        category: roundCategory, difficulty: activeDiff, date: today, mode: modeName,
      };
      const rb = next.recordBook.bestTurn;
      if (!rb || rec.correct > rb.corrects) {
        next.recordBook.bestTurn = { corrects: rec.correct, ...stamp };
      }
      const turnPts = rec.correct * ptsPer - rec.penalized * penPer;
      const rp = next.recordBook.bestPointsTurn;
      if (turnPts > 0 && (!rp || turnPts > rp.points)) {
        next.recordBook.bestPointsTurn = { points: turnPts, ...stamp };
      }
      const rc = next.recordBook.bestClutchTurn;
      if (rec.clutch > 0 && (!rc || rec.clutch > rc.clutch)) {
        next.recordBook.bestClutchTurn = { clutch: rec.clutch, ...stamp };
      }
      return next;
    });
  };

  /* ---------- game timer ---------- */
  useEffect(() => {
    if (screen !== "play") return;
    const iv = setInterval(() => {
      setTimeLeft((t) => {
        const nt = t - 1;
        timeLeftRef.current = nt;
        /* spoken countdown only when the ticker is off — the frantic tick carries the warning otherwise */
        if (!tickOn && nt <= 5 && nt > 0) sounds.countdownVoice(nt);
        if (nt <= 0) {
          clearInterval(iv);
          haptic.heavy();
          sounds.alarm();
          commitTurn();
          setTimeout(() => setScreen("turnend"), 200);
          return 0;
        }
        return nt;
      });
    }, 1000);
    return () => clearInterval(iv);
  }, [screen]); // eslint-disable-line

  /* ---------- accelerating tick-tock, runs the whole turn when enabled ---------- */
  useEffect(() => {
    if (screen !== "play" || !tickOn) return;
    let stopped = false;
    let alt = false;
    let timer = null;
    const nextInterval = () => {
      const tl = Math.max(0, timeLeftRef.current);
      if (tl > 10) {
        const frac = (tl - 10) / Math.max(1, turnSeconds - 10);
        return 360 + 590 * frac;
      }
      return 90 + 25 * tl;
    };
    const loop = () => {
      if (stopped) return;
      sounds.tickTock(alt, timeLeftRef.current <= 10);
      alt = !alt;
      timer = setTimeout(loop, nextInterval());
    };
    timer = setTimeout(loop, 250);
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [screen, turnSeconds, tickOn]); // eslint-disable-line

  const currentHint = HINTS[`${roundCategory}‖${activeDiff}‖${phrase}`] || null;

  const handleHint = () => {
    if (!currentHint || hintsLeft <= 0 || hintShown) return;
    haptic.light();
    setHintShown(true);
    setHintsLeft((n) => n - 1);
    turnRecRef.current.hints = (turnRecRef.current.hints || 0) + 1;
  };

  const handleCorrect = () => {
    haptic.medium();
    sounds.correct();
    setTurnScore((s) => s + ptsPer);
    setTurnCounts((c) => ({ ...c, correct: c.correct + 1 }));
    turnRecRef.current.correct += 1;
    if (timeLeftRef.current <= CLUTCH_WINDOW) turnRecRef.current.clutch += 1;
    nextPhrase();
  };

  const handleSkip = () => {
    haptic.light();
    sounds.skip();
    if (freeSkipUsed) {
      setTurnScore((s) => s - penPer);
      turnRecRef.current.penalized += 1;
    }
    setFreeSkipUsed(true);
    setTurnCounts((c) => ({ ...c, skips: c.skips + 1 }));
    turnRecRef.current.skips += 1;
    nextPhrase();
  };

  /* ---------- advance after turn ---------- */
  const advance = () => {
    setEditScores(false);
    setGameTeams((prev) => prev.map((t, i) => (i === teamIdx ? { ...t, score: t.score + turnScore } : t)));
    const lastTeam = teamIdx === gameTeams.length - 1;
    if (!lastTeam) {
      setTeamIdx(teamIdx + 1);
      setScreen("preturn");
      return;
    }
    if (round === totalRounds) {
      setScreen("final");
      return;
    }
    const nextRound = round + 1;
    setRound(nextRound); setTeamIdx(0);
    const cat = pickRandomCategory(usedCategories);
    setRoundCategory(cat);
    setUsedCategories((u) => (u.length >= CATEGORIES.length ? [cat] : [...u, cat]));
    setScreen("preturn");
  };

  /* ---------- game-result commit on reaching final ---------- */
  useEffect(() => {
    if (screen !== "final" || gameRef.current.committed) return;
    gameRef.current.committed = true;
    const banked = gameTeams.map((t) => t.score);
    const top = Math.max(...banked);
    setStats((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      gameTeams.forEach((team, i) => {
        const members = team.players.filter(Boolean);
        if (members.length < 2) return;
        const win = banked[i] === top;
        members.forEach((p) => {
          if (p.guest) return;
          if (!next.players[p.id]) next.players[p.id] = emptyPlayerStats(p.name);
          const sp = next.players[p.id];
          sp.gamesPlayed += 1;
          if (win) {
            sp.gamesWon += 1;
            sp.currentStreak = (sp.currentStreak ?? 0) + 1;
            sp.bestStreak = Math.max(sp.bestStreak ?? 0, sp.currentStreak);
          } else {
            sp.currentStreak = 0;
          }
        });
        if (!isSquads && !members.some((p) => p.guest)) {
          const key = duoKeyOf(members[0].id, members[1].id);
          if (!next.duos[key]) next.duos[key] = emptyDuoStats([members[0].name, members[1].name].sort());
          next.duos[key].gamesPlayed += 1;
          if (win) next.duos[key].gamesWon += 1;
        }
      });
      const rg = next.recordBook?.bestGameScore;
      const winnersLabel = gameTeams.filter((t, i) => banked[i] === top && t.players.filter(Boolean).length >= 2).map(labelOf).join(" & ");
      if (winnersLabel && (!rg || top > rg.score)) {
        next.recordBook.bestGameScore = {
          score: top, team: winnersLabel,
          mode: isSquads ? "Squads" : diffMode === "highstakes" ? "High Stakes" : diffMode === "handicap" ? "Handicap" : "Classic",
          date: new Date().toISOString().slice(0, 10),
        };
      }
      return next;
    });
  }, [screen]); // eslint-disable-line

  const refreshPhrases = () => {
    setUsedPhrases({});
    setRecycledNote(false);
    try { localStorage.removeItem(USED_KEY); } catch (e) {}
  };

  const resetStats = () => {
    setStats({ players: {}, duos: {}, recordBook: { bestTurn: null } });
    setConfirmAction(null);
  };

  /* ---------- score editing (team score only; never touches stats) ---------- */
  const bumpScore = (i, delta) => {
    if (screen === "turnend" && i === teamIdx) setTurnScore((s) => s + delta);
    else setGameTeams((prev) => prev.map((t, j) => (j === i ? { ...t, score: t.score + delta } : t)));
  };
  const displayedScore = (t, i) => t.score + (screen === "turnend" && i === teamIdx ? turnScore : 0);

  /* ---------- roster & team management ---------- */
  const addRosterPlayer = (name) => {
    const clean = name.trim();
    if (!clean) return null;
    const p = { id: newId("p"), name: clean.slice(0, 18) };
    setRoster((r) => ({ players: [...r.players, p] }));
    return p;
  };
  const usedPlayerIds = new Set(gameTeams.flatMap((t) => t.players.filter(Boolean).map((p) => p.id)));
  const assignPlayer = (ti, slot, p) => {
    if (isSquads) {
      setSquads((prev) => prev.map((s, i) =>
        i === ti && s.players.length < SQUAD_MAX ? { ...s, players: [...s.players, p] } : s));
    } else {
      setTeams((prev) => prev.map((t, i) => {
        if (i !== ti) return t;
        const players = [...t.players]; players[slot] = p;
        return { ...t, players };
      }));
    }
    setPicker(null); setNewName("");
  };
  const removeSquadPlayer = (si, pi) =>
    setSquads((prev) => prev.map((s, i) =>
      i === si ? { ...s, players: s.players.filter((_, j) => j !== pi), firstGiver: 0 } : s));
  const setSquadName = (si, name) =>
    setSquads((prev) => prev.map((s, i) => (i === si ? { ...s, name: name.slice(0, 16) } : s)));
  const setSquadFirstGiver = (si, idx) =>
    setSquads((prev) => prev.map((s, i) => (i === si ? { ...s, firstGiver: idx } : s)));
  const setFirstGiver = (ti, idx) =>
    setTeams((prev) => prev.map((t, i) => (i === ti ? { ...t, firstGiver: idx } : t)));
  /* rename a roster player everywhere: roster, team slots, lifetime stats, duo labels, records */
  const renamePlayer = (id, raw) => {
    const name = raw.trim().slice(0, 18);
    const old = roster.players.find((p) => p.id === id)?.name;
    if (!name || !old || name === old) { setEditingPlayer(null); return; }
    setRoster((r) => ({ players: r.players.map((p) => (p.id === id ? { ...p, name } : p)) }));
    setTeams((ts) => ts.map((t) => ({ ...t, players: t.players.map((p) => (p && p.id === id ? { ...p, name } : p)) })));
    setSquads((ss) => ss.map((s) => ({ ...s, players: s.players.map((p) => (p.id === id ? { ...p, name } : p)) })));
    setStats((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      if (next.players[id]) next.players[id].name = name;
      for (const key in next.duos) {
        if (key.split("|").includes(id)) {
          next.duos[key].names = next.duos[key].names.map((n) => (n === old ? name : n)).sort();
        }
      }
      for (const pid in next.players) {
        const bt = next.players[pid].bestTurn;
        if (bt && bt.partner === old) bt.partner = name;
      }
      const rb = next.recordBook.bestTurn;
      if (rb) {
        if (rb.giver === old) rb.giver = name;
        if (rb.guesser === old) rb.guesser = name;
      }
      return next;
    });
    setEditingPlayer(null);
  };
  /* remove a roster player: roster entry, team slots, lifetime stats and duos */
  const removePlayer = (id) => {
    setRoster((r) => ({ players: r.players.filter((p) => p.id !== id) }));
    setTeams((ts) => ts.map((t) => ({ ...t, players: t.players.map((p) => (p && p.id === id ? null : p)) })));
    setSquads((ss) => ss.map((s) => ({ ...s, players: s.players.filter((p) => p.id !== id), firstGiver: 0 })));
    setStats((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      delete next.players[id];
      for (const key of Object.keys(next.duos)) {
        if (key.split("|").includes(id)) delete next.duos[key];
      }
      return next;
    });
    setConfirmAction(null);
  };
  const setTeamDiff = (i, diff) => setTeams((t) => t.map((tm, j) => (j === i ? { ...tm, diff } : tm)));
  const setTeamHsDiff = (i, diff) => setTeams((t) => t.map((tm, j) => (j === i ? { ...tm, hsDiff: diff } : tm)));
  const addTeam = () => setTeams((t) => (t.length < 6 ? [...t, makeTeam()] : t));
  const removeTeam = (i) => setTeams((t) => (t.length > 2 ? t.filter((_, j) => j !== i) : t));

  /* ---------- leaderboard derived data ---------- */
  const playerRows = Object.entries(stats.players).map(([id, p]) => {
    const turns = p.giverTurns + p.guesserTurns;
    const rating = p.minutes > 0 ? p.weightedPoints / p.minutes : 0;
    const winPct = p.gamesPlayed > 0 ? Math.round((p.gamesWon / p.gamesPlayed) * 100) : 0;
    return { id, ...p, turns, rating, winPct, qualified: turns >= RATING_MIN_TURNS };
  });
  const rankedPlayers = [
    ...playerRows.filter((p) => p.qualified).sort((a, b) => b.rating - a.rating),
    ...playerRows.filter((p) => !p.qualified).sort((a, b) => b.turns - a.turns),
  ];
  const duoRows = Object.values(stats.duos).map((d) => ({
    ...d,
    rating: d.minutes > 0 ? d.weightedPoints / d.minutes : 0,
    qualified: d.turns >= DUO_MIN_TURNS,
  }));
  const rankedDuos = [
    ...duoRows.filter((d) => d.qualified).sort((a, b) => b.rating - a.rating),
    ...duoRows.filter((d) => !d.qualified).sort((a, b) => b.turns - a.turns),
  ];
  const shameRows = [...playerRows].sort((a, b) => b.skips - a.skips || b.penaltyPoints - a.penaltyPoints);

  const mvp = (() => {
    const entries = Object.values(gameRef.current.players).filter((p) => p.minutes > 0);
    if (entries.length === 0) return null;
    return entries.reduce((best, p) =>
      p.weightedPoints / p.minutes > best.weightedPoints / best.minutes ? p : best);
  })();

  /* ============================= STYLES ============================= */
  const css = `
    * { box-sizing: border-box; margin: 0; padding: 0; -webkit-tap-highlight-color: transparent; }
    body { background: #061728; }
    .fm-root {
      min-height: 100vh; min-height: 100dvh; width: 100%;
      background: radial-gradient(1200px 800px at 50% -10%, #14406B 0%, #0A2540 45%, #061728 100%);
      color: #F3FAFF; font-family: 'Archivo', system-ui, sans-serif;
      display: flex; flex-direction: column; align-items: center;
      padding: calc(20px + env(safe-area-inset-top, 0px)) calc(16px + env(safe-area-inset-right, 0px)) calc(40px + env(safe-area-inset-bottom, 0px)) calc(16px + env(safe-area-inset-left, 0px));
      position: relative; overflow-x: hidden;
    }
    .fm-logo { font-family: 'Bungee', cursive; font-size: clamp(26px, 6vw, 40px); letter-spacing: 1px;
      line-height: 1.08; text-align: center; }
    .fm-logo .l1 { color: #F3FAFF; display: block; }
    .fm-logo .l2 { color: #22D3EE; display: block; }
    .panel { width: 100%; max-width: 480px; background: rgba(243,250,255,0.05);
      border: 1px solid rgba(243,250,255,0.1); border-radius: 20px; padding: 20px; margin-top: 18px;
      backdrop-filter: blur(6px); }
    .label { font-size: 11px; font-weight: 700; letter-spacing: 1.6px; text-transform: uppercase; color: #8FB8D9; margin-bottom: 10px; }
    .label-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
    .label-row .label { margin-bottom: 0; }
    .pencil-btn { background: rgba(243,250,255,0.08); border: 1px solid rgba(243,250,255,0.16); color: #D8ECFA;
      border-radius: 10px; padding: 6px 12px; font-size: 13px; font-weight: 700; cursor: pointer; font-family: inherit; }
    .pencil-btn.active { background: #A3E635; border-color: #A3E635; color: #0A2540; }
    .team-block { border: 1px solid rgba(243,250,255,0.1); border-radius: 14px; padding: 12px; margin-bottom: 12px; position: relative; }
    .team-title { font-size: 12px; font-weight: 900; color: #8FB8D9; letter-spacing: 1px; margin-bottom: 8px; }
    .slot-row { display: flex; gap: 8px; }
    .player-slot { flex: 1; background: rgba(0,0,0,0.3); border: 1px dashed rgba(243,250,255,0.25); color: #BFDDF2;
      border-radius: 12px; padding: 13px 10px; font-size: 14px; font-weight: 700; cursor: pointer; font-family: inherit;
      min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .player-slot.filled { border-style: solid; border-color: rgba(243,250,255,0.18); color: #fff; }
    .player-slot .guest-tag { font-size: 10px; color: #A3E635; font-weight: 900; margin-left: 5px; }
    .remove-team { position: absolute; top: 8px; right: 8px; background: rgba(243,250,255,0.08);
      border: 1px solid rgba(243,250,255,0.14); color: #BFDDF2; border-radius: 10px; width: 30px; height: 30px;
      font-size: 15px; cursor: pointer; }
    .ghost-btn { background: transparent; border: 1px dashed rgba(243,250,255,0.3); color: #BFDDF2;
      border-radius: 12px; padding: 11px; width: 100%; font-size: 14px; font-weight: 700; cursor: pointer; font-family: inherit; }
    .rounds-row { display: flex; align-items: center; justify-content: center; gap: 18px; }
    .round-num { font-family: 'Bungee'; font-size: 44px; color: #A3E635; min-width: 70px; text-align: center; }
    .round-unit { font-size: 13px; color: #8FB8D9; font-weight: 700; display:block; text-align:center; margin-top:-4px; }
    .stepper { background: rgba(243,250,255,0.08); border: 1px solid rgba(243,250,255,0.16); color: #fff;
      border-radius: 50%; width: 52px; height: 52px; font-size: 26px; cursor: pointer; font-weight: 700; }
    .stepper:disabled { opacity: .3; cursor: default; }
    .diff-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .diff-opt { background: rgba(243,250,255,0.06); border: 2px solid rgba(243,250,255,0.12); color: #D8ECFA;
      border-radius: 14px; padding: 14px 8px; font-size: 15px; font-weight: 900; cursor: pointer; font-family: 'Bungee', cursive; letter-spacing:.5px; }
    .diff-opt.d-Kids.active { background: #9333EA; border-color: #C084FC; color: #fff; }
    .diff-opt.d-Easy.active { background: #17B368; border-color: #35E08A; color: #fff; }
    .diff-opt.d-Medium.active { background: #0E9DB8; border-color: #22D3EE; color: #fff; }
    .diff-opt.d-Hard.active { background: #E08A17; border-color: #FFC43D; color: #fff; }
    .diff-opt.d-Advanced.active { background: #E0356B; border-color: #FF5D8F; color: #fff; }
    .diff-desc { font-size: 12px; color: #8FB8D9; text-align: center; margin-top: 10px; min-height: 16px; }
    .hc-team { margin-bottom: 12px; }
    .hc-name { font-size: 14px; font-weight: 900; color: #fff; margin-bottom: 6px; }
    .hc-opts { display: grid; grid-template-columns: repeat(5, 1fr); gap: 5px; }
    .hc-opt { background: rgba(243,250,255,0.06); border: 2px solid rgba(243,250,255,0.12); color: #D8ECFA;
      border-radius: 10px; padding: 8px 1px; font-size: 10px; font-weight: 900; cursor: pointer; font-family: inherit; }
    .hc-opt.d-Kids.sel { background: #9333EA; border-color: #C084FC; color: #fff; }
    .hc-opt.d-Easy.sel { background: #17B368; border-color: #35E08A; color: #fff; }
    .hc-opt.d-Medium.sel { background: #0E9DB8; border-color: #22D3EE; color: #fff; }
    .hc-opt.d-Hard.sel { background: #E08A17; border-color: #FFC43D; color: #fff; }
    .hc-opt.d-Advanced.sel { background: #E0356B; border-color: #FF5D8F; color: #fff; }
    .hs-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 4px; }
    .hs-opt { background: rgba(243,250,255,0.06); border: 2px solid rgba(243,250,255,0.12); color: #D8ECFA;
      border-radius: 14px; padding: 12px 8px; cursor: pointer; font-family: inherit; text-align: center; }
    .hs-opt .hs-name { font-family: 'Bungee'; font-size: 14px; }
    .hs-opt .hs-pts { font-size: 11px; font-weight: 700; opacity: .85; margin-top: 3px; }
    .hs-opt.d-Kids.sel { background: #9333EA; border-color: #C084FC; color: #fff; }
    .hs-opt.d-Easy.sel { background: #17B368; border-color: #35E08A; color: #fff; }
    .hs-opt.d-Medium.sel { background: #0E9DB8; border-color: #22D3EE; color: #fff; }
    .hs-opt.d-Hard.sel { background: #E08A17; border-color: #FFC43D; color: #fff; }
    .hs-opt.d-Advanced.sel { background: #E0356B; border-color: #FF5D8F; color: #fff; }
    .big-btn { width: 100%; max-width: 480px; margin-top: 20px; border: none; border-radius: 18px; padding: 18px;
      font-family: 'Bungee'; font-size: 20px; letter-spacing: 1px; cursor: pointer;
      background: linear-gradient(180deg, #B6F24E, #8FD321); color: #0A2540;
      box-shadow: 0 6px 0 #4D7C0F, 0 12px 24px rgba(0,0,0,.4); transition: transform .08s; }
    .big-btn:active { transform: translateY(4px); box-shadow: 0 2px 0 #4D7C0F; }
    .big-btn:disabled { opacity: .45; cursor: default; box-shadow: 0 6px 0 #3f5523; }
    .secondary-btn { width: 100%; max-width: 480px; margin-top: 12px; border: 1px solid rgba(243,250,255,0.25);
      border-radius: 18px; padding: 14px; font-family: 'Bungee'; font-size: 15px; letter-spacing: 1px; cursor: pointer;
      background: rgba(243,250,255,0.06); color: #D8ECFA; }
    .small-note { font-size: 12px; color: #7FA6C6; margin-top: 14px; text-align: center; line-height: 1.5; }
    .warn-note { color: #FFC43D; }
    .link-btn { background: none; border: none; color: #8FB8D9; text-decoration: underline; cursor: pointer; font-size: 12px; font-family: inherit; }
    .eyebrow { font-size: 12px; font-weight: 700; letter-spacing: 2px; text-transform: uppercase; color: #8FB8D9; text-align: center; }
    .up-next { font-family: 'Bungee'; font-size: clamp(24px, 6.5vw, 38px); text-align: center; color: #fff; margin-top: 6px; text-shadow: 0 4px 16px rgba(0,0,0,.4); }
    .cat-chip { display: inline-block; background: linear-gradient(180deg, #22D3EE, #0E9DB8); border-radius: 999px;
      padding: 10px 22px; font-weight: 900; font-size: 17px; color: #06283D; box-shadow: 0 4px 0 #0A5B6E; }
    .diff-chip { display: inline-block; background: rgba(243,250,255,0.1); border: 1px solid rgba(243,250,255,0.2);
      border-radius: 999px; padding: 6px 14px; font-weight: 700; font-size: 12px; color: #D8ECFA; margin-left: 8px; }
    .role-line { margin-top: 14px; font-size: 16px; font-weight: 900; color: #fff; text-align: center; }
    .role-line .vs { color: #8FB8D9; font-weight: 700; font-size: 13px; }
    .giver-pick { display: flex; gap: 10px; margin-top: 10px; }
    .giver-btn { flex: 1; background: rgba(243,250,255,0.06); border: 2px solid rgba(243,250,255,0.14); color: #D8ECFA;
      border-radius: 14px; padding: 13px 8px; font-size: 14px; font-weight: 900; cursor: pointer; font-family: inherit;
      min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .giver-btn.sel { background: #A3E635; border-color: #A3E635; color: #0A2540; }
    .mini-diff { font-size: 10px; font-weight: 900; letter-spacing: .5px; border-radius: 6px; padding: 2px 7px; margin-left: 8px; vertical-align: middle; }
    .mini-diff.d-Kids { background: rgba(192,132,252,.2); color: #C084FC; }
    .mini-diff.d-Easy { background: rgba(53,224,138,.18); color: #35E08A; }
    .mini-diff.d-Medium { background: rgba(34,211,238,.18); color: #22D3EE; }
    .mini-diff.d-Hard { background: rgba(255,196,61,.18); color: #FFC43D; }
    .mini-diff.d-Advanced { background: rgba(255,93,143,.18); color: #FF5D8F; }
    .cat-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 12px; }
    .cat-opt { background: rgba(243,250,255,0.06); border: 1px solid rgba(243,250,255,0.12); color: #D8ECFA;
      border-radius: 12px; padding: 10px 8px; font-size: 12.5px; font-weight: 700; cursor: pointer; font-family: inherit; }
    .cat-opt.active { background: #0E9DB8; border-color: #22D3EE; color: #fff; }
    /* ---- play screen ---- */
    .hud-names { width: 100%; max-width: 520px; display: flex; justify-content: space-between; align-items: center;
      font-weight: 700; font-size: 14px; color: #BFDDF2; gap: 10px; }
    .hud-names .who { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 15px; color: #F3FAFF; }
    .hud-names .meta { flex-shrink: 0; font-size: 12.5px; color: #8FB8D9; }
    .score-banner { width: 100%; max-width: 520px; margin-top: 10px; display: flex; justify-content: center; }
    .score-banner .inner { background: rgba(163,230,53,0.12); border: 1.5px solid rgba(163,230,53,0.45);
      border-radius: 999px; padding: 7px 28px; font-family: 'Bungee'; font-size: 24px; color: #A3E635; }
    .timer-wrap { position: relative; width: min(54vw, 205px); height: min(54vw, 205px); margin: 10px auto 6px; }
    .timer-num { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
      font-family: 'Bungee'; font-size: clamp(46px, 13vw, 66px); }
    .phrase-card { width: 100%; max-width: 520px; min-height: 150px; background: #fff; color: #0A2540;
      border-radius: 22px; display: flex; align-items: center; justify-content: center; text-align: center;
      padding: 26px 22px; font-weight: 900; font-size: clamp(30px, 9vw, 48px); line-height: 1.15;
      box-shadow: 0 10px 0 rgba(0,0,0,.25), 0 20px 40px rgba(0,0,0,.35); animation: pop .18s ease; }
    @keyframes pop { from { transform: scale(.94); opacity: .4; } to { transform: scale(1); opacity: 1; } }
    @media (prefers-reduced-motion: reduce) { .phrase-card, .countdown-big { animation: none; } }
    .hint-zone { min-height: 44px; width: 100%; max-width: 520px; display: flex;
      align-items: center; justify-content: center; margin: 2px 0 6px; }
    .hint-btn { background: rgba(34,211,238,0.12); border: 2px solid #22D3EE; color: #22D3EE;
      font-family: 'Bungee', cursive; font-size: 14px; padding: 8px 18px; border-radius: 999px;
      cursor: pointer; letter-spacing: 1px; }
    .hint-btn .hint-count { font-family: 'Archivo', sans-serif; font-weight: 700; font-size: 12px;
      opacity: 0.8; margin-left: 6px; text-transform: lowercase; }
    .hint-text { color: #F3FAFF; background: rgba(34,211,238,0.14); border-left: 3px solid #22D3EE;
      padding: 8px 14px; border-radius: 10px; font-size: 15px; font-weight: 500; line-height: 1.35;
      text-align: left; }
    .hint-spent { color: #F3FAFF; opacity: 0.4; font-size: 13px; font-weight: 700; }
    .action-row { display: flex; gap: 12px; width: 100%; max-width: 520px; margin-top: 18px; }
    .act-btn { flex: 1; border: none; border-radius: 18px; padding: 18px 10px; font-family: 'Bungee'; font-size: 19px;
      cursor: pointer; color: #fff; transition: transform .06s; }
    .act-btn:active { transform: translateY(3px); }
    .skip-btn { background: linear-gradient(180deg, #FF5D8F, #E0356B); box-shadow: 0 5px 0 #A01C48; }
    .got-btn { background: linear-gradient(180deg, #B6F24E, #8FD321); box-shadow: 0 5px 0 #4D7C0F; color: #0A2540; }
    .act-sub { display: block; font-family: 'Archivo'; font-weight: 900; font-size: 16px; margin-top: 5px; letter-spacing: .5px; }
    .skip-btn .act-sub { color: #FFE2EC; }
    .got-btn .act-sub { color: #23420B; }
    /* ---- scoreboard ---- */
    .score-row { display: flex; justify-content: space-between; align-items: center; padding: 13px 4px;
      border-bottom: 1px solid rgba(243,250,255,0.08); font-size: 16px; font-weight: 700; gap: 10px; }
    .score-row:last-child { border-bottom: none; }
    .score-row .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .score-val { font-family: 'Bungee'; font-size: 22px; color: #A3E635; }
    .edit-ctrl { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
    .mini-step { background: rgba(243,250,255,0.1); border: 1px solid rgba(243,250,255,0.2); color: #fff;
      border-radius: 50%; width: 38px; height: 38px; font-size: 20px; font-weight: 900; cursor: pointer; }
    .edit-val { font-family: 'Bungee'; font-size: 22px; color: #A3E635; min-width: 44px; text-align: center; }
    .leader { color: #22D3EE; font-size: 11px; font-weight: 900; letter-spacing: 1px; margin-left: 8px; }
    .countdown-big { font-family: 'Bungee'; font-size: 110px; color: #A3E635; text-shadow: 0 8px 0 #4D7C0F, 0 16px 40px rgba(0,0,0,.5); animation: pop .3s ease; }
    .winner-name { font-family: 'Bungee'; font-size: clamp(28px, 7.5vw, 46px); color: #A3E635; text-align: center; text-shadow: 0 4px 0 #4D7C0F, 0 10px 26px rgba(0,0,0,.5); }
    .confetti { position: absolute; top: -10px; font-size: 22px; animation: fall linear forwards; }
    @keyframes fall { to { transform: translateY(110vh) rotate(720deg); opacity: .8; } }
    .game-footer { display: flex; gap: 22px; justify-content: center; margin-top: 26px; }
    .footer-btn { background: none; border: none; color: #6E95B5; font-size: 13px; font-weight: 700;
      cursor: pointer; font-family: inherit; padding: 8px 10px; }
    .footer-btn:active { color: #BFDDF2; }
    .confirm-overlay { position: fixed; inset: 0; background: rgba(4,14,26,0.8); display: flex;
      align-items: center; justify-content: center; z-index: 50; padding: 24px; }
    .confirm-box { background: #10324F; border: 1px solid rgba(243,250,255,0.18); border-radius: 20px;
      padding: 26px 22px; width: 100%; max-width: 380px; text-align: center; box-shadow: 0 20px 60px rgba(0,0,0,.6);
      max-height: 80vh; overflow-y: auto; }
    .confirm-title { font-family: 'Bungee'; font-size: 20px; color: #A3E635; margin-bottom: 8px; }
    .confirm-text { font-size: 14px; color: #D8ECFA; line-height: 1.5; margin-bottom: 20px; }
    .confirm-row { display: flex; gap: 10px; }
    .confirm-btn { flex: 1; border: none; border-radius: 14px; padding: 14px 8px; font-family: 'Bungee';
      font-size: 14px; cursor: pointer; }
    .confirm-cancel { background: rgba(243,250,255,0.1); color: #D8ECFA; border: 1px solid rgba(243,250,255,0.2); }
    .confirm-go { background: linear-gradient(180deg, #FF5D8F, #E0356B); color: #fff; box-shadow: 0 4px 0 #A01C48; }
    .pick-list { text-align: left; max-height: 44vh; overflow-y: auto; margin-bottom: 14px; }
    .pick-item { display: block; width: 100%; background: rgba(243,250,255,0.06); border: 1px solid rgba(243,250,255,0.14);
      color: #fff; border-radius: 12px; padding: 12px 14px; font-size: 15px; font-weight: 700; cursor: pointer;
      font-family: inherit; margin-bottom: 7px; text-align: left; }
    .pick-item .tag { float: right; font-size: 11px; color: #8FB8D9; font-weight: 700; }
    .new-row { display: flex; gap: 8px; margin-bottom: 8px; }
    .new-input { flex: 1; background: rgba(0,0,0,0.3); border: 1px solid rgba(243,250,255,0.18); color: #fff;
      border-radius: 12px; padding: 12px 14px; font-size: 16px; font-family: inherit; font-weight: 700; outline: none; min-width: 0; }
    .new-input:focus { border-color: #A3E635; }
    .add-btn { background: #A3E635; border: none; color: #0A2540; border-radius: 12px; padding: 0 16px;
      font-weight: 900; font-size: 14px; cursor: pointer; font-family: inherit; }
    .chip-wrap { display: flex; flex-wrap: wrap; gap: 7px; }
    .chip { display: inline-flex; align-items: center; gap: 7px; background: rgba(243,250,255,0.08);
      border: 1px solid rgba(243,250,255,0.16); border-radius: 999px; padding: 6px 8px 6px 13px;
      font-size: 13.5px; font-weight: 700; color: #fff; }
    .chip-x { background: rgba(243,250,255,0.12); border: none; color: #D8ECFA; width: 22px; height: 22px;
      border-radius: 50%; font-size: 13px; cursor: pointer; line-height: 1; flex-shrink: 0; }
    .lb-tabs { display: flex; gap: 6px; width: 100%; max-width: 480px; margin-top: 16px; }
    .lb-tab { flex: 1; background: rgba(243,250,255,0.06); border: 1px solid rgba(243,250,255,0.12); color: #BFDDF2;
      border-radius: 12px; padding: 10px 4px; font-size: 11.5px; font-weight: 900; cursor: pointer; font-family: inherit; }
    .lb-tab.active { background: #A3E635; border-color: #A3E635; color: #0A2540; }
    .lb-row { padding: 12px 4px; border-bottom: 1px solid rgba(243,250,255,0.08); }
    .lb-row:last-child { border-bottom: none; }
    .lb-top { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
    .lb-name { font-size: 16px; font-weight: 900; color: #fff; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .lb-name-btn { background: none; border: none; font-family: inherit; font-size: 16px; font-weight: 900; color: #fff;
      cursor: pointer; padding: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
    .lb-name-btn .chev { color: #8FB8D9; font-weight: 700; margin-left: 6px; font-size: 13px; }
    .stat-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .stat-tile { background: rgba(243,250,255,0.05); border: 1px solid rgba(243,250,255,0.1); border-radius: 14px;
      padding: 12px; text-align: center; }
    .stat-big { font-family: 'Bungee'; font-size: 21px; color: #A3E635; }
    .stat-lab { font-size: 10.5px; font-weight: 700; letter-spacing: 1px; text-transform: uppercase; color: #8FB8D9; margin-top: 3px; }
    .lb-rank { color: #A3E635; font-family: 'Bungee'; margin-right: 8px; font-size: 14px; }
    .lb-rating { font-family: 'Bungee'; font-size: 20px; color: #A3E635; flex-shrink: 0; }
    .lb-rating.unranked { color: #6E95B5; font-size: 12px; font-family: 'Archivo'; font-weight: 700; }
    .lb-sub { font-size: 12px; color: #8FB8D9; font-weight: 700; margin-top: 4px; line-height: 1.5; }
    .mvp-card { width: 100%; max-width: 480px; margin-top: 16px; background: linear-gradient(180deg, rgba(163,230,53,.16), rgba(163,230,53,.05));
      border: 1px solid rgba(163,230,53,.45); border-radius: 18px; padding: 16px; text-align: center; }
    .mvp-title { font-size: 11px; font-weight: 900; letter-spacing: 2px; color: #A3E635; }
    .mvp-name { font-family: 'Bungee'; font-size: 24px; color: #fff; margin-top: 4px; }
    .mvp-sub { font-size: 12px; color: #D8ECFA; font-weight: 700; margin-top: 3px; }
    /* ---- title & wizard ---- */
    .title-wrap { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
      width: 100%; max-width: 480px; min-height: 70vh; gap: 0; }
    .title-tag { font-size: 14px; font-weight: 700; color: #8FB8D9; margin-top: 10px; text-align: center; }
    .step-dots { display: flex; gap: 8px; justify-content: center; margin-top: 14px; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: rgba(243,250,255,0.2); }
    .dot.on { background: #A3E635; }
    .wiz-head { display: flex; align-items: center; width: 100%; max-width: 480px; margin-top: 6px; gap: 10px; }
    .back-btn { background: rgba(243,250,255,0.08); border: 1px solid rgba(243,250,255,0.16); color: #D8ECFA;
      border-radius: 12px; padding: 8px 14px; font-size: 14px; font-weight: 900; cursor: pointer; font-family: inherit; flex-shrink: 0; }
    .wiz-title { font-family: 'Bungee'; font-size: 20px; color: #F3FAFF; }
    .type-card { width: 100%; background: rgba(243,250,255,0.05); border: 2px solid rgba(243,250,255,0.12);
      border-radius: 18px; padding: 18px; margin-top: 12px; cursor: pointer; text-align: left; font-family: inherit; }
    .type-card.sel { border-color: #A3E635; background: rgba(163,230,53,0.08); }
    .type-card .t-name { font-family: 'Bungee'; font-size: 18px; color: #F3FAFF; }
    .type-card.sel .t-name { color: #A3E635; }
    .type-card .t-desc { font-size: 13px; font-weight: 600; color: #BFDDF2; margin-top: 6px; line-height: 1.45; }
    .howto-card { width: 100%; max-width: 480px; background: rgba(243,250,255,0.05); border: 1px solid rgba(243,250,255,0.12);
      border-radius: 18px; padding: 18px; margin-top: 14px; display: flex; gap: 14px; align-items: flex-start; }
    .howto-emoji { font-size: 28px; line-height: 1; }
    .howto-card .h-title { font-weight: 900; font-size: 15px; color: #F3FAFF; margin-bottom: 4px; }
    .howto-card .h-text { font-size: 13.5px; font-weight: 600; color: #BFDDF2; line-height: 1.5; }
    .toggle-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    .toggle-text { font-size: 14px; font-weight: 700; color: #F3FAFF; }
    .toggle-sub { font-size: 12px; color: #8FB8D9; font-weight: 600; margin-top: 3px; line-height: 1.4; }
    .toggle { width: 58px; height: 32px; border-radius: 999px; border: none; cursor: pointer; position: relative; flex-shrink: 0;
      background: rgba(243,250,255,0.15); transition: background .15s; }
    .toggle.on { background: #A3E635; }
    .toggle .knob { position: absolute; top: 3px; left: 3px; width: 26px; height: 26px; border-radius: 50%;
      background: #fff; transition: left .15s; }
    .toggle.on .knob { left: 29px; }
  `;

  /* ============================= RENDER ============================= */
  const timerPct = timeLeft / turnSeconds;
  const ringColor = timerPct > 0.34 ? "#A3E635" : timeLeft > 10 ? "#FFC43D" : "#FF5D8F";
  const R = 100, C = 2 * Math.PI * R;

  const effScores = gameTeams.map((t, i) => displayedScore(t, i));
  const sortedTeams = gameTeams.map((t, i) => ({ ...t, i, eff: effScores[i] })).sort((a, b) => b.eff - a.eff);
  const topScore = sortedTeams[0]?.eff ?? 0;
  const winners = sortedTeams.filter((t) => t.eff === topScore);

  const StepDots = ({ step }) => (
    <div className="step-dots">
      {[0, 1, 2].map((i) => <span key={i} className={"dot" + (i === step ? " on" : "")} />)}
    </div>
  );

  const Scoreboard = ({ label, showMic, showDiffs }) => (
    <div className="panel">
      <div className="label-row">
        <div className="label">{label}</div>
        <button className={"pencil-btn" + (editScores ? " active" : "")}
          onClick={() => setEditScores((e) => !e)}
          aria-label={editScores ? "Done editing scores" : "Edit scores"}>
          {editScores ? "✓ Done" : "✏️ Edit"}
        </button>
      </div>
      {gameTeams.map((t, i) => (
        <div className="score-row" key={i}>
          <span className="name">
            {labelOf(t)}{showMic && i === teamIdx ? "  🎤" : ""}
            {showDiffs && diffMode === "handicap" && <span className={`mini-diff d-${t.diff}`}>{t.diff.toUpperCase()}</span>}
          </span>
          {editScores ? (
            <span className="edit-ctrl">
              <button className="mini-step" onClick={() => bumpScore(i, -1)} aria-label="Minus one">−</button>
              <span className="edit-val">{displayedScore(t, i)}</span>
              <button className="mini-step" onClick={() => bumpScore(i, 1)} aria-label="Plus one">+</button>
            </span>
          ) : (
            <span className="score-val">{displayedScore(t, i)}</span>
          )}
        </div>
      ))}
      {editScores && <div className="small-note" style={{ marginTop: 8 }}>Score fixes only change the match score — personal stats always come from actual button presses.</div>}
    </div>
  );

  const GameFooter = () => (
    <div className="game-footer">
      <button className="footer-btn" onClick={() => setConfirmAction("restart")}>↻ Restart game</button>
      <button className="footer-btn" onClick={() => setConfirmAction("end")}>✕ End game</button>
    </div>
  );

  const availableRoster = roster.players.filter((p) => !usedPlayerIds.has(p.id));

  return (
    <div className="fm-root">
      <style>{css}</style>

      {/* ================= CONFIRM DIALOG ================= */}
      {confirmAction && (() => {
        const ca = typeof confirmAction === "string" ? { kind: confirmAction } : confirmAction;
        const copy = {
          restart: ["Restart game?", "Scores reset to zero and the game starts over at Round 1 with the same teams and settings.", "Restart", beginGame],
          end: ["End game?", "The game ends and you'll go back to the title screen. Turn stats already played are kept, but no game win is awarded.", "End game", endToTitle],
          resetstats: ["Reset all stats?", "Every leaderboard, record, and lifetime stat is permanently erased. The player roster is kept. This cannot be undone.", "Reset stats", resetStats],
          removeplayer: [`Remove ${ca.name}?`, "They come off the roster and their lifetime stats, duo records, and leaderboard spots are permanently erased. This cannot be undone.", "Remove", () => removePlayer(ca.id)],
        }[ca.kind];
        if (!copy) return null;
        return (
          <div className="confirm-overlay" onClick={() => setConfirmAction(null)}>
            <div className="confirm-box" onClick={(e) => e.stopPropagation()}>
              <div className="confirm-title">{copy[0]}</div>
              <div className="confirm-text">{copy[1]}</div>
              <div className="confirm-row">
                <button className="confirm-btn confirm-cancel" onClick={() => setConfirmAction(null)}>Cancel</button>
                <button className="confirm-btn confirm-go" onClick={copy[3]}>{copy[2]}</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ================= PLAYER PICKER ================= */}
      {picker && (
        <div className="confirm-overlay" onClick={() => { setPicker(null); setNewName(""); }}>
          <div className="confirm-box" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-title">Pick a player</div>
            <div className="new-row">
              <input className="new-input" placeholder="New player name" value={newName} maxLength={18}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newName.trim()) {
                    const p = addRosterPlayer(newName);
                    if (p) assignPlayer(picker.teamIdx, picker.slot, { ...p, guest: false });
                  }
                }} />
              <button className="add-btn" onClick={() => {
                if (!newName.trim()) return;
                const p = addRosterPlayer(newName);
                if (p) assignPlayer(picker.teamIdx, picker.slot, { ...p, guest: false });
              }}>Add</button>
            </div>
            <div className="small-note" style={{ marginTop: 0, marginBottom: 10 }}>
              New players are saved to the roster and tracked on leaderboards.
            </div>
            <div className="pick-list">
              {availableRoster.length === 0 && roster.players.length > 0 && (
                <div className="small-note" style={{ marginTop: 0 }}>All roster players are already on teams.</div>
              )}
              {availableRoster.map((p) => (
                <button key={p.id} className="pick-item"
                  onClick={() => assignPlayer(picker.teamIdx, picker.slot, { ...p, guest: false })}>
                  {p.name}
                </button>
              ))}
              <button className="pick-item"
                onClick={() => {
                  const guestCount = gameTeams.flatMap((t) => t.players).filter((p) => p && p.guest).length;
                  const name = (newName.trim() || `Guest ${guestCount + 1}`).slice(0, 18);
                  assignPlayer(picker.teamIdx, picker.slot, { id: newId("g"), name, guest: true });
                }}>
                👤 Play as guest{newName.trim() ? ` — "${newName.trim()}"` : ""}
                <span className="tag">no stats saved</span>
              </button>
            </div>
            <div className="confirm-row">
              <button className="confirm-btn confirm-cancel" onClick={() => { setPicker(null); setNewName(""); }}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* ================= HOW TO PLAY ================= */}
      {screen === "howto" && (
        <>
          <div style={{ marginTop: 18, display: "flex", flexDirection: "column", alignItems: "center" }}>
            <Mark size={92} label="Fumble Mumble stopwatch logo" />
            <div className="fm-logo" style={{ marginTop: 10, fontSize: 24 }}>
              <span className="l1">FUMBLE</span><span className="l2">MUMBLE</span>
            </div>
          </div>
          <div className="howto-card">
            <div className="howto-emoji">🎤</div>
            <div>
              <div className="h-title">One teammate gives clues</div>
              <div className="h-text">A word or phrase appears on screen. Say anything to describe it — except the words themselves (or rhymes with them).</div>
            </div>
          </div>
          <div className="howto-card">
            <div className="howto-emoji">⏱️</div>
            <div>
              <div className="h-title">Your partner guesses fast</div>
              <div className="h-text">Nail as many as you can before the buzzer. Tap GOT IT for points. Tap SKIP to pass — the first skip each turn is free, after that it costs you.</div>
            </div>
          </div>
          <div className="howto-card">
            <div className="howto-emoji">🔁</div>
            <div>
              <div className="h-title">Pass the phone</div>
              <div className="h-text">Teams of two take turns, and giver and guesser swap roles every round. Highest score when the rounds run out wins.</div>
            </div>
          </div>
          <button className="big-btn" onClick={dismissHowto}>LET'S PLAY</button>
        </>
      )}

      {/* ================= TITLE ================= */}
      {screen === "title" && (
        <div className="title-wrap">
          <Mark size={150} label="Fumble Mumble stopwatch logo" />
          <div className="fm-logo" style={{ marginTop: 16 }}>
            <span className="l1">FUMBLE</span><span className="l2">MUMBLE</span>
          </div>
          <div className="title-tag">The fast-talking, clock-beating phrase game</div>
          <button className="big-btn" onClick={() => setScreen("type")}>START GAME</button>
          {canStart && (
            <button className="secondary-btn" onClick={beginGame}>
              ⚡ RUN IT BACK — {gameTeams.map((t) => labelOf(t)).join(" vs ")}
            </button>
          )}
          <button className="secondary-btn" onClick={() => { setLbTab("players"); setScreen("leaderboard"); }}>🏆 LEADERBOARDS</button>
          <div style={{ marginTop: 16 }}>
            <button className="link-btn" onClick={() => setScreen("howto")}>How to play</button>
            {" · "}
            <button className="link-btn" onClick={() => { setEditingPlayer(null); setScreen("players"); }}>👥 Manage players</button>
          </div>
        </div>
      )}

      {/* ================= PLAYER PROFILE ================= */}
      {profile && (() => {
        const p = stats.players[profile.id];
        const rosterP = roster.players.find((r) => r.id === profile.id);
        const name = p?.name || rosterP?.name || "Player";
        const back = () => setProfile(null);
        if (!p) {
          return (
            <>
              <div className="wiz-head">
                <button className="back-btn" onClick={back} aria-label="Back">←</button>
                <div className="wiz-title">{name}</div>
              </div>
              <div className="small-note">No games on record yet — stats appear after their first turn.</div>
              <button className="big-btn" onClick={back}>BACK</button>
            </>
          );
        }
        const turns = p.giverTurns + p.guesserTurns;
        const rating = p.minutes > 0 ? p.weightedPoints / p.minutes : 0;
        const winPct = p.gamesPlayed > 0 ? Math.round((p.gamesWon / p.gamesPlayed) * 100) : 0;
        const avgG = p.giverTurns > 0 ? (p.giverCorrects / p.giverTurns).toFixed(1) : "—";
        const avgU = p.guesserTurns > 0 ? (p.guesserCorrects / p.guesserTurns).toFixed(1) : "—";
        const myDuos = Object.entries(stats.duos).filter(([k]) => k.split("|").includes(profile.id));
        return (
          <>
            <div className="wiz-head">
              <button className="back-btn" onClick={back} aria-label="Back">←</button>
              <div className="wiz-title">{name}</div>
            </div>

            <div className="panel">
              <div className="label">Overview</div>
              <div className="stat-grid">
                <div className="stat-tile">
                  <div className="stat-big">{turns >= RATING_MIN_TURNS ? fmtRate(rating) : "—"}</div>
                  <div className="stat-lab">{turns >= RATING_MIN_TURNS ? "Rating (pts/min)" : `${RATING_MIN_TURNS - turns} turns to rank`}</div>
                </div>
                <div className="stat-tile">
                  <div className="stat-big">{turns}</div>
                  <div className="stat-lab">Turns played</div>
                </div>
                <div className="stat-tile">
                  <div className="stat-big">{p.gamesWon}/{p.gamesPlayed}</div>
                  <div className="stat-lab">Games won ({winPct}%)</div>
                </div>
                <div className="stat-tile">
                  <div className="stat-big">{p.currentStreak ?? 0} / {p.bestStreak ?? 0}</div>
                  <div className="stat-lab">Streak now / best</div>
                </div>
              </div>
            </div>

            <div className="panel">
              <div className="label">🎤 Giving clues</div>
              <div className="stat-grid">
                <div className="stat-tile"><div className="stat-big">{p.giverCorrects}</div><div className="stat-lab">Correct in {p.giverTurns} turn{p.giverTurns === 1 ? "" : "s"}</div></div>
                <div className="stat-tile"><div className="stat-big">{avgG}</div><div className="stat-lab">Avg per turn</div></div>
              </div>
            </div>

            <div className="panel">
              <div className="label">👂 Guessing</div>
              <div className="stat-grid">
                <div className="stat-tile"><div className="stat-big">{p.guesserCorrects}</div><div className="stat-lab">Correct in {p.guesserTurns} turn{p.guesserTurns === 1 ? "" : "s"}</div></div>
                <div className="stat-tile"><div className="stat-big">{avgU}</div><div className="stat-lab">Avg per turn</div></div>
              </div>
            </div>

            <div className="panel">
              <div className="label">The fine print</div>
              <div className="stat-grid">
                <div className="stat-tile"><div className="stat-big">{p.clutch}</div><div className="stat-lab">⚡ Clutch answers</div></div>
                <div className="stat-tile"><div className="stat-big">{p.skips}</div><div className="stat-lab">Skips (−{p.penaltyPoints} pts)</div></div>
              </div>
              {p.bestTurn && (
                <div className="small-note" style={{ textAlign: "left" }}>
                  🔥 Personal best: {p.bestTurn.corrects} correct in one turn as {p.bestTurn.role} with {p.bestTurn.partner} — {p.bestTurn.category} · {p.bestTurn.difficulty} · {p.bestTurn.date}
                </div>
              )}
            </div>

            {myDuos.length > 0 && (
              <div className="panel">
                <div className="label">Duos</div>
                {myDuos.map(([k, d]) => (
                  <div className="lb-row" key={k}>
                    <div className="lb-top">
                      <span className="lb-name">{d.names.join(" & ")}</span>
                      <span className="lb-rating">{d.minutes > 0 ? fmtRate(d.weightedPoints / d.minutes) : "—"}</span>
                    </div>
                    <div className="lb-sub">{d.turns} turn{d.turns === 1 ? "" : "s"} together · 🏆 {d.gamesWon}/{d.gamesPlayed} games won</div>
                  </div>
                ))}
              </div>
            )}

            <button className="big-btn" onClick={back}>BACK</button>
          </>
        );
      })()}

      {/* ================= PLAYERS (roster management) ================= */}
      {screen === "players" && !profile && (
        <>
          <div className="wiz-head">
            <button className="back-btn" onClick={() => setScreen("title")} aria-label="Back to title">←</button>
            <div className="wiz-title">👥 Players</div>
          </div>
          <div className="panel">
            <div className="label">Roster — {roster.players.length} player{roster.players.length === 1 ? "" : "s"}</div>
            {roster.players.length === 0 && (
              <div className="small-note" style={{ marginTop: 0 }}>No players yet — they're added when you build teams.</div>
            )}
            {roster.players.map((p) => {
              const s = stats.players[p.id];
              const turns = s ? s.giverTurns + s.guesserTurns : 0;
              const editing = editingPlayer?.id === p.id;
              return (
                <div className="lb-row" key={p.id}>
                  {editing ? (
                    <div className="new-row" style={{ marginBottom: 0 }}>
                      <input className="new-input" value={editingPlayer.value} maxLength={18} autoFocus
                        onChange={(e) => setEditingPlayer({ id: p.id, value: e.target.value })}
                        onKeyDown={(e) => { if (e.key === "Enter") renamePlayer(p.id, editingPlayer.value); }} />
                      <button className="add-btn" onClick={() => renamePlayer(p.id, editingPlayer.value)}>Save</button>
                    </div>
                  ) : (
                    <div className="lb-top">
                      <button className="lb-name-btn" onClick={() => setProfile({ id: p.id, from: "players" })}
                        aria-label={`View ${p.name}'s stats`}>{p.name}<span className="chev">›</span></button>
                      <span style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                        <button className="pencil-btn" onClick={() => setEditingPlayer({ id: p.id, value: p.name })}
                          aria-label={`Rename ${p.name}`}>✏️</button>
                        <button className="pencil-btn" onClick={() => setConfirmAction({ kind: "removeplayer", id: p.id, name: p.name })}
                          aria-label={`Remove ${p.name}`}>🗑️</button>
                      </span>
                    </div>
                  )}
                  <div className="lb-sub">
                    {s
                      ? <>{turns} turn{turns === 1 ? "" : "s"} · 🎤 {s.giverCorrects} / 👂 {s.guesserCorrects} correct · 🏆 {s.gamesWon}/{s.gamesPlayed} games</>
                      : "No games played yet"}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="small-note" style={{ maxWidth: 400 }}>
            Renaming keeps all stats and records — they follow the player. Removing erases their stats for good. Guests never appear here.
          </div>
          <button className="big-btn" onClick={() => setScreen("title")}>BACK</button>
        </>
      )}

      {/* ================= WIZARD STEP 1 — GAME TYPE ================= */}
      {screen === "type" && (
        <>
          <div className="wiz-head">
            <button className="back-btn" onClick={() => setScreen("title")} aria-label="Back to title">←</button>
            <div className="wiz-title">Choose your game</div>
          </div>
          <div style={{ width: "100%", maxWidth: 480 }}>
            {GAME_TYPES.map((gt) => (
              <button key={gt.id} className={"type-card" + (diffMode === gt.id ? " sel" : "")}
                onClick={() => { setDiffMode(gt.id); setScreen("teams"); }}>
                <div className="t-name">{gt.name}{diffMode === gt.id ? "  ✓" : ""}</div>
                <div className="t-desc">{gt.desc}</div>
              </button>
            ))}
          </div>
          <StepDots step={0} />
          <div className="small-note">Tap a game type to continue.</div>
        </>
      )}

      {/* ================= WIZARD STEP 2 — TEAMS ================= */}
      {screen === "teams" && (
        <>
          <div className="wiz-head">
            <button className="back-btn" onClick={() => setScreen("type")} aria-label="Back to game type">←</button>
            <div className="wiz-title">{isSquads ? "Build your squads" : "Build your teams"}</div>
          </div>

          {(diffMode === "same" || isSquads) && (
            <div className="panel">
              <div className="label">Difficulty — one level for everyone</div>
              <div className="diff-grid">
                {DIFFICULTIES.map((d) => (
                  <button key={d} className={`diff-opt d-${d}` + (d === difficulty ? " active" : "")}
                    onClick={() => setDifficulty(d)}>{d}</button>
                ))}
              </div>
              <div className="diff-desc">{DIFF_DESC[difficulty] || ""}</div>
            </div>
          )}
          {diffMode === "highstakes" && (
            <div className="small-note" style={{ maxWidth: 400 }}>
              High Stakes: each team picks its difficulty fresh before every turn — no setup needed here.
            </div>
          )}

          {isSquads && (
            <div className="panel">
              <div className="label">Two squads — 2 to {SQUAD_MAX} players each</div>
              {squads.map((s, i) => (
                <div className="team-block" key={i}>
                  <input className="team-input" value={s.name} maxLength={16} aria-label={`Squad ${i + 1} name`}
                    onChange={(e) => setSquadName(i, e.target.value)}
                    style={{ marginBottom: 10, width: "100%" }} />
                  <div className="chip-wrap">
                    {s.players.map((p, pi) => (
                      <span className="chip" key={p.id}>
                        {p.name}{p.guest && <span className="guest-tag">GUEST</span>}
                        <button className="chip-x" onClick={() => removeSquadPlayer(i, pi)}
                          aria-label={`Remove ${p.name} from squad`}>×</button>
                      </span>
                    ))}
                    {s.players.length === 0 && <span className="small-note" style={{ margin: 0 }}>No players yet.</span>}
                  </div>
                  {s.players.length < SQUAD_MAX && (
                    <button className="ghost-btn" style={{ marginTop: 10 }}
                      onClick={() => { setPicker({ teamIdx: i, slot: 0 }); setNewName(""); }}>+ Add player</button>
                  )}
                </div>
              ))}
              <div className="small-note" style={{ marginTop: 4 }}>
                One player gives clues, the whole squad shouts guesses, and the giver rotates every round. Uneven squads are fine.
              </div>
            </div>
          )}

          {!isSquads && (
          <div className="panel">
            <div className="label">Teams — 2 players each</div>
            {teams.map((t, i) => (
              <div className="team-block" key={i}>
                {teams.length > 2 && (
                  <button className="remove-team" onClick={() => removeTeam(i)} aria-label="Remove team">×</button>
                )}
                <div className="team-title">TEAM {i + 1}</div>
                <div className="slot-row">
                  {[0, 1].map((slot) => (
                    <button key={slot} className={"player-slot" + (t.players[slot] ? " filled" : "")}
                      onClick={() => { setPicker({ teamIdx: i, slot }); setNewName(""); }}>
                      {t.players[slot]
                        ? <>{t.players[slot].name}{t.players[slot].guest && <span className="guest-tag">GUEST</span>}</>
                        : "+ Pick player"}
                    </button>
                  ))}
                </div>
                {diffMode === "handicap" && (
                  <div style={{ marginTop: 10 }}>
                    <div className="hc-opts">
                      {DIFFICULTIES.map((d) => (
                        <button key={d} className={`hc-opt d-${d}` + (t.diff === d ? " sel" : "")}
                          onClick={() => setTeamDiff(i, d)}>{d}</button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
            {teams.length < 6 && (
              <button className="ghost-btn" onClick={addTeam}>+ Add team</button>
            )}
          </div>
          )}

          <button className="big-btn" onClick={() => setScreen("gamesettings")} disabled={!canStart}>NEXT</button>
          {!canStart && <div className="small-note warn-note">{isSquads ? "Each squad needs at least 2 players to continue." : "Every team needs 2 players to continue."}</div>}
          <StepDots step={1} />
        </>
      )}

      {/* ================= WIZARD STEP 3 — MATCH SETTINGS ================= */}
      {screen === "gamesettings" && (
        <>
          <div className="wiz-head">
            <button className="back-btn" onClick={() => setScreen("teams")} aria-label="Back to teams">←</button>
            <div className="wiz-title">Match settings</div>
          </div>

          <div className="panel">
            <div className="label">Rounds per team</div>
            <div className="rounds-row">
              <button className="stepper" onClick={() => setTotalRounds((r) => Math.max(1, r - 1))} aria-label="Fewer rounds">−</button>
              <div>
                <div className="round-num">{totalRounds}</div>
                <span className="round-unit">round{totalRounds > 1 ? "s" : ""}</span>
              </div>
              <button className="stepper" onClick={() => setTotalRounds((r) => Math.min(10, r + 1))} aria-label="More rounds">+</button>
            </div>
            {totalRounds % 2 === 1 && !isSquads && (
              <div className="small-note warn-note">Heads up: with an odd round count, one player gives clues more often than their teammate. An even number keeps roles balanced.</div>
            )}
            {isSquads && (
              <div className="small-note">Squads: the giver rotates through each squad, so everyone gets turns as the game goes on.</div>
            )}
          </div>

          <div className="panel">
            <div className="label">Time per turn</div>
            <div className="rounds-row">
              <button className="stepper" disabled={turnSeconds <= MIN_SECONDS}
                onClick={() => setTurnSeconds((s) => Math.max(MIN_SECONDS, s - 10))} aria-label="Less time">−</button>
              <div>
                <div className="round-num">{turnSeconds}</div>
                <span className="round-unit">seconds</span>
              </div>
              <button className="stepper" disabled={turnSeconds >= MAX_SECONDS}
                onClick={() => setTurnSeconds((s) => Math.min(MAX_SECONDS, s + 10))} aria-label="More time">+</button>
            </div>
            <div className="small-note">{MIN_SECONDS} to {MAX_SECONDS} seconds, in 10-second steps.</div>
          </div>

          <div className="panel">
            <div className="label">Sound</div>
            <div className="toggle-row">
              <div>
                <div className="toggle-text">⏱️ Ticking clock</div>
                <div className="toggle-sub">Tick-tock speeds up as time runs out. Off: a spoken 5-second countdown warns you instead. The buzzer always sounds.</div>
              </div>
              <button className={"toggle" + (tickOn ? " on" : "")} onClick={() => setTickOn((v) => !v)}
                role="switch" aria-checked={tickOn} aria-label="Ticking clock sound">
                <span className="knob" />
              </button>
            </div>
          </div>

          <button className="big-btn" onClick={beginGame} disabled={!canStart}>START GAME</button>
          <StepDots step={2} />
          <div className="small-note">
            {totalPhraseCount.toLocaleString()} phrases · {CATEGORIES.length} categories × {DIFFICULTIES.length} levels · {usedCount} played so far{" "}
            {usedCount > 0 && (
              <button className="link-btn" onClick={refreshPhrases}>Refresh phrase pool</button>
            )}
          </div>
        </>
      )}

      {/* ================= LEADERBOARD ================= */}
      {screen === "leaderboard" && !profile && (
        <>
          <div className="wiz-head">
            <button className="back-btn" onClick={() => setScreen("title")} aria-label="Back to title">←</button>
            <div className="wiz-title">🏆 Leaderboards</div>
          </div>
          <div className="lb-tabs">
            {[["players", "PLAYERS"], ["duos", "DREAM TEAMS"], ["shame", "HALL OF SHAME"], ["records", "RECORDS"]].map(([k, lbl]) => (
              <button key={k} className={"lb-tab" + (lbTab === k ? " active" : "")} onClick={() => setLbTab(k)}>{lbl}</button>
            ))}
          </div>

          {lbTab === "players" && (
            <div className="panel">
              <div className="label">Rating = difficulty-weighted points per minute · {RATING_MIN_TURNS} turns to rank</div>
              {rankedPlayers.length === 0 && <div className="small-note">No stats yet — play a game!</div>}
              {rankedPlayers.map((p, idx) => (
                <div className="lb-row" key={p.id}>
                  <div className="lb-top">
                    <button className="lb-name-btn" onClick={() => setProfile({ id: p.id, from: "leaderboard" })}
                      aria-label={`View ${p.name}'s stats`}>
                      {p.qualified && <span className="lb-rank">#{idx + 1}</span>}{p.name}<span className="chev">›</span>
                    </button>
                    {p.qualified
                      ? <span className="lb-rating">{fmtRate(p.rating)}</span>
                      : <span className="lb-rating unranked">{RATING_MIN_TURNS - p.turns} turns to rank</span>}
                  </div>
                  <div className="lb-sub">
                    🎤 Giver: {p.giverCorrects} in {p.giverTurns} turn{p.giverTurns === 1 ? "" : "s"} ·
                    👂 Guesser: {p.guesserCorrects} in {p.guesserTurns} ·
                    ⚡ Clutch: {p.clutch} ·
                    🏆 {p.gamesWon}/{p.gamesPlayed} games ({p.winPct}%)
                  </div>
                </div>
              ))}
            </div>
          )}

          {lbTab === "duos" && (
            <div className="panel">
              <div className="label">Dream Team rating = pair points per minute · {DUO_MIN_TURNS} turns together to rank</div>
              {rankedDuos.length === 0 && <div className="small-note">No duo stats yet — play a game!</div>}
              {rankedDuos.map((d, idx) => (
                <div className="lb-row" key={d.names.join("|")}>
                  <div className="lb-top">
                    <span className="lb-name">
                      {d.qualified && <span className="lb-rank">#{idx + 1}</span>}{d.names.join(" & ")}
                    </span>
                    {d.qualified
                      ? <span className="lb-rating">{fmtRate(d.rating)}</span>
                      : <span className="lb-rating unranked">{DUO_MIN_TURNS - d.turns} turns to rank</span>}
                  </div>
                  <div className="lb-sub">
                    {d.turns} turn{d.turns === 1 ? "" : "s"} together · 🏆 {d.gamesWon}/{d.gamesPlayed} games won
                  </div>
                </div>
              ))}
            </div>
          )}

          {lbTab === "shame" && (
            <div className="panel">
              <div className="label">Most skips · penalty points taken</div>
              {shameRows.length === 0 && <div className="small-note">Nobody to shame yet.</div>}
              {shameRows.map((p, idx) => (
                <div className="lb-row" key={p.id}>
                  <div className="lb-top">
                    <span className="lb-name"><span className="lb-rank">#{idx + 1}</span>{p.name}</span>
                    <span className="lb-rating">{p.skips}</span>
                  </div>
                  <div className="lb-sub">skips · −{p.penaltyPoints} penalty point{p.penaltyPoints === 1 ? "" : "s"} taken · 💡 {p.hintsUsed || 0} hint{(p.hintsUsed || 0) === 1 ? "" : "s"}</div>
                </div>
              ))}
            </div>
          )}

          {lbTab === "records" && (
            <div className="panel">
              <div className="label">Record book</div>
              {!stats.recordBook.bestTurn && !stats.recordBook.bestPointsTurn && !stats.recordBook.bestGameScore && !stats.recordBook.bestClutchTurn && (
                <div className="small-note">No records yet — set one tonight.</div>
              )}
              {stats.recordBook.bestTurn && (
                <div className="lb-row">
                  <div className="lb-top">
                    <span className="lb-name">🔥 Best turn</span>
                    <span className="lb-rating">{stats.recordBook.bestTurn.corrects}</span>
                  </div>
                  <div className="lb-sub">
                    most correct in one turn — {stats.recordBook.bestTurn.giver} giving to {stats.recordBook.bestTurn.guesser}<br />
                    {stats.recordBook.bestTurn.category} · {stats.recordBook.bestTurn.difficulty} · {stats.recordBook.bestTurn.mode} · {stats.recordBook.bestTurn.date}
                  </div>
                </div>
              )}
              {stats.recordBook.bestPointsTurn && (
                <div className="lb-row">
                  <div className="lb-top">
                    <span className="lb-name">💰 Richest turn</span>
                    <span className="lb-rating">{stats.recordBook.bestPointsTurn.points}</span>
                  </div>
                  <div className="lb-sub">
                    most points in one turn — {stats.recordBook.bestPointsTurn.giver} giving to {stats.recordBook.bestPointsTurn.guesser}<br />
                    {stats.recordBook.bestPointsTurn.category} · {stats.recordBook.bestPointsTurn.difficulty} · {stats.recordBook.bestPointsTurn.mode} · {stats.recordBook.bestPointsTurn.date}
                  </div>
                </div>
              )}
              {stats.recordBook.bestGameScore && (
                <div className="lb-row">
                  <div className="lb-top">
                    <span className="lb-name">🏔️ Highest game score</span>
                    <span className="lb-rating">{stats.recordBook.bestGameScore.score}</span>
                  </div>
                  <div className="lb-sub">
                    by {stats.recordBook.bestGameScore.team} · {stats.recordBook.bestGameScore.mode} · {stats.recordBook.bestGameScore.date}
                  </div>
                </div>
              )}
              {stats.recordBook.bestClutchTurn && (
                <div className="lb-row">
                  <div className="lb-top">
                    <span className="lb-name">⚡ Most clutch turn</span>
                    <span className="lb-rating">{stats.recordBook.bestClutchTurn.clutch}</span>
                  </div>
                  <div className="lb-sub">
                    answers in the final {CLUTCH_WINDOW} seconds — {stats.recordBook.bestClutchTurn.giver} giving to {stats.recordBook.bestClutchTurn.guesser}<br />
                    {stats.recordBook.bestClutchTurn.category} · {stats.recordBook.bestClutchTurn.difficulty} · {stats.recordBook.bestClutchTurn.mode} · {stats.recordBook.bestClutchTurn.date}
                  </div>
                </div>
              )}
            </div>
          )}

          <button className="big-btn" onClick={() => setScreen("title")}>BACK</button>
          <div style={{ marginTop: 12 }}>
            <button className="link-btn" onClick={() => setConfirmAction("resetstats")}>Reset all stats</button>
          </div>
          <div className="small-note">Stats live on this device only.</div>
        </>
      )}

      {/* ================= PRE-TURN ================= */}
      {screen === "preturn" && curTeam && (
        <>
          <div style={{ marginTop: 24, textAlign: "center" }}>
            <div className="eyebrow">Round {round} of {totalRounds} · Up next</div>
            <div className="up-next">{labelOf(curTeam)}</div>
            <div style={{ marginTop: 14 }}>
              <span className="cat-chip">{roundCategory}</span>
              {diffMode !== "highstakes" && <span className="diff-chip">{activeDiff}</span>}
            </div>
            {round === 1 ? (
              <div style={{ maxWidth: 380, margin: "0 auto" }}>
                <div className="role-line" style={{ marginTop: 18 }}>Who's giving clues first?</div>
                <div className="giver-pick" style={isSquads ? { flexWrap: "wrap" } : undefined}>
                  {curTeam.players.map((p, idx) => p && (
                    <button key={idx} className={"giver-btn" + (curTeam.firstGiver === idx ? " sel" : "")}
                      style={isSquads ? { flex: "1 1 40%" } : undefined}
                      onClick={() => (isSquads ? setSquadFirstGiver(teamIdx, idx) : setFirstGiver(teamIdx, idx))}>
                      {curTeam.firstGiver === idx ? "🎤 " : ""}{p.name}
                    </button>
                  ))}
                </div>
                <div className="small-note">{isSquads ? "The giver rotates through the squad every round." : "Roles swap automatically every round."}</div>
              </div>
            ) : (
              <div className="role-line">
                🎤 {curGiver?.name} gives <span className="vs">·</span> 👂 {curGuesser ? `${curGuesser.name} guesses` : "the whole squad guesses"}
              </div>
            )}
          </div>

          {diffMode === "highstakes" && (
            <div className="panel">
              <div className="label">High Stakes — pick this turn's difficulty</div>
              <div className="hs-grid">
                {DIFFICULTIES.map((d) => (
                  <button key={d} className={`hs-opt d-${d}` + (curTeam.hsDiff === d ? " sel" : "")}
                    onClick={() => setTeamHsDiff(teamIdx, d)}>
                    <div className="hs-name">{d}</div>
                    <div className="hs-pts">+{HS_POINTS[d]} / correct · skip −{HS_PENALTY[d]}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {teamIdx === 0 ? (
            <div className="panel">
              <div className="label">This round's category — keep it or change it</div>
              <button className="ghost-btn" onClick={shuffleCategory} style={{ marginBottom: 10 }}>🎲 Shuffle category</button>
              <div className="cat-grid">
                {CATEGORIES.map((c) => (
                  <button key={c} className={"cat-opt" + (c === roundCategory ? " active" : "")}
                    onClick={() => chooseCategory(c)}>{c}</button>
                ))}
              </div>
            </div>
          ) : (
            <div className="small-note" style={{ maxWidth: 380 }}>
              Same category for every team this round — that keeps it fair.
            </div>
          )}

          <Scoreboard label="Scoreboard" showMic showDiffs />

          <button className="big-btn" onClick={startTurn}>START {turnSeconds}-SECOND TURN</button>
          <div className="small-note">Hand the phone to {curGiver?.name}. First skip is free — after that skips cost points.</div>
          <GameFooter />
        </>
      )}

      {/* ================= COUNTDOWN ================= */}
      {screen === "countdown" && (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: "70vh" }}>
          <div className="eyebrow">{curGiver?.name} gives · {curGuesser ? `${curGuesser.name} guesses` : "the squad guesses"}</div>
          <div className="countdown-big" key={count}>{count === 0 ? "GO!" : count}</div>
        </div>
      )}

      {/* ================= PLAY ================= */}
      {screen === "play" && curTeam && (
        <>
          <div className="hud-names">
            <span className="who">🎤 {curGiver?.name} → {curGuesser ? curGuesser.name : "everyone"}</span>
            <span className="meta">R{round}/{totalRounds} · {activeDiff}</span>
          </div>
          <div className="score-banner">
            <span className="inner">{turnScore > 0 ? "+" : ""}{turnScore} PTS</span>
          </div>

          <div className="timer-wrap">
            <svg viewBox="0 0 220 220" style={{ width: "100%", height: "100%", transform: "rotate(-90deg)" }}>
              <circle cx="110" cy="110" r={R} stroke="rgba(243,250,255,0.12)" strokeWidth="14" fill="none" />
              <circle cx="110" cy="110" r={R} stroke={ringColor} strokeWidth="14" fill="none"
                strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - timerPct)}
                style={{ transition: "stroke-dashoffset 1s linear, stroke .4s" }} />
            </svg>
            <div className="timer-num" style={{ color: ringColor }}>{timeLeft}</div>
          </div>

          <div className="phrase-card" key={phraseKey}>{phrase}</div>
          <div className="hint-zone">
            {currentHint && hintShown && (
              <div className="hint-text">💡 {currentHint}</div>
            )}
            {currentHint && !hintShown && hintsLeft > 0 && (
              <button className="hint-btn" onClick={handleHint}>
                💡 HINT <span className="hint-count">{hintsLeft} left</span>
              </button>
            )}
            {currentHint && !hintShown && hintsLeft === 0 && (
              <div className="hint-spent">💡 no hints left</div>
            )}
          </div>

          <div className="action-row">
            <button className="act-btn skip-btn" onClick={handleSkip}>
              SKIP
              <span className="act-sub">{freeSkipUsed ? `−${penPer} point${penPer > 1 ? "s" : ""}` : "free skip left"}</span>
            </button>
            <button className="act-btn got-btn" onClick={handleCorrect}>
              GOT IT
              <span className="act-sub">+{ptsPer} point{ptsPer > 1 ? "s" : ""}</span>
            </button>
          </div>

          {recycledNote && (
            <div className="small-note">Heads up: this category and difficulty's phrases have all been played once, so repeats are possible. Use "Refresh phrase pool" after the game for a clean slate.</div>
          )}
          <GameFooter />
        </>
      )}

      {/* ================= TURN END ================= */}
      {screen === "turnend" && curTeam && (
        <>
          <div style={{ marginTop: 30, textAlign: "center" }}>
            <div className="eyebrow">Time's up!</div>
            <div className="up-next">{labelOf(curTeam)}</div>
            <div style={{ fontFamily: "'Bungee'", fontSize: 60, color: turnScore >= 0 ? "#A3E635" : "#FF5D8F", marginTop: 8 }}>
              {turnScore > 0 ? "+" : ""}{turnScore}
            </div>
            <div className="small-note" style={{ marginTop: 4 }}>
              {turnCounts.correct} correct · {turnCounts.skips} skip{turnCounts.skips === 1 ? "" : "s"}{turnCounts.skips > 0 ? " (first one free)" : ""}
              {diffMode === "highstakes" ? ` · ${activeDiff} (+${ptsPer}/correct)` : ""}
            </div>
            <div className="small-note" style={{ marginTop: 2 }}>🎤 {curGiver?.name} → 👂 {curGuesser ? curGuesser.name : labelOf(curTeam)}</div>
          </div>

          <Scoreboard label="Scoreboard (after this turn)" showDiffs />

          <button className="big-btn" onClick={advance}>
            {teamIdx < gameTeams.length - 1 ? `NEXT UP: ${labelOf(gameTeams[teamIdx + 1]).toUpperCase()}` : round < totalRounds ? `START ROUND ${round + 1}` : "FINAL RESULTS"}
          </button>
          <GameFooter />
        </>
      )}

      {/* ================= FINAL ================= */}
      {screen === "final" && (
        <>
          {[...Array(24)].map((_, i) => (
            <span key={i} className="confetti" style={{
              left: `${(i * 41) % 100}%`,
              animationDuration: `${2.2 + (i % 5) * 0.5}s`,
              animationDelay: `${(i % 8) * 0.2}s`,
            }}>{["🎉", "⭐", "🏆", "🎊"][i % 4]}</span>
          ))}
          <div style={{ marginTop: 40, textAlign: "center" }}>
            <div className="eyebrow">{winners.length > 1 ? "It's a tie!" : "Champions"}</div>
            <div className="winner-name">{winners.map((w) => labelOf(w)).join(" & ")}</div>
          </div>

          {mvp && (
            <div className="mvp-card">
              <div className="mvp-title">🏅 GAME MVP</div>
              <div className="mvp-name">{mvp.name}</div>
              <div className="mvp-sub">{fmtRate(mvp.weightedPoints / mvp.minutes)} weighted pts/min · {mvp.corrects} correct</div>
            </div>
          )}

          <Scoreboard label="Final scores" showDiffs />

          <button className="big-btn" onClick={beginGame}>PLAY AGAIN (SAME TEAMS)</button>
          <button className="secondary-btn" onClick={() => { setLbTab("players"); setScreen("leaderboard"); }}>🏆 LEADERBOARDS</button>
          <div style={{ marginTop: 12 }}>
            <button className="link-btn" onClick={() => setScreen("type")}>Change teams or settings</button>
            {" · "}
            <button className="link-btn" onClick={endToTitle}>Back to title</button>
          </div>
        </>
      )}
    </div>
  );
}
