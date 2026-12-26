import React, { useState, useEffect, useRef, useCallback } from "react";
import PHRASES from "./phrases.json";

/* Categories and difficulties are derived from the data file. */
const CATEGORIES = Object.keys(PHRASES);
const DIFF_ORDER = ["Easy", "Medium", "Hard", "Advanced"];
const DIFFICULTIES = (() => {
  const found = new Set();
  CATEGORIES.forEach((c) => Object.keys(PHRASES[c]).forEach((d) => found.add(d)));
  const ordered = DIFF_ORDER.filter((d) => found.has(d));
  found.forEach((d) => { if (!ordered.includes(d)) ordered.push(d); });
  return ordered;
})();
const DIFF_DESC = {
  Easy: "Single common words — great for kids & casual play",
  Medium: "Familiar short phrases — the classic experience",
  Hard: "Idioms & trickier terms — for seasoned players",
  Advanced: "Obscure & expert-level — bragging rights only",
};

/* Lifetime Player Rating always uses these standard weights, in every mode. */
const STD_WEIGHT = { Easy: 1, Medium: 1.25, Hard: 1.5, Advanced: 2 };
/* High Stakes mode: match points per correct, and skip penalty after the free one. */
const HS_POINTS = { Easy: 1, Medium: 2, Hard: 3, Advanced: 5 };
const HS_PENALTY = { Easy: 1, Medium: 1, Hard: 2, Advanced: 3 };

const MIN_SECONDS = 30;
const MAX_SECONDS = 120;
const RATING_MIN_TURNS = 10;
const DUO_MIN_TURNS = 6;
const CLUTCH_WINDOW = 10; // seconds

/* ============================= PERSISTENCE ============================= */
const USED_KEY = "ctp_used_v1";
const SETTINGS_KEY = "ctp_settings_v3";
const ROSTER_KEY = "ctp_roster_v1";
const STATS_KEY = "ctp_stats_v1";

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
  bestTurn: null, // { corrects, category, difficulty, partner, date }
});
const emptyDuoStats = (names) => ({
  names,
  turns: 0, minutes: 0, weightedPoints: 0,
  gamesPlayed: 0, gamesWon: 0,
});
const duoKeyOf = (a, b) => [a, b].sort().join("|");

