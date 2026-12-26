import React, { useState, useEffect, useRef, useCallback } from "react";
import PHRASES from "./phrases.json";

/* Categories and difficulties are derived from the data file.
   Add a category or difficulty tier in phrases.json and it appears here automatically. */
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
const DIFF_SHORT = { Easy: "E", Medium: "M", Hard: "H", Advanced: "A" };

const MIN_SECONDS = 30;
const MAX_SECONDS = 120;

/* ============================= PERSISTENCE ============================= */
const USED_KEY = "ctp_used_v1";
const SETTINGS_KEY = "ctp_settings_v2";

const loadUsed = () => {
  try {
    const raw = localStorage.getItem(USED_KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw);
    const out = {};
    for (const k in obj) out[k] = new Set(obj[k]);
    return out;
  } catch (e) { return {}; }
};
const saveUsed = (used) => {
  try {
    const obj = {};
    for (const k in used) obj[k] = [...used[k]];
    localStorage.setItem(USED_KEY, JSON.stringify(obj));
  } catch (e) {}
};
const loadSettings = () => {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
};
const saveSettings = (s) => {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (e) {}
};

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
    /* alternating tick / tock clicks; louder & sharper when urgent */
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

/* ============================= APP ============================= */
export default function App() {
  const saved = loadSettings();
  const [screen, setScreen] = useState("setup");
  const [teams, setTeams] = useState(() => {
    if (saved?.teamNames?.length >= 2) {
      return saved.teamNames.map((n, i) => ({
        name: n, score: 0,
        diff: DIFFICULTIES.includes(saved?.teamDiffs?.[i]) ? saved.teamDiffs[i] : "Medium",
      }));
    }
    return [
      { name: "Team 1", score: 0, diff: "Medium" },
      { name: "Team 2", score: 0, diff: "Medium" },
    ];
  });
  const [totalRounds, setTotalRounds] = useState(saved?.totalRounds ?? 3);
  const [turnSeconds, setTurnSeconds] = useState(() => {
    const s = saved?.turnSeconds ?? 60;
    return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, s));
  });
  const [difficulty, setDifficulty] = useState(
    DIFFICULTIES.includes(saved?.difficulty) ? saved.difficulty : "Medium"
  );
  const [handicap, setHandicap] = useState(saved?.handicap ?? false);
  const [round, setRound] = useState(1);
  const [teamIdx, setTeamIdx] = useState(0);
  const [roundCategory, setRoundCategory] = useState(CATEGORIES[0]);
  const [usedCategories, setUsedCategories] = useState([]);
  const [usedPhrases, setUsedPhrases] = useState(loadUsed);
  const [phrase, setPhrase] = useState("");
  const [timeLeft, setTimeLeft] = useState(60);
  const [turnScore, setTurnScore] = useState(0);
  const [stats, setStats] = useState({ correct: 0, skips: 0 });
  const [freeSkipUsed, setFreeSkipUsed] = useState(false);
  const [count, setCount] = useState(3);
  const [phraseKey, setPhraseKey] = useState(0);
  const [recycledNote, setRecycledNote] = useState(false);
  const [confirmAction, setConfirmAction] = useState(null); // null | "restart" | "end"
  const [editScores, setEditScores] = useState(false);
  const sounds = useSounds();
  const timeLeftRef = useRef(60);

  /* difficulty in effect for the team currently playing */
  const activeDiff = handicap ? (teams[teamIdx]?.diff || "Medium") : difficulty;

  /* persist settings + used phrases whenever they change */
  useEffect(() => {
    saveSettings({
      teamNames: teams.map((t) => t.name),
      teamDiffs: teams.map((t) => t.diff),
      totalRounds, turnSeconds, difficulty, handicap,
    });
  }, [teams, totalRounds, turnSeconds, difficulty, handicap]);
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

  const beginGame = () => {
    sounds.unlock();
    setTeams((t) => t.map((tm) => ({ ...tm, score: 0 })));
    setRound(1); setTeamIdx(0);
    setEditScores(false); setConfirmAction(null);
    const cat = pickRandomCategory([]);
    setRoundCategory(cat); setUsedCategories([cat]);
    setScreen("preturn");
  };

  const endToSetup = () => {
    setEditScores(false); setConfirmAction(null);
    setRound(1); setTeamIdx(0);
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
        setTurnScore(0); setStats({ correct: 0, skips: 0 }); setFreeSkipUsed(false);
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
        // eases from ~950ms at full time down to ~360ms at 10s remaining
        const frac = (tl - 10) / Math.max(1, turnSeconds - 10);
        return 360 + 590 * frac;
      }
      // final 10s: ramps hard, ~340ms at 10s down to ~115ms at 1s
      return 90 + 25 * tl;
    };
    const loop = () => {
      if (stopped) return;
      const tl = timeLeftRef.current;
      sounds.tickTock(alt, tl <= 10);
      alt = !alt;
      timer = setTimeout(loop, nextInterval());
    };
    timer = setTimeout(loop, 250);
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [screen, turnSeconds]); // eslint-disable-line

  const handleCorrect = () => {
    sounds.correct();
    setTurnScore((s) => s + 1);
    setStats((st) => ({ ...st, correct: st.correct + 1 }));
    nextPhrase();
  };

  const handleSkip = () => {
    sounds.skip();
    if (freeSkipUsed) setTurnScore((s) => s - 1);
    setFreeSkipUsed(true);
    setStats((st) => ({ ...st, skips: st.skips + 1 }));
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

  const refreshPhrases = () => {
    setUsedPhrases({});
    setRecycledNote(false);
    try { localStorage.removeItem(USED_KEY); } catch (e) {}
  };

  /* ---------- score editing ---------- */
  /* On the turn-end screen the current team's banked score hasn't been applied yet,
     so edits to that team adjust turnScore; everything else edits the banked score. */
  const bumpScore = (i, delta) => {
    if (screen === "turnend" && i === teamIdx) {
      setTurnScore((s) => s + delta);
    } else {
      setTeams((prev) => prev.map((t, j) => (j === i ? { ...t, score: t.score + delta } : t)));
    }
  };
  const displayedScore = (t, i) =>
    t.score + (screen === "turnend" && i === teamIdx ? turnScore : 0);

  /* ---------- team management ---------- */
  const setTeamName = (i, name) => setTeams((t) => t.map((tm, j) => (j === i ? { ...tm, name } : tm)));
  const setTeamDiff = (i, diff) => setTeams((t) => t.map((tm, j) => (j === i ? { ...tm, diff } : tm)));
  const addTeam = () => setTeams((t) => (t.length < 6 ? [...t, { name: `Team ${t.length + 1}`, score: 0, diff: "Medium" }] : t));
  const removeTeam = (i) => setTeams((t) => (t.length > 2 ? t.filter((_, j) => j !== i) : t));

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
    .team-row { display: flex; gap: 8px; margin-bottom: 8px; align-items: center; }
    .team-input { flex: 1; background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.14); color: #fff;
      border-radius: 12px; padding: 12px 14px; font-size: 16px; font-family: inherit; font-weight: 700; outline: none; min-width: 0; }
    .team-input:focus { border-color: #FFD23F; }
    .icon-btn { background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.14); color: #C9C4F2;
      border-radius: 12px; width: 44px; height: 44px; font-size: 20px; cursor: pointer; flex-shrink: 0; }
    .ghost-btn { background: transparent; border: 1px dashed rgba(255,255,255,0.3); color: #C9C4F2;
      border-radius: 12px; padding: 11px; width: 100%; font-size: 14px; font-weight: 700; cursor: pointer; font-family: inherit; }
    .rounds-row { display: flex; align-items: center; justify-content: center; gap: 18px; }
    .round-num { font-family: 'Bungee'; font-size: 44px; color: #FFD23F; min-width: 70px; text-align: center; }
    .round-unit { font-size: 13px; color: #9B94D9; font-weight: 700; display:block; text-align:center; margin-top:-4px; }
    .stepper { background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.16); color: #fff;
      border-radius: 50%; width: 52px; height: 52px; font-size: 26px; cursor: pointer; font-weight: 700; }
    .stepper:disabled { opacity: .3; cursor: default; }
    .mode-row { display: flex; gap: 8px; margin-bottom: 14px; }
    .mode-btn { flex: 1; background: rgba(255,255,255,0.06); border: 2px solid rgba(255,255,255,0.12); color: #DDD9FF;
      border-radius: 12px; padding: 11px 6px; font-size: 13px; font-weight: 900; cursor: pointer; font-family: inherit; }
    .mode-btn.active { background: #7C5CFF; border-color: #7C5CFF; color: #fff; }
    .diff-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .diff-opt { background: rgba(255,255,255,0.06); border: 2px solid rgba(255,255,255,0.12); color: #DDD9FF;
      border-radius: 14px; padding: 14px 8px; font-size: 15px; font-weight: 900; cursor: pointer; font-family: 'Bungee', cursive; letter-spacing:.5px; }
    .diff-opt.d-Easy.active { background: #17B368; border-color: #35E08A; color: #fff; }
    .diff-opt.d-Medium.active { background: #5A3FE0; border-color: #7C5CFF; color: #fff; }
    .diff-opt.d-Hard.active { background: #E08A17; border-color: #FFB23F; color: #fff; }
    .diff-opt.d-Advanced.active { background: #E0356B; border-color: #FF5D8F; color: #fff; }
    .diff-opt.active { background: #5A3FE0; border-color: #7C5CFF; color: #fff; }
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
    .big-btn { width: 100%; max-width: 480px; margin-top: 20px; border: none; border-radius: 18px; padding: 18px;
      font-family: 'Bungee'; font-size: 20px; letter-spacing: 1px; cursor: pointer;
      background: linear-gradient(180deg, #FFD23F, #F5A623); color: #241a00;
      box-shadow: 0 6px 0 #A66B00, 0 12px 24px rgba(0,0,0,.4); transition: transform .08s; }
    .big-btn:active { transform: translateY(4px); box-shadow: 0 2px 0 #A66B00; }
    .small-note { font-size: 12px; color: #8B84C9; margin-top: 14px; text-align: center; line-height: 1.5; }
    .link-btn { background: none; border: none; color: #9B94D9; text-decoration: underline; cursor: pointer; font-size: 12px; font-family: inherit; }
    .eyebrow { font-size: 12px; font-weight: 700; letter-spacing: 2px; text-transform: uppercase; color: #9B94D9; text-align: center; }
    .up-next { font-family: 'Bungee'; font-size: clamp(30px, 8vw, 44px); text-align: center; color: #fff; margin-top: 6px; text-shadow: 0 4px 16px rgba(0,0,0,.4); }
    .cat-chip { display: inline-block; background: linear-gradient(180deg, #7C5CFF, #5A3FE0); border-radius: 999px;
      padding: 10px 22px; font-weight: 900; font-size: 17px; color: #fff; box-shadow: 0 4px 0 #3B2A99; }
    .diff-chip { display: inline-block; background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.2);
      border-radius: 999px; padding: 6px 14px; font-weight: 700; font-size: 12px; color: #DDD9FF; margin-left: 8px; }
    .mini-diff { font-size: 10px; font-weight: 900; letter-spacing: .5px; border-radius: 6px; padding: 2px 7px; margin-left: 8px; vertical-align: middle; }
    .mini-diff.d-Easy { background: rgba(53,224,138,.18); color: #35E08A; }
    .mini-diff.d-Medium { background: rgba(124,92,255,.22); color: #B9A8FF; }
    .mini-diff.d-Hard { background: rgba(255,178,63,.18); color: #FFB23F; }
    .mini-diff.d-Advanced { background: rgba(255,93,143,.18); color: #FF5D8F; }
    .cat-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 12px; }
    .cat-opt { background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); color: #DDD9FF;
      border-radius: 12px; padding: 10px 8px; font-size: 12.5px; font-weight: 700; cursor: pointer; font-family: inherit; }
    .cat-opt.active { background: #7C5CFF; border-color: #7C5CFF; color: #fff; }
    .hud { width: 100%; max-width: 520px; display: flex; justify-content: space-between; align-items: center; font-weight: 700; font-size: 13px; color: #B9B3E8; }
    .timer-wrap { position: relative; width: min(64vw, 240px); height: min(64vw, 240px); margin: 14px auto 8px; }
    .timer-num { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
      font-family: 'Bungee'; font-size: clamp(52px, 15vw, 76px); }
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
      border-radius: 999px; padding: 6px 16px; font-weight: 900; font-size: 15px; color: #FFD23F; }
    .score-row { display: flex; justify-content: space-between; align-items: center; padding: 13px 4px;
      border-bottom: 1px solid rgba(255,255,255,0.08); font-size: 17px; font-weight: 700; gap: 10px; }
    .score-row:last-child { border-bottom: none; }
    .score-row .name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .score-val { font-family: 'Bungee'; font-size: 22px; color: #FFD23F; }
    .edit-ctrl { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
    .mini-step { background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.2); color: #fff;
      border-radius: 50%; width: 38px; height: 38px; font-size: 20px; font-weight: 900; cursor: pointer; }
    .edit-val { font-family: 'Bungee'; font-size: 22px; color: #FFD23F; min-width: 44px; text-align: center; }
    .leader { color: #35E08A; font-size: 11px; font-weight: 900; letter-spacing: 1px; margin-left: 8px; }
    .countdown-big { font-family: 'Bungee'; font-size: 120px; color: #FFD23F; text-shadow: 0 8px 0 #B8860B, 0 16px 40px rgba(0,0,0,.5); animation: pop .3s ease; }
    .winner-name { font-family: 'Bungee'; font-size: clamp(34px, 9vw, 52px); color: #FFD23F; text-align: center; text-shadow: 0 4px 0 #B8860B, 0 10px 26px rgba(0,0,0,.5); }
    .confetti { position: absolute; top: -10px; font-size: 22px; animation: fall linear forwards; }
    @keyframes fall { to { transform: translateY(110vh) rotate(720deg); opacity: .8; } }
    .game-footer { display: flex; gap: 22px; justify-content: center; margin-top: 26px; }
    .footer-btn { background: none; border: none; color: #7A74B8; font-size: 13px; font-weight: 700;
      cursor: pointer; font-family: inherit; padding: 8px 10px; }
    .footer-btn:active { color: #C9C4F2; }
    .confirm-overlay { position: fixed; inset: 0; background: rgba(8,6,25,0.78); display: flex;
      align-items: center; justify-content: center; z-index: 50; padding: 24px; }
    .confirm-box { background: #1E1A45; border: 1px solid rgba(255,255,255,0.18); border-radius: 20px;
      padding: 26px 22px; width: 100%; max-width: 360px; text-align: center; box-shadow: 0 20px 60px rgba(0,0,0,.6); }
    .confirm-title { font-family: 'Bungee'; font-size: 20px; color: #FFD23F; margin-bottom: 8px; }
    .confirm-text { font-size: 14px; color: #C9C4F2; line-height: 1.5; margin-bottom: 20px; }
    .confirm-row { display: flex; gap: 10px; }
    .confirm-btn { flex: 1; border: none; border-radius: 14px; padding: 14px 8px; font-family: 'Bungee';
      font-size: 14px; cursor: pointer; }
    .confirm-cancel { background: rgba(255,255,255,0.1); color: #DDD9FF; border: 1px solid rgba(255,255,255,0.2); }
    .confirm-go { background: linear-gradient(180deg, #FF5D8F, #E0356B); color: #fff; box-shadow: 0 4px 0 #A01C48; }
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
            {t.name}{showMic && i === teamIdx ? "  🎤" : ""}
            {showDiffs && handicap && <span className={`mini-diff d-${t.diff}`}>{t.diff.toUpperCase()}</span>}
          </span>
          {editScores ? (
            <span className="edit-ctrl">
              <button className="mini-step" onClick={() => bumpScore(i, -1)} aria-label={`Minus one for ${t.name}`}>−</button>
              <span className="edit-val">{displayedScore(t, i)}</span>
              <button className="mini-step" onClick={() => bumpScore(i, 1)} aria-label={`Plus one for ${t.name}`}>+</button>
            </span>
          ) : (
            <span className="score-val">{displayedScore(t, i)}</span>
          )}
        </div>
      ))}
      {editScores && <div className="small-note" style={{ marginTop: 8 }}>Tap − / + to correct any team's score, then Done.</div>}
    </div>
  );

  const GameFooter = () => (
    <div className="game-footer">
      <button className="footer-btn" onClick={() => setConfirmAction("restart")}>↻ Restart game</button>
      <button className="footer-btn" onClick={() => setConfirmAction("end")}>✕ End game</button>
    </div>
  );

  return (
    <div className="cp-root">
      <style>{css}</style>

      {/* ================= CONFIRM DIALOG ================= */}
      {confirmAction && (
        <div className="confirm-overlay" onClick={() => setConfirmAction(null)}>
          <div className="confirm-box" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-title">{confirmAction === "restart" ? "Restart game?" : "End game?"}</div>
            <div className="confirm-text">
              {confirmAction === "restart"
                ? "Scores reset to zero and the game starts over at Round 1 with the same teams and settings."
                : "The game ends and you'll go back to the setup screen. Scores will be lost."}
            </div>
            <div className="confirm-row">
              <button className="confirm-btn confirm-cancel" onClick={() => setConfirmAction(null)}>Cancel</button>
              <button className="confirm-btn confirm-go"
                onClick={() => (confirmAction === "restart" ? beginGame() : endToSetup())}>
                {confirmAction === "restart" ? "Restart" : "End game"}
              </button>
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
            <div className="label">Teams</div>
            {teams.map((t, i) => (
              <div className="team-row" key={i}>
                <input className="team-input" value={t.name} maxLength={20}
                  onChange={(e) => setTeamName(i, e.target.value)} />
                {teams.length > 2 && (
                  <button className="icon-btn" onClick={() => removeTeam(i)} aria-label={`Remove ${t.name}`}>×</button>
                )}
              </div>
            ))}
            {teams.length < 6 && (
              <button className="ghost-btn" onClick={addTeam}>+ Add team</button>
            )}
          </div>

          <div className="panel">
            <div className="label">Difficulty</div>
            <div className="mode-row">
              <button className={"mode-btn" + (!handicap ? " active" : "")} onClick={() => setHandicap(false)}>
                SAME FOR ALL
              </button>
              <button className={"mode-btn" + (handicap ? " active" : "")} onClick={() => setHandicap(true)}>
                HANDICAP (PER TEAM)
              </button>
            </div>
            {!handicap ? (
              <>
                <div className="diff-grid">
                  {DIFFICULTIES.map((d) => (
                    <button key={d} className={`diff-opt d-${d}` + (d === difficulty ? " active" : "")}
                      onClick={() => setDifficulty(d)}>{d}</button>
                  ))}
                </div>
                <div className="diff-desc">{DIFF_DESC[difficulty] || ""}</div>
              </>
            ) : (
              <>
                {teams.map((t, i) => (
                  <div className="hc-team" key={i}>
                    <div className="hc-name">{t.name}</div>
                    <div className="hc-opts">
                      {DIFFICULTIES.map((d) => (
                        <button key={d} className={`hc-opt d-${d}` + (t.diff === d ? " sel" : "")}
                          onClick={() => setTeamDiff(i, d)}>{d}</button>
                      ))}
                    </div>
                  </div>
                ))}
                <div className="diff-desc">Each team plays its own level — same category every round keeps it fair.</div>
              </>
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

          <button className="big-btn" onClick={beginGame}>START GAME</button>

          <div className="small-note">
            {totalPhraseCount.toLocaleString()} phrases · {CATEGORIES.length} categories × {DIFFICULTIES.length} difficulty levels · {usedCount} played so far{" "}
            {usedCount > 0 && (
              <button className="link-btn" onClick={refreshPhrases}>Refresh phrase pool</button>
            )}
          </div>
        </>
      )}

      {/* ================= PRE-TURN ================= */}
      {screen === "preturn" && (
        <>
          <div style={{ marginTop: 24, textAlign: "center" }}>
            <div className="eyebrow">Round {round} of {totalRounds} · Up next</div>
            <div className="up-next">{teams[teamIdx].name}</div>
            <div style={{ marginTop: 16 }}>
              <span className="cat-chip">{roundCategory}</span>
              <span className="diff-chip">{activeDiff}</span>
            </div>
          </div>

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
          <div className="small-note">Hand the phone to {teams[teamIdx].name}'s clue-giver. First skip is free — every skip after that costs 1 point.</div>
          <GameFooter />
        </>
      )}

      {/* ================= COUNTDOWN ================= */}
      {screen === "countdown" && (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: "70vh" }}>
          <div className="eyebrow">{teams[teamIdx].name} — get ready</div>
          <div className="countdown-big" key={count}>{count === 0 ? "GO!" : count}</div>
        </div>
      )}

      {/* ================= PLAY ================= */}
      {screen === "play" && (
        <>
          <div className="hud">
            <span>{teams[teamIdx].name} · R{round}/{totalRounds} · {activeDiff}</span>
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
              <span className="act-sub">{freeSkipUsed ? "−1 point" : "free skip left"}</span>
            </button>
            <button className="act-btn got-btn" onClick={handleCorrect}>
              GOT IT
              <span className="act-sub">+1 point</span>
            </button>
          </div>

          {recycledNote && (
            <div className="small-note">Heads up: this category and difficulty's phrases have all been played once, so repeats are possible. Use "Refresh phrase pool" after the game for a clean slate.</div>
          )}
          <GameFooter />
        </>
      )}

      {/* ================= TURN END ================= */}
      {screen === "turnend" && (
        <>
          <div style={{ marginTop: 30, textAlign: "center" }}>
            <div className="eyebrow">Time's up!</div>
            <div className="up-next">{teams[teamIdx].name}</div>
            <div style={{ fontFamily: "'Bungee'", fontSize: 60, color: turnScore >= 0 ? "#35E08A" : "#FF5D8F", marginTop: 8 }}>
              {turnScore > 0 ? "+" : ""}{turnScore}
            </div>
            <div className="cp-sub">{stats.correct} correct · {stats.skips} skip{stats.skips === 1 ? "" : "s"}{stats.skips > 0 ? " (first one free)" : ""}</div>
          </div>

          <Scoreboard label="Scoreboard (after this turn)" showDiffs />

          <button className="big-btn" onClick={advance}>
            {teamIdx < teams.length - 1 ? `NEXT UP: ${teams[teamIdx + 1].name.toUpperCase()}` : round < totalRounds ? `START ROUND ${round + 1}` : "FINAL RESULTS"}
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
            <div className="eyebrow">{winners.length > 1 ? "It's a tie!" : "Champion"}</div>
            <div className="winner-name">{winners.map((w) => w.name).join(" & ")}</div>
          </div>

          <Scoreboard label="Final scores" showDiffs />

          <button className="big-btn" onClick={beginGame}>PLAY AGAIN (SAME TEAMS)</button>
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