const makeTeam = () => ({
  players: [null, null], // { id, name, guest }
  firstGiver: 0,
  score: 0,
  diff: "Medium",    // handicap mode
  hsDiff: "Medium",  // high stakes current pick
});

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
    tickTock: (high, urgent) => {
      try { tone(high ? 1680 : 1120, 0, 0.035, "square", urgent ? 0.1 : 0.055); } catch (e) {}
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
        for (let i = 0; i < 3; i++) {
          tone(415, i * 0.42, 0.32, "sawtooth", 0.16);
          tone(311, i * 0.42, 0.32, "square", 0.12);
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

/* ============================= APP ============================= */
export default function App() {
  /* ---------- persistent stores ---------- */
  const [roster, setRoster] = useState(() => loadJSON(ROSTER_KEY, { players: [] }));
  const [stats, setStats] = useState(() => loadJSON(STATS_KEY, { players: {}, duos: {}, recordBook: { bestTurn: null } }));
  useEffect(() => { saveJSON(ROSTER_KEY, roster); }, [roster]);
  useEffect(() => { saveJSON(STATS_KEY, stats); }, [stats]);

  /* ---------- settings ---------- */
  const saved = loadJSON(SETTINGS_KEY, null);
  const [screen, setScreen] = useState("setup"); // setup | leaderboard | preturn | countdown | play | turnend | final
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
    ["same", "handicap", "highstakes"].includes(saved?.diffMode) ? saved.diffMode : "same"
  );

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
  const [recycledNote, setRecycledNote] = useState(false);
  const [confirmAction, setConfirmAction] = useState(null); // "restart" | "end" | "resetstats"
  const [editScores, setEditScores] = useState(false);
  const [picker, setPicker] = useState(null); // { teamIdx, slot }
  const [newName, setNewName] = useState("");
  const [lbTab, setLbTab] = useState("players");
  const sounds = useSounds();
  const timeLeftRef = useRef(60);
  const turnRecRef = useRef({ correct: 0, skips: 0, penalized: 0, clutch: 0 });
  const gameRef = useRef({ players: {}, committed: true });

  /* difficulty in effect for the team currently playing */
  const activeDiff =
    diffMode === "handicap" ? (teams[teamIdx]?.diff || "Medium")
    : diffMode === "highstakes" ? (teams[teamIdx]?.hsDiff || "Medium")
    : difficulty;
  const ptsPer = diffMode === "highstakes" ? (HS_POINTS[activeDiff] || 1) : 1;
  const penPer = diffMode === "highstakes" ? (HS_PENALTY[activeDiff] || 1) : 1;

  const giverIdxOf = (team, r) => (team.firstGiver + (r - 1)) % 2;
  const curTeam = teams[teamIdx];
  const curGiver = curTeam?.players[giverIdxOf(curTeam, round)];
  const curGuesser = curTeam?.players[1 - giverIdxOf(curTeam, round)];

  /* persist settings */
  useEffect(() => {
    saveJSON(SETTINGS_KEY, {
      teams: teams.map((t) => ({ players: t.players, firstGiver: t.firstGiver, diff: t.diff, hsDiff: t.hsDiff })),
      totalRounds, turnSeconds, difficulty, diffMode,
    });
  }, [teams, totalRounds, turnSeconds, difficulty, diffMode]);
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
      if (recycled) setRecycledNote(true);
      return nextUsed;
    });
  }, [roundCategory, activeDiff, drawPhrase]);

  /* ---------- round / category setup ---------- */
  const pickRandomCategory = useCallback((exclude) => {
    let pool = CATEGORIES.filter((c) => !exclude.includes(c));
    if (pool.length === 0) pool = CATEGORIES.slice();
    return pool[rand(pool.length)];
  }, []);

  const canStart = teams.length >= 2 && teams.every((t) => t.players[0] && t.players[1]);

  const beginGame = () => {
    if (!canStart) return;
    sounds.unlock();
    setTeams((t) => t.map((tm) => ({ ...tm, score: 0 })));
    setRound(1); setTeamIdx(0);
    setEditScores(false); setConfirmAction(null);
    gameRef.current = { players: {}, committed: false };
    const cat = pickRandomCategory([]);
    setRoundCategory(cat); setUsedCategories([cat]);
    setScreen("preturn");
  };

  const endToSetup = () => {
    setEditScores(false); setConfirmAction(null);
    setRound(1); setTeamIdx(0);
    gameRef.current.committed = true; // abandoned games award no wins
    setScreen("setup");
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
        turnRecRef.current = { correct: 0, skips: 0, penalized: 0, clutch: 0 };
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
    const team = teams[teamIdx];
    if (!team || !team.players[0] || !team.players[1]) return;
    const gIdx = giverIdxOf(team, round);
    const giver = team.players[gIdx];
    const guesser = team.players[1 - gIdx];
    const rec = turnRecRef.current;
    const w = STD_WEIGHT[activeDiff] || 1;
    const wPoints = rec.correct * w - rec.penalized; // standard weighting in every mode
    const minutes = turnSeconds / 60;
    const today = new Date().toISOString().slice(0, 10);

    /* per-game accumulation (guests included — they can be Game MVP) */
    const g = gameRef.current;
    [giver, guesser].forEach((p) => {
      if (!g.players[p.id]) g.players[p.id] = { name: p.name, weightedPoints: 0, minutes: 0, corrects: 0 };
      g.players[p.id].weightedPoints += wPoints;
      g.players[p.id].minutes += minutes;
      g.players[p.id].corrects += rec.correct;
    });

    /* lifetime stats (roster players only) */
    setStats((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      const touch = (p) => {
        if (p.guest) return null;
        if (!next.players[p.id]) next.players[p.id] = emptyPlayerStats(p.name);
        next.players[p.id].name = p.name;
        return next.players[p.id];
      };
      const sg = touch(giver);
      if (sg) {
        sg.giverTurns += 1; sg.giverCorrects += rec.correct;
        sg.skips += rec.skips; sg.penaltyPoints += rec.penalized;
        sg.clutch += rec.clutch; sg.weightedPoints += wPoints; sg.minutes += minutes;
        if (!sg.bestTurn || rec.correct > sg.bestTurn.corrects)
          sg.bestTurn = { corrects: rec.correct, category: roundCategory, difficulty: activeDiff, partner: guesser.name, role: "giver", date: today };
      }
      const su = touch(guesser);
      if (su) {
        su.guesserTurns += 1; su.guesserCorrects += rec.correct;
        su.skips += rec.skips; su.penaltyPoints += rec.penalized;
        su.clutch += rec.clutch; su.weightedPoints += wPoints; su.minutes += minutes;
        if (!su.bestTurn || rec.correct > su.bestTurn.corrects)
          su.bestTurn = { corrects: rec.correct, category: roundCategory, difficulty: activeDiff, partner: giver.name, role: "guesser", date: today };
      }
      if (!giver.guest && !guesser.guest) {
        const key = duoKeyOf(giver.id, guesser.id);
        if (!next.duos[key]) next.duos[key] = emptyDuoStats([giver.name, guesser.name].sort());
        const d = next.duos[key];
        d.turns += 1; d.minutes += minutes; d.weightedPoints += wPoints;
      }
      const rb = next.recordBook.bestTurn;
      if (!rb || rec.correct > rb.corrects) {
        next.recordBook.bestTurn = {
          corrects: rec.correct, giver: giver.name, guesser: guesser.name,
          category: roundCategory, difficulty: activeDiff, date: today,
          mode: diffMode === "highstakes" ? "High Stakes" : diffMode === "handicap" ? "Handicap" : "Classic",
        };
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
        if (nt <= 5 && nt > 0) sounds.countdownVoice(nt);
        if (nt <= 0) {
          clearInterval(iv);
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

  /* ---------- accelerating tick-tock, runs the whole turn ---------- */
  useEffect(() => {
    if (screen !== "play") return;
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
  }, [screen, turnSeconds]); // eslint-disable-line

  const handleCorrect = () => {
    sounds.correct();
    setTurnScore((s) => s + ptsPer);
    setTurnCounts((c) => ({ ...c, correct: c.correct + 1 }));
    turnRecRef.current.correct += 1;
    if (timeLeftRef.current <= CLUTCH_WINDOW) turnRecRef.current.clutch += 1;
    nextPhrase();
  };

  const handleSkip = () => {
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
    setTeams((prev) => prev.map((t, i) => (i === teamIdx ? { ...t, score: t.score + turnScore } : t)));
    const lastTeam = teamIdx === teams.length - 1;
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
    const banked = teams.map((t) => t.score);
    const top = Math.max(...banked);
    setStats((prev) => {
      const next = JSON.parse(JSON.stringify(prev));
      teams.forEach((team, i) => {
        if (!team.players[0] || !team.players[1]) return;
        const win = banked[i] === top;
        team.players.forEach((p) => {
          if (p.guest) return;
          if (!next.players[p.id]) next.players[p.id] = emptyPlayerStats(p.name);
          next.players[p.id].gamesPlayed += 1;
          if (win) next.players[p.id].gamesWon += 1;
        });
        if (!team.players.some((p) => p.guest)) {
          const key = duoKeyOf(team.players[0].id, team.players[1].id);
          if (!next.duos[key]) next.duos[key] = emptyDuoStats([team.players[0].name, team.players[1].name].sort());
          next.duos[key].gamesPlayed += 1;
          if (win) next.duos[key].gamesWon += 1;
        }
      });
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
    else setTeams((prev) => prev.map((t, j) => (j === i ? { ...t, score: t.score + delta } : t)));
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
  const usedPlayerIds = new Set(teams.flatMap((t) => t.players.filter(Boolean).map((p) => p.id)));
  const assignPlayer = (ti, slot, p) => {
    setTeams((prev) => prev.map((t, i) => {
      if (i !== ti) return t;
      const players = [...t.players]; players[slot] = p;
      return { ...t, players };
    }));
    setPicker(null); setNewName("");
  };
  const setFirstGiver = (ti, idx) =>
    setTeams((prev) => prev.map((t, i) => (i === ti ? { ...t, firstGiver: idx } : t)));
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

  /* game MVP (this game) */
  const mvp = (() => {
    const entries = Object.values(gameRef.current.players).filter((p) => p.minutes > 0);
    if (entries.length === 0) return null;
    return entries.reduce((best, p) =>
      p.weightedPoints / p.minutes > best.weightedPoints / best.minutes ? p : best);
  })();

  /* ============================= STYLES ============================= */
  const css = `
    @import url('https://fonts.googleapis.com/css2?family=Bungee&family=Archivo:wght@500;700;900&display=swap');
    * { box-sizing: border-box; margin: 0; padding: 0; -webkit-tap-highlight-color: transparent; }
    body { background: #0e0c26; }
    .cp-root {
      min-height: 100vh; min-height: 100dvh; width: 100%;
      background: radial-gradient(1200px 800px at 50% -10%, #2b2564 0%, #17143a 45%, #0e0c26 100%);
      color: #F4F2FF; font-family: 'Archivo', system-ui, sans-serif;
      display: flex; flex-direction: column; align-items: center;
      padding: 20px 16px 40px; position: relative; overflow-x: hidden;
    }
    .cp-logo { font-family: 'Bungee', cursive; font-size: clamp(26px, 6vw, 40px); letter-spacing: 1px;
      color: #FFD23F; text-shadow: 0 3px 0 #B8860B, 0 6px 18px rgba(0,0,0,.45); text-align:center; }
    .cp-sub { color: #9B94D9; font-weight: 500; font-size: 13px; margin-top: 4px; text-align: center; }
    .panel { width: 100%; max-width: 480px; background: rgba(255,255,255,0.05);
      border: 1px solid rgba(255,255,255,0.1); border-radius: 20px; padding: 20px; margin-top: 18px;
      backdrop-filter: blur(6px); }
    .label { font-size: 11px; font-weight: 700; letter-spacing: 1.6px; text-transform: uppercase; color: #9B94D9; margin-bottom: 10px; }
    .label-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
    .label-row .label { margin-bottom: 0; }
    .pencil-btn { background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.16); color: #DDD9FF;
      border-radius: 10px; padding: 6px 12px; font-size: 13px; font-weight: 700; cursor: pointer; font-family: inherit; }
    .pencil-btn.active { background: #FFD23F; border-color: #FFD23F; color: #241a00; }
    .team-block { border: 1px solid rgba(255,255,255,0.1); border-radius: 14px; padding: 12px; margin-bottom: 12px; position: relative; }
    .team-title { font-size: 12px; font-weight: 900; color: #9B94D9; letter-spacing: 1px; margin-bottom: 8px; }
    .slot-row { display: flex; gap: 8px; }
    .player-slot { flex: 1; background: rgba(0,0,0,0.3); border: 1px dashed rgba(255,255,255,0.25); color: #C9C4F2;
      border-radius: 12px; padding: 13px 10px; font-size: 14px; font-weight: 700; cursor: pointer; font-family: inherit;
      min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .player-slot.filled { border-style: solid; border-color: rgba(255,255,255,0.18); color: #fff; }
    .player-slot .guest-tag { font-size: 10px; color: #FFB23F; font-weight: 900; margin-left: 5px; }
    .remove-team { position: absolute; top: 8px; right: 8px; background: rgba(255,255,255,0.08);
      border: 1px solid rgba(255,255,255,0.14); color: #C9C4F2; border-radius: 10px; width: 30px; height: 30px;
      font-size: 15px; cursor: pointer; }
    .ghost-btn { background: transparent; border: 1px dashed rgba(255,255,255,0.3); color: #C9C4F2;
      border-radius: 12px; padding: 11px; width: 100%; font-size: 14px; font-weight: 700; cursor: pointer; font-family: inherit; }
    .rounds-row { display: flex; align-items: center; justify-content: center; gap: 18px; }
    .round-num { font-family: 'Bungee'; font-size: 44px; color: #FFD23F; min-width: 70px; text-align: center; }
    .round-unit { font-size: 13px; color: #9B94D9; font-weight: 700; display:block; text-align:center; margin-top:-4px; }
    .stepper { background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.16); color: #fff;
      border-radius: 50%; width: 52px; height: 52px; font-size: 26px; cursor: pointer; font-weight: 700; }
    .stepper:disabled { opacity: .3; cursor: default; }
    .mode-row { display: flex; gap: 6px; margin-bottom: 14px; }
    .mode-btn { flex: 1; background: rgba(255,255,255,0.06); border: 2px solid rgba(255,255,255,0.12); color: #DDD9FF;
      border-radius: 12px; padding: 11px 4px; font-size: 11.5px; font-weight: 900; cursor: pointer; font-family: inherit; }
    .mode-btn.active { background: #7C5CFF; border-color: #7C5CFF; color: #fff; }
    .diff-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .diff-opt { background: rgba(255,255,255,0.06); border: 2px solid rgba(255,255,255,0.12); color: #DDD9FF;
      border-radius: 14px; padding: 14px 8px; font-size: 15px; font-weight: 900; cursor: pointer; font-family: 'Bungee', cursive; letter-spacing:.5px; }
    .diff-opt.d-Easy.active { background: #17B368; border-color: #35E08A; color: #fff; }
    .diff-opt.d-Medium.active { background: #5A3FE0; border-color: #7C5CFF; color: #fff; }
    .diff-opt.d-Hard.active { background: #E08A17; border-color: #FFB23F; color: #fff; }
    .diff-opt.d-Advanced.active { background: #E0356B; border-color: #FF5D8F; color: #fff; }
    .diff-desc { font-size: 12px; color: #9B94D9; text-align: center; margin-top: 10px; min-height: 16px; }
    .hc-team { margin-bottom: 12px; }
    .hc-name { font-size: 14px; font-weight: 900; color: #fff; margin-bottom: 6px; }
    .hc-opts { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
    .hc-opt { background: rgba(255,255,255,0.06); border: 2px solid rgba(255,255,255,0.12); color: #DDD9FF;
      border-radius: 10px; padding: 8px 2px; font-size: 11.5px; font-weight: 900; cursor: pointer; font-family: inherit; }
    .hc-opt.d-Easy.sel { background: #17B368; border-color: #35E08A; color: #fff; }
    .hc-opt.d-Medium.sel { background: #5A3FE0; border-color: #7C5CFF; color: #fff; }
    .hc-opt.d-Hard.sel { background: #E08A17; border-color: #FFB23F; color: #fff; }
    .hc-opt.d-Advanced.sel { background: #E0356B; border-color: #FF5D8F; color: #fff; }
    .hs-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 4px; }
    .hs-opt { background: rgba(255,255,255,0.06); border: 2px solid rgba(255,255,255,0.12); color: #DDD9FF;
      border-radius: 14px; padding: 12px 8px; cursor: pointer; font-family: inherit; text-align: center; }
    .hs-opt .hs-name { font-family: 'Bungee'; font-size: 14px; }
    .hs-opt .hs-pts { font-size: 11px; font-weight: 700; opacity: .85; margin-top: 3px; }
    .hs-opt.d-Easy.sel { background: #17B368; border-color: #35E08A; color: #fff; }
    .hs-opt.d-Medium.sel { background: #5A3FE0; border-color: #7C5CFF; color: #fff; }
    .hs-opt.d-Hard.sel { background: #E08A17; border-color: #FFB23F; color: #fff; }
    .hs-opt.d-Advanced.sel { background: #E0356B; border-color: #FF5D8F; color: #fff; }
    .big-btn { width: 100%; max-width: 480px; margin-top: 20px; border: none; border-radius: 18px; padding: 18px;
      font-family: 'Bungee'; font-size: 20px; letter-spacing: 1px; cursor: pointer;
      background: linear-gradient(180deg, #FFD23F, #F5A623); color: #241a00;
      box-shadow: 0 6px 0 #A66B00, 0 12px 24px rgba(0,0,0,.4); transition: transform .08s; }
    .big-btn:active { transform: translateY(4px); box-shadow: 0 2px 0 #A66B00; }
    .big-btn:disabled { opacity: .45; cursor: default; box-shadow: 0 6px 0 #6b5433; }
    .secondary-btn { width: 100%; max-width: 480px; margin-top: 12px; border: 1px solid rgba(255,255,255,0.2);
      border-radius: 18px; padding: 14px; font-family: 'Bungee'; font-size: 15px; letter-spacing: 1px; cursor: pointer;
      background: rgba(255,255,255,0.06); color: #DDD9FF; }
    .small-note { font-size: 12px; color: #8B84C9; margin-top: 14px; text-align: center; line-height: 1.5; }
    .warn-note { color: #FFB23F; }
    .link-btn { background: none; border: none; color: #9B94D9; text-decoration: underline; cursor: pointer; font-size: 12px; font-family: inherit; }
    .eyebrow { font-size: 12px; font-weight: 700; letter-spacing: 2px; text-transform: uppercase; color: #9B94D9; text-align: center; }
    .up-next { font-family: 'Bungee'; font-size: clamp(24px, 6.5vw, 38px); text-align: center; color: #fff; margin-top: 6px; text-shadow: 0 4px 16px rgba(0,0,0,.4); }
    .cat-chip { display: inline-block; background: linear-gradient(180deg, #7C5CFF, #5A3FE0); border-radius: 999px;
      padding: 10px 22px; font-weight: 900; font-size: 17px; color: #fff; box-shadow: 0 4px 0 #3B2A99; }
    .diff-chip { display: inline-block; background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.2);
      border-radius: 999px; padding: 6px 14px; font-weight: 700; font-size: 12px; color: #DDD9FF; margin-left: 8px; }
    .role-line { margin-top: 14px; font-size: 16px; font-weight: 900; color: #fff; text-align: center; }
    .role-line .vs { color: #9B94D9; font-weight: 700; font-size: 13px; }
    .giver-pick { display: flex; gap: 10px; margin-top: 10px; }
    .giver-btn { flex: 1; background: rgba(255,255,255,0.06); border: 2px solid rgba(255,255,255,0.14); color: #DDD9FF;
      border-radius: 14px; padding: 13px 8px; font-size: 14px; font-weight: 900; cursor: pointer; font-family: inherit;
      min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .giver-btn.sel { background: #FFD23F; border-color: #FFD23F; color: #241a00; }
    .mini-diff { font-size: 10px; font-weight: 900; letter-spacing: .5px; border-radius: 6px; padding: 2px 7px; margin-left: 8px; vertical-align: middle; }
    .mini-diff.d-Easy { background: rgba(53,224,138,.18); color: #35E08A; }
    .mini-diff.d-Medium { background: rgba(124,92,255,.22); color: #B9A8FF; }
    .mini-diff.d-Hard { background: rgba(255,178,63,.18); color: #FFB23F; }
    .mini-diff.d-Advanced { background: rgba(255,93,143,.18); color: #FF5D8F; }
    .cat-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 12px; }
    .cat-opt { background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); color: #DDD9FF;
      border-radius: 12px; padding: 10px 8px; font-size: 12.5px; font-weight: 700; cursor: pointer; font-family: inherit; }
    .cat-opt.active { background: #7C5CFF; border-color: #7C5CFF; color: #fff; }
    .hud { width: 100%; max-width: 520px; display: flex; justify-content: space-between; align-items: center; font-weight: 700; font-size: 13px; color: #B9B3E8; gap: 8px; }
    .hud .who { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .timer-wrap { position: relative; width: min(60vw, 230px); height: min(60vw, 230px); margin: 12px auto 8px; }
    .timer-num { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
      font-family: 'Bungee'; font-size: clamp(50px, 14vw, 72px); }
    .phrase-card { width: 100%; max-width: 520px; min-height: 150px; background: #fff; color: #17143a;
      border-radius: 22px; display: flex; align-items: center; justify-content: center; text-align: center;
      padding: 26px 22px; font-weight: 900; font-size: clamp(28px, 8.5vw, 46px); line-height: 1.15;
      box-shadow: 0 10px 0 rgba(0,0,0,.25), 0 20px 40px rgba(0,0,0,.35); animation: pop .18s ease; }
    @keyframes pop { from { transform: scale(.94); opacity: .4; } to { transform: scale(1); opacity: 1; } }
    @media (prefers-reduced-motion: reduce) { .phrase-card, .countdown-big { animation: none; } }
    .action-row { display: flex; gap: 12px; width: 100%; max-width: 520px; margin-top: 18px; }
    .act-btn { flex: 1; border: none; border-radius: 18px; padding: 20px 10px; font-family: 'Bungee'; font-size: 18px;
      cursor: pointer; color: #fff; transition: transform .06s; }
    .act-btn:active { transform: translateY(3px); }
    .skip-btn { background: linear-gradient(180deg, #FF5D8F, #E0356B); box-shadow: 0 5px 0 #A01C48; }
    .got-btn { background: linear-gradient(180deg, #35E08A, #17B368); box-shadow: 0 5px 0 #0B7A45; }
    .act-sub { display: block; font-family: 'Archivo'; font-weight: 700; font-size: 11px; opacity: .85; margin-top: 4px; letter-spacing: .5px; }
    .turn-score-pill { background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.14);
      border-radius: 999px; padding: 6px 16px; font-weight: 900; font-size: 15px; color: #FFD23F; flex-shrink: 0; }
    .score-row { display: flex; justify-content: space-between; align-items: center; padding: 13px 4px;
      border-bottom: 1px solid rgba(255,255,255,0.08); font-size: 16px; font-weight: 700; gap: 10px; }
    .score-row:last-child { border-bottom: none; }
    .score-row .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .score-val { font-family: 'Bungee'; font-size: 22px; color: #FFD23F; }
    .edit-ctrl { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
    .mini-step { background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.2); color: #fff;
      border-radius: 50%; width: 38px; height: 38px; font-size: 20px; font-weight: 900; cursor: pointer; }
    .edit-val { font-family: 'Bungee'; font-size: 22px; color: #FFD23F; min-width: 44px; text-align: center; }
    .leader { color: #35E08A; font-size: 11px; font-weight: 900; letter-spacing: 1px; margin-left: 8px; }
    .countdown-big { font-family: 'Bungee'; font-size: 110px; color: #FFD23F; text-shadow: 0 8px 0 #B8860B, 0 16px 40px rgba(0,0,0,.5); animation: pop .3s ease; }
    .winner-name { font-family: 'Bungee'; font-size: clamp(28px, 7.5vw, 46px); color: #FFD23F; text-align: center; text-shadow: 0 4px 0 #B8860B, 0 10px 26px rgba(0,0,0,.5); }
    .confetti { position: absolute; top: -10px; font-size: 22px; animation: fall linear forwards; }
    @keyframes fall { to { transform: translateY(110vh) rotate(720deg); opacity: .8; } }
    .game-footer { display: flex; gap: 22px; justify-content: center; margin-top: 26px; }
    .footer-btn { background: none; border: none; color: #7A74B8; font-size: 13px; font-weight: 700;
      cursor: pointer; font-family: inherit; padding: 8px 10px; }
    .footer-btn:active { color: #C9C4F2; }
    .confirm-overlay { position: fixed; inset: 0; background: rgba(8,6,25,0.78); display: flex;
      align-items: center; justify-content: center; z-index: 50; padding: 24px; }
    .confirm-box { background: #1E1A45; border: 1px solid rgba(255,255,255,0.18); border-radius: 20px;
      padding: 26px 22px; width: 100%; max-width: 380px; text-align: center; box-shadow: 0 20px 60px rgba(0,0,0,.6);
      max-height: 80vh; overflow-y: auto; }
    .confirm-title { font-family: 'Bungee'; font-size: 20px; color: #FFD23F; margin-bottom: 8px; }
    .confirm-text { font-size: 14px; color: #C9C4F2; line-height: 1.5; margin-bottom: 20px; }
    .confirm-row { display: flex; gap: 10px; }
    .confirm-btn { flex: 1; border: none; border-radius: 14px; padding: 14px 8px; font-family: 'Bungee';
      font-size: 14px; cursor: pointer; }
    .confirm-cancel { background: rgba(255,255,255,0.1); color: #DDD9FF; border: 1px solid rgba(255,255,255,0.2); }
    .confirm-go { background: linear-gradient(180deg, #FF5D8F, #E0356B); color: #fff; box-shadow: 0 4px 0 #A01C48; }
    .pick-list { text-align: left; max-height: 44vh; overflow-y: auto; margin-bottom: 14px; }
    .pick-item { display: block; width: 100%; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.14);
      color: #fff; border-radius: 12px; padding: 12px 14px; font-size: 15px; font-weight: 700; cursor: pointer;
      font-family: inherit; margin-bottom: 7px; text-align: left; }
    .pick-item:disabled { opacity: .35; cursor: default; }
    .pick-item .tag { float: right; font-size: 11px; color: #9B94D9; font-weight: 700; }
    .new-row { display: flex; gap: 8px; margin-bottom: 8px; }
    .new-input { flex: 1; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.18); color: #fff;
      border-radius: 12px; padding: 12px 14px; font-size: 16px; font-family: inherit; font-weight: 700; outline: none; min-width: 0; }
    .new-input:focus { border-color: #FFD23F; }
    .add-btn { background: #FFD23F; border: none; color: #241a00; border-radius: 12px; padding: 0 16px;
      font-weight: 900; font-size: 14px; cursor: pointer; font-family: inherit; }
    .lb-tabs { display: flex; gap: 6px; width: 100%; max-width: 480px; margin-top: 16px; }
    .lb-tab { flex: 1; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); color: #C9C4F2;
      border-radius: 12px; padding: 10px 4px; font-size: 11.5px; font-weight: 900; cursor: pointer; font-family: inherit; }
    .lb-tab.active { background: #FFD23F; border-color: #FFD23F; color: #241a00; }
    .lb-row { padding: 12px 4px; border-bottom: 1px solid rgba(255,255,255,0.08); }
    .lb-row:last-child { border-bottom: none; }
    .lb-top { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
    .lb-name { font-size: 16px; font-weight: 900; color: #fff; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .lb-rank { color: #FFD23F; font-family: 'Bungee'; margin-right: 8px; font-size: 14px; }
    .lb-rating { font-family: 'Bungee'; font-size: 20px; color: #FFD23F; flex-shrink: 0; }
    .lb-rating.unranked { color: #7A74B8; font-size: 12px; font-family: 'Archivo'; font-weight: 700; }
    .lb-sub { font-size: 12px; color: #9B94D9; font-weight: 700; margin-top: 4px; line-height: 1.5; }
    .mvp-card { width: 100%; max-width: 480px; margin-top: 16px; background: linear-gradient(180deg, rgba(255,210,63,.16), rgba(255,210,63,.06));
      border: 1px solid rgba(255,210,63,.4); border-radius: 18px; padding: 16px; text-align: center; }
    .mvp-title { font-size: 11px; font-weight: 900; letter-spacing: 2px; color: #FFD23F; }
    .mvp-name { font-family: 'Bungee'; font-size: 24px; color: #fff; margin-top: 4px; }
    .mvp-sub { font-size: 12px; color: #C9C4F2; font-weight: 700; margin-top: 3px; }
  `;

  /* ============================= RENDER ============================= */
  const timerPct = timeLeft / turnSeconds;
  const ringColor = timerPct > 0.34 ? "#35E08A" : timeLeft > 10 ? "#FFD23F" : "#FF5D8F";
  const R = 100, C = 2 * Math.PI * R;

  const effScores = teams.map((t, i) => displayedScore(t, i));
  const sortedTeams = teams.map((t, i) => ({ ...t, i, eff: effScores[i] })).sort((a, b) => b.eff - a.eff);
  const topScore = sortedTeams[0]?.eff ?? 0;
  const winners = sortedTeams.filter((t) => t.eff === topScore);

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
      {teams.map((t, i) => (
        <div className="score-row" key={i}>
          <span className="name">
            {teamLabel(t)}{showMic && i === teamIdx ? "  🎤" : ""}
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
    <div className="cp-root">
      <style>{css}</style>

      {/* ================= CONFIRM DIALOG ================= */}
      {confirmAction && (
        <div className="confirm-overlay" onClick={() => setConfirmAction(null)}>
          <div className="confirm-box" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-title">
              {confirmAction === "restart" ? "Restart game?" : confirmAction === "end" ? "End game?" : "Reset all stats?"}
            </div>
            <div className="confirm-text">
              {confirmAction === "restart"
                ? "Scores reset to zero and the game starts over at Round 1 with the same teams and settings."
                : confirmAction === "end"
                ? "The game ends and you'll go back to the setup screen. Turn stats already played are kept, but no game win is awarded."
                : "Every leaderboard, record, and lifetime stat is permanently erased. The player roster is kept. This cannot be undone."}
            </div>
            <div className="confirm-row">
              <button className="confirm-btn confirm-cancel" onClick={() => setConfirmAction(null)}>Cancel</button>
              <button className="confirm-btn confirm-go"
                onClick={() => (confirmAction === "restart" ? beginGame() : confirmAction === "end" ? endToSetup() : resetStats())}>
                {confirmAction === "restart" ? "Restart" : confirmAction === "end" ? "End game" : "Reset stats"}
              </button>
            </div>
          </div>
        </div>
      )}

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
                  const name = (newName.trim() || "Guest").slice(0, 18);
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

      {/* ================= SETUP ================= */}
      {screen === "setup" && (
        <>
          <div style={{ marginTop: 10 }}>
            <div className="cp-logo">CATCH THAT PHRASE</div>
            <div className="cp-sub">Say it. Act it. Just don't say the words on the card.</div>
          </div>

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
              </div>
            ))}
            {teams.length < 6 && (
              <button className="ghost-btn" onClick={addTeam}>+ Add team</button>
            )}
          </div>

          <div className="panel">
            <div className="label">Game type</div>
            <div className="mode-row">
              <button className={"mode-btn" + (diffMode === "same" ? " active" : "")} onClick={() => setDiffMode("same")}>CLASSIC</button>
              <button className={"mode-btn" + (diffMode === "handicap" ? " active" : "")} onClick={() => setDiffMode("handicap")}>HANDICAP</button>
              <button className={"mode-btn" + (diffMode === "highstakes" ? " active" : "")} onClick={() => setDiffMode("highstakes")}>HIGH STAKES</button>
            </div>
            {diffMode === "same" && (
              <>
                <div className="diff-grid">
                  {DIFFICULTIES.map((d) => (
                    <button key={d} className={`diff-opt d-${d}` + (d === difficulty ? " active" : "")}
                      onClick={() => setDifficulty(d)}>{d}</button>
                  ))}
                </div>
                <div className="diff-desc">{DIFF_DESC[difficulty] || ""}</div>
              </>
            )}
            {diffMode === "handicap" && (
              <>
                {teams.map((t, i) => (
                  <div className="hc-team" key={i}>
                    <div className="hc-name">{teamLabel(t)}</div>
                    <div className="hc-opts">
                      {DIFFICULTIES.map((d) => (
                        <button key={d} className={`hc-opt d-${d}` + (t.diff === d ? " sel" : "")}
                          onClick={() => setTeamDiff(i, d)}>{d}</button>
                      ))}
                    </div>
                  </div>
                ))}
                <div className="diff-desc">Each team plays its own level all game — same category every round keeps it fair.</div>
              </>
            )}
            {diffMode === "highstakes" && (
              <div className="diff-desc" style={{ textAlign: "left", lineHeight: 1.6 }}>
                Risk it for points: before every turn, each team picks a difficulty.
                Correct answers are worth <b>Easy 1 · Medium 2 · Hard 3 · Advanced 5</b> points.
                Skips after the free one cost <b>1 / 1 / 2 / 3</b>. Go easy for volume, or gamble hard for the comeback.
              </div>
            )}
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
            {totalRounds % 2 === 1 && (
              <div className="small-note warn-note">Heads up: with an odd round count, one player gives clues more often than their teammate. An even number keeps roles balanced.</div>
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
            <div className="small-note">{MIN_SECONDS} to {MAX_SECONDS} seconds, in 10-second steps. Applies to every turn in the game.</div>
          </div>

          <button className="big-btn" onClick={beginGame} disabled={!canStart}>START GAME</button>
          {!canStart && <div className="small-note warn-note">Every team needs 2 players before you can start.</div>}

          <button className="secondary-btn" onClick={() => { setLbTab("players"); setScreen("leaderboard"); }}>🏆 LEADERBOARDS</button>

          <div className="small-note">
            {totalPhraseCount.toLocaleString()} phrases · {CATEGORIES.length} categories × {DIFFICULTIES.length} difficulty levels · {usedCount} played so far{" "}
            {usedCount > 0 && (
              <button className="link-btn" onClick={refreshPhrases}>Refresh phrase pool</button>
            )}
          </div>
        </>
      )}

      {/* ================= LEADERBOARD ================= */}
      {screen === "leaderboard" && (
        <>
          <div style={{ marginTop: 10 }}>
            <div className="cp-logo">🏆 LEADERBOARDS</div>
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
                    <span className="lb-name">
                      {p.qualified && <span className="lb-rank">#{idx + 1}</span>}{p.name}
                    </span>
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
                  <div className="lb-sub">skips · −{p.penaltyPoints} penalty point{p.penaltyPoints === 1 ? "" : "s"} taken</div>
                </div>
              ))}
            </div>
          )}

          {lbTab === "records" && (
            <div className="panel">
              <div className="label">Record book</div>
              {!stats.recordBook.bestTurn && <div className="small-note">No records yet — set one tonight.</div>}
              {stats.recordBook.bestTurn && (
                <div className="lb-row">
                  <div className="lb-top">
                    <span className="lb-name">🔥 Best turn ever</span>
                    <span className="lb-rating">{stats.recordBook.bestTurn.corrects}</span>
                  </div>
                  <div className="lb-sub">
                    correct in one turn — {stats.recordBook.bestTurn.giver} giving to {stats.recordBook.bestTurn.guesser}<br />
                    {stats.recordBook.bestTurn.category} · {stats.recordBook.bestTurn.difficulty} · {stats.recordBook.bestTurn.mode} · {stats.recordBook.bestTurn.date}
                  </div>
                </div>
              )}
            </div>
          )}

          <button className="big-btn" onClick={() => setScreen("setup")}>BACK TO SETUP</button>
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
            <div className="up-next">{teamLabel(curTeam)}</div>
            <div style={{ marginTop: 14 }}>
              <span className="cat-chip">{roundCategory}</span>
              {diffMode !== "highstakes" && <span className="diff-chip">{activeDiff}</span>}
            </div>
            {round === 1 ? (
              <div style={{ maxWidth: 380, margin: "0 auto" }}>
                <div className="role-line" style={{ marginTop: 18 }}>Who's giving clues first?</div>
                <div className="giver-pick">
                  {[0, 1].map((idx) => (
                    <button key={idx} className={"giver-btn" + (curTeam.firstGiver === idx ? " sel" : "")}
                      onClick={() => setFirstGiver(teamIdx, idx)}>
                      {curTeam.firstGiver === idx ? "🎤 " : ""}{curTeam.players[idx].name}
                    </button>
                  ))}
                </div>
                <div className="small-note">Roles swap automatically every round.</div>
              </div>
            ) : (
              <div className="role-line">
                🎤 {curGiver?.name} gives <span className="vs">·</span> 👂 {curGuesser?.name} guesses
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
          <div className="eyebrow">{curGiver?.name} gives · {curGuesser?.name} guesses</div>
          <div className="countdown-big" key={count}>{count === 0 ? "GO!" : count}</div>
        </div>
      )}

      {/* ================= PLAY ================= */}
      {screen === "play" && curTeam && (
        <>
          <div className="hud">
            <span className="who">🎤 {curGiver?.name} → {curGuesser?.name} · R{round} · {activeDiff}</span>
            <span className="turn-score-pill">Turn: {turnScore > 0 ? "+" : ""}{turnScore}</span>
          </div>

          <div className="timer-wrap">
            <svg viewBox="0 0 220 220" style={{ width: "100%", height: "100%", transform: "rotate(-90deg)" }}>
              <circle cx="110" cy="110" r={R} stroke="rgba(255,255,255,0.1)" strokeWidth="14" fill="none" />
              <circle cx="110" cy="110" r={R} stroke={ringColor} strokeWidth="14" fill="none"
                strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - timerPct)}
                style={{ transition: "stroke-dashoffset 1s linear, stroke .4s" }} />
            </svg>
            <div className="timer-num" style={{ color: ringColor }}>{timeLeft}</div>
          </div>

          <div className="phrase-card" key={phraseKey}>{phrase}</div>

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
            <div className="up-next">{teamLabel(curTeam)}</div>
            <div style={{ fontFamily: "'Bungee'", fontSize: 60, color: turnScore >= 0 ? "#35E08A" : "#FF5D8F", marginTop: 8 }}>
              {turnScore > 0 ? "+" : ""}{turnScore}
            </div>
            <div className="cp-sub">
              {turnCounts.correct} correct · {turnCounts.skips} skip{turnCounts.skips === 1 ? "" : "s"}{turnCounts.skips > 0 ? " (first one free)" : ""}
              {diffMode === "highstakes" ? ` · ${activeDiff} (+${ptsPer}/correct)` : ""}
            </div>
            <div className="cp-sub">🎤 {curGiver?.name} → 👂 {curGuesser?.name}</div>
          </div>

          <Scoreboard label="Scoreboard (after this turn)" showDiffs />

          <button className="big-btn" onClick={advance}>
            {teamIdx < teams.length - 1 ? `NEXT UP: ${teamLabel(teams[teamIdx + 1]).toUpperCase()}` : round < totalRounds ? `START ROUND ${round + 1}` : "FINAL RESULTS"}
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
            <div className="winner-name">{winners.map((w) => teamLabel(w)).join(" & ")}</div>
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
            <button className="link-btn" onClick={endToSetup}>Change teams or settings</button>
            {" · "}
            <button className="link-btn" onClick={refreshPhrases}>Refresh phrase pool</button>
          </div>
        </>
      )}
    </div>
  );
}
