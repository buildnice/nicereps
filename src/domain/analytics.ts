import { bodyweight } from '../../assets/catalog/bodyweight.ts';
import type { Db, Value } from '../data/db.ts';
import * as q from '../data/queries.ts';
import type { DistanceUnit, Mode, SetType, WeightUnit } from '../data/queries.ts';
import { addDays, convert, e1rm, isDate, isWorkingSet, kg, personalBests, weekdays, wholeIn } from './rules.ts';
import { checkInLine, getWorkout } from './workouts.ts';

const LB_TO_KG = 0.45359237;

const dayNum = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 86400000);
// 1970-01-05 (dayNum 4) is a Monday, so ISO Mon-Sun weeks are contiguous integer buckets.
const isoWeek = (date: string) => Math.floor((dayNum(date) - 4) / 7);
const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

const checkDate = (date: string) => {
  if (!isDate(date)) throw new Error(`Invalid date: ${date}`);
};

const formatClock = (seconds: number) => {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0');
  return `${h ? `${h}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
};

const escapeLike = (word: string) => `%${word.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;

const loadBodyWeights = (db: Db) => {
  const entries = db
    .all(
      "SELECT m.date, m.value, m.unit FROM measurement m JOIN measurement_series s ON s.id = m.series_id WHERE s.preset = 'body-weight' ORDER BY m.date, m.rowid",
    )
    .map((r) => ({ date: r.date as string, kg: kg({ weight: r.value as number, unit: r.unit as WeightUnit }) }));
  return (date: string): number => {
    if (!entries.length) return 0;
    let lo = 0;
    let hi = entries.length - 1;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (entries[mid].date <= date) {
        best = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return entries[best].kg;
  };
};

// Matches bodyWeightOn() inside a single SQL query using measurement_series_date(series_id, date).
const bwKgSql = (dateExpr: string) => `COALESCE(
  (SELECT m.value * CASE WHEN m.unit = 'lb' THEN ${LB_TO_KG} ELSE 1.0 END
   FROM measurement m
   WHERE m.series_id = (SELECT id FROM measurement_series WHERE preset = 'body-weight')
     AND m.date <= ${dateExpr}
   ORDER BY m.date DESC, m.rowid DESC LIMIT 1),
  (SELECT m.value * CASE WHEN m.unit = 'lb' THEN ${LB_TO_KG} ELSE 1.0 END
   FROM measurement m
   WHERE m.series_id = (SELECT id FROM measurement_series WHERE preset = 'body-weight')
   ORDER BY m.date ASC, m.rowid ASC LIMIT 1),
  0
)`;

const minutesOf = (startedAt: string, finishedAt: string | null) =>
  finishedAt ? Math.max(0, Math.round((Date.parse(finishedAt) - Date.parse(startedAt)) / 60000)) : 0;

// ---------------------------------------------------------------------------
// 1. Training Streaks & Consistency
// ---------------------------------------------------------------------------

export type Consistency = {
  currentStreak: number;
  longestStreak: number;
  weeklyGoal: number;
  workoutsThisWeek: number;
  workoutsMonth: number;
  workoutsAll: number;
  workingSetsMonth: number;
  avgMinutes: number;
  avgPerWeek: number;
  activeDays: number;
};

export const consistency = (db: Db, today: string, weeklyGoal = 3): Consistency => {
  checkDate(today);
  if (!Number.isInteger(weeklyGoal) || weeklyGoal < 1) throw new Error(`Weekly goal must be at least 1: ${weeklyGoal}`);

  const rows = db.all(
    'SELECT date, started_at, finished_at FROM workout WHERE finished_at IS NOT NULL AND date <= ? ORDER BY date ASC',
    [today],
  );
  if (!rows.length) {
    return {
      currentStreak: 0,
      longestStreak: 0,
      weeklyGoal,
      workoutsThisWeek: 0,
      workoutsMonth: 0,
      workoutsAll: 0,
      workingSetsMonth: 0,
      avgMinutes: 0,
      avgPerWeek: 0,
      activeDays: 0,
    };
  }

  const thisWeek = isoWeek(today);
  const monthFrom = addDays(today, -29);
  const weekCounts = new Map<number, number>();
  const days = new Set<string>();
  let workoutsMonth = 0;
  let durSum = 0;
  let durCount = 0;

  for (const r of rows) {
    const date = r.date as string;
    const wk = isoWeek(date);
    weekCounts.set(wk, (weekCounts.get(wk) ?? 0) + 1);
    days.add(date);
    if (date >= monthFrom) workoutsMonth++;
    const mins = (Date.parse(r.finished_at as string) - Date.parse(r.started_at as string)) / 60000;
    if (Math.round(mins) > 0) {
      durSum += mins;
      durCount++;
    }
  }

  const qualifying = new Set<number>();
  for (const [wk, count] of weekCounts) if (count >= weeklyGoal) qualifying.add(wk);

  let currentStreak = 0;
  for (let wk = qualifying.has(thisWeek) ? thisWeek : thisWeek - 1; qualifying.has(wk); wk--) currentStreak++;

  const sortedQualifying = [...qualifying].sort((a, b) => a - b);
  let longestStreak = 0;
  let run = 0;
  for (let i = 0; i < sortedQualifying.length; i++) {
    run = i > 0 && sortedQualifying[i] === sortedQualifying[i - 1] + 1 ? run + 1 : 1;
    if (run > longestStreak) longestStreak = run;
  }

  const firstWeek = isoWeek(rows[0].date as string);
  const weeksSpan = Math.max(1, thisWeek - firstWeek + 1);

  const setRow = db.all(
    `SELECT COUNT(*) AS count
     FROM workout_set s
     JOIN workout_exercise we ON we.id = s.workout_exercise_id
     JOIN workout w ON w.id = we.workout_id
     WHERE w.finished_at IS NOT NULL AND w.date >= ? AND w.date <= ?
       AND s.completed = 1 AND s.type != 'warm-up'`,
    [monthFrom, today],
  )[0];

  return {
    currentStreak,
    longestStreak,
    weeklyGoal,
    workoutsThisWeek: weekCounts.get(thisWeek) ?? 0,
    workoutsMonth,
    workoutsAll: rows.length,
    workingSetsMonth: (setRow?.count as number) ?? 0,
    avgMinutes: durCount ? Math.round(durSum / durCount) : 0,
    avgPerWeek: round1(rows.length / weeksSpan),
    activeDays: days.size,
  };
};

// ---------------------------------------------------------------------------
// 2. Muscle Balance, Delta & Recovery Freshness
// ---------------------------------------------------------------------------

export type MuscleInsight = {
  muscle: string;
  sets: number;
  previousSets: number;
  delta: number;
  lastDate: string | null;
  daysSince: number | null;
  status: 'worked' | 'recovering' | 'fresh';
  exercises: { exercise: string; sets: number }[];
};

export type BalanceRatio = {
  label: string;
  leftLabel: string;
  rightLabel: string;
  leftSets: number;
  rightSets: number;
  ratio: number | null;
};

export type MuscleAnalysis = {
  range: 'week' | 'month' | 'all';
  from: string;
  to: string;
  muscles: MuscleInsight[];
  balances: BalanceRatio[];
};

const pushMuscles = new Set(['chest', 'shoulders', 'triceps']);
const pullMuscles = new Set(['lats', 'middle back', 'lower back', 'back', 'traps', 'biceps', 'forearms']);
const upperMuscles = new Set(['chest', 'shoulders', 'triceps', 'lats', 'middle back', 'lower back', 'back', 'traps', 'biceps', 'forearms', 'neck']);
const lowerMuscles = new Set(['quadriceps', 'quads', 'hamstrings', 'glutes', 'calves', 'adductors', 'abductors']);

export const muscleAnalysis = (db: Db, today: string, range: 'week' | 'month' | 'all' = 'week'): MuscleAnalysis => {
  checkDate(today);
  if (range !== 'week' && range !== 'month' && range !== 'all') throw new Error(`Range must be week, month or all: ${range}`);

  const days = range === 'week' ? 7 : range === 'month' ? 30 : 0;
  const from = days ? addDays(today, 1 - days) : '0000-01-01';
  const scanFrom = days ? addDays(today, 1 - days * 2) : '0000-01-01';

  const rows = db.all(
    `SELECT m.muscle, e.name AS exercise,
            SUM(CASE WHEN w.date >= ? THEN CASE WHEN m.role = 'primary' THEN 1.0 ELSE 0.5 END ELSE 0 END) AS cur_sets,
            SUM(CASE WHEN w.date < ? THEN CASE WHEN m.role = 'primary' THEN 1.0 ELSE 0.5 END ELSE 0 END) AS prev_sets,
            MAX(w.date) AS last_date
     FROM workout w
     JOIN workout_exercise we ON we.workout_id = w.id
     JOIN exercise e ON e.id = we.exercise_id
     JOIN workout_exercise_muscle m ON m.workout_exercise_id = we.id
     JOIN workout_set s ON s.workout_exercise_id = we.id
     WHERE w.finished_at IS NOT NULL AND w.date >= ? AND w.date <= ?
       AND s.completed = 1 AND s.type != 'warm-up'
     GROUP BY m.muscle, e.name`,
    [from, from, scanFrom, today],
  );

  const byMuscle = new Map<string, { sets: number; previousSets: number; lastDate: string | null; exercises: { exercise: string; sets: number }[] }>();
  for (const r of rows) {
    const muscle = r.muscle as string;
    const cur = r.cur_sets as number;
    const prev = days ? (r.prev_sets as number) : 0;
    const last = r.last_date as string | null;
    const entry = byMuscle.get(muscle) ?? { sets: 0, previousSets: 0, lastDate: null, exercises: [] };
    entry.sets += cur;
    entry.previousSets += prev;
    if (last && (!entry.lastDate || last > entry.lastDate)) entry.lastDate = last;
    if (cur > 0) entry.exercises.push({ exercise: r.exercise as string, sets: cur });
    byMuscle.set(muscle, entry);
  }

  const todayNum = dayNum(today);
  const muscles: MuscleInsight[] = [...byMuscle.entries()]
    .map(([muscle, info]) => {
      const daysSince = info.lastDate ? todayNum - dayNum(info.lastDate) : null;
      const status: MuscleInsight['status'] = daysSince == null || daysSince >= 4 ? 'fresh' : daysSince >= 2 ? 'recovering' : 'worked';
      info.exercises.sort((a, b) => b.sets - a.sets || a.exercise.localeCompare(b.exercise));
      return {
        muscle,
        sets: info.sets,
        previousSets: days ? info.previousSets : 0,
        delta: days ? info.sets - info.previousSets : 0,
        lastDate: info.lastDate,
        daysSince,
        status,
        exercises: info.exercises,
      };
    })
    .sort((a, b) => b.sets - a.sets || b.previousSets - a.previousSets || a.muscle.localeCompare(b.muscle));

  const sumGroup = (group: Set<string>) =>
    muscles.reduce((sum, m) => (group.has(m.muscle.toLowerCase()) ? sum + m.sets : sum), 0);

  const balance = (label: string, leftLabel: string, rightLabel: string, leftGroup: Set<string>, rightGroup: Set<string>): BalanceRatio => {
    const leftSets = sumGroup(leftGroup);
    const rightSets = sumGroup(rightGroup);
    return { label, leftLabel, rightLabel, leftSets, rightSets, ratio: rightSets > 0 ? round2(leftSets / rightSets) : null };
  };

  return {
    range,
    from,
    to: today,
    muscles,
    balances: [
      balance('Push / Pull', 'Push', 'Pull', pushMuscles, pullMuscles),
      balance('Upper / Lower', 'Upper', 'Lower', upperMuscles, lowerMuscles),
    ],
  };
};

// ---------------------------------------------------------------------------
// 3. Check-In / Readiness Trends & Insights
// ---------------------------------------------------------------------------

export type ReadinessPoint = {
  workoutId: string;
  date: string;
  name: string;
  sleep: number | null;
  feel: number | null;
  energy: number | null;
  volume: number;
};

export type ReadinessSummary = {
  count: number;
  avgSleep: number | null;
  avgFeel: number | null;
  avgEnergy: number | null;
  points: ReadinessPoint[];
  highReadinessAvgVolume: number | null;
  lowReadinessAvgVolume: number | null;
};

export const readinessSummary = (db: Db, today: string, days = 90): ReadinessSummary => {
  checkDate(today);
  if (!Number.isInteger(days) || days < 1) throw new Error(`Days must be at least 1: ${days}`);

  const from = addDays(today, 1 - days);
  const workouts = db.all(
    `SELECT w.id, w.date, w.name, w.sleep, w.feel, w.energy, ${bwKgSql('w.date')} AS bw_kg
     FROM workout w
     WHERE w.finished_at IS NOT NULL AND w.date >= ? AND w.date <= ?
       AND (w.sleep IS NOT NULL OR w.feel IS NOT NULL OR w.energy IS NOT NULL)
     ORDER BY w.date ASC, w.started_at ASC`,
    [from, today],
  );

  if (!workouts.length) {
    return { count: 0, avgSleep: null, avgFeel: null, avgEnergy: null, points: [], highReadinessAvgVolume: null, lowReadinessAvgVolume: null };
  }

  const ids = JSON.stringify(workouts.map((w) => w.id));
  const bwByWorkout = new Map(workouts.map((w) => [w.id as string, w.bw_kg as number]));
  const setRows = db.all(
    `SELECT we.workout_id, e.source,
            COALESCE(SUM(s.weight * CASE WHEN s.unit = 'lb' THEN ${LB_TO_KG} ELSE 1.0 END * s.reps), 0) AS added_vol,
            COALESCE(SUM(s.reps), 0) AS working_reps
     FROM workout_exercise we
     JOIN exercise e ON e.id = we.exercise_id
     JOIN workout_set s ON s.workout_exercise_id = we.id
     WHERE we.workout_id IN (SELECT value FROM json_each(?))
       AND e.mode = 'reps' AND s.completed = 1 AND s.type != 'warm-up'
     GROUP BY we.workout_id, e.source`,
    [ids],
  );

  const volByWorkout = new Map<string, number>();
  for (const r of setRows) {
    const id = r.workout_id as string;
    const isBw = !!(r.source && bodyweight.has(r.source as string));
    const vol = (r.added_vol as number) + (isBw ? (bwByWorkout.get(id) ?? 0) * (r.working_reps as number) : 0);
    volByWorkout.set(id, (volByWorkout.get(id) ?? 0) + vol);
  }

  let sleepSum = 0;
  let sleepN = 0;
  let feelSum = 0;
  let feelN = 0;
  let energySum = 0;
  let energyN = 0;
  const highVols: number[] = [];
  const lowVols: number[] = [];

  const points: ReadinessPoint[] = workouts.map((w) => {
    const id = w.id as string;
    const sleep = w.sleep as number | null;
    const feel = w.feel as number | null;
    const energy = w.energy as number | null;
    const vol = volByWorkout.get(id) ?? 0;

    if (sleep != null) {
      sleepSum += sleep;
      sleepN++;
    }
    if (feel != null) {
      feelSum += feel;
      feelN++;
    }
    if (energy != null) {
      energySum += energy;
      energyN++;
    }

    if (vol > 0) {
      const ratings = [sleep, feel, energy].filter((v): v is number => v != null);
      const score = ratings.reduce((a, b) => a + b, 0) / ratings.length;
      if (score >= 4) highVols.push(vol);
      else if (score <= 2.5) lowVols.push(vol);
    }

    return { workoutId: id, date: w.date as string, name: w.name as string, sleep, feel, energy, volume: vol };
  });

  const comparable = highVols.length >= 1 && lowVols.length >= 1;
  const avg = (xs: number[]) => round1(xs.reduce((a, b) => a + b, 0) / xs.length);

  return {
    count: points.length,
    avgSleep: sleepN ? round1(sleepSum / sleepN) : null,
    avgFeel: feelN ? round1(feelSum / feelN) : null,
    avgEnergy: energyN ? round1(energySum / energyN) : null,
    points,
    highReadinessAvgVolume: comparable ? avg(highVols) : null,
    lowReadinessAvgVolume: comparable ? avg(lowVols) : null,
  };
};

// ---------------------------------------------------------------------------
// 4. Fast Batched Lift Analytics & PR Timeline
// ---------------------------------------------------------------------------

export type PrMilestone = {
  date: string;
  workoutId: string;
  workoutName: string;
  kind: 'weight' | 'e1rm' | 'hold';
  weight: number;
  unit: WeightUnit;
  reps: number;
  duration: number | null;
  value: number;
  bodyWeight: number;
};

export type LiftDeepStats = {
  volumeTrend: { date: string; value: number }[];
  repsTrend: { date: string; value: number }[];
  rpeTrend: { date: string; value: number }[];
  avgRpe: number | null;
  totalWorkingSets: number;
  totalReps: number;
  totalVolume: number;
  prTimeline: PrMilestone[];
};

export const liftAnalytics = (db: Db, exerciseId: string): LiftDeepStats => {
  const rows = db.all(
    `SELECT w.id AS workout_id, w.date, w.name AS workout_name,
            e.mode, e.source,
            s.weight, s.unit, s.reps, s.duration, s.rpe
     FROM workout_set s
     JOIN workout_exercise we ON we.id = s.workout_exercise_id
     JOIN workout w ON w.id = we.workout_id
     JOIN exercise e ON e.id = we.exercise_id
     WHERE we.exercise_id = ? AND w.finished_at IS NOT NULL
       AND s.completed = 1 AND s.type != 'warm-up'
     ORDER BY w.date ASC, w.started_at ASC, we.position ASC, s.position ASC`,
    [exerciseId],
  );

  if (!rows.length) {
    return { volumeTrend: [], repsTrend: [], rpeTrend: [], avgRpe: null, totalWorkingSets: 0, totalReps: 0, totalVolume: 0, prTimeline: [] };
  }

  const mode = rows[0].mode as Mode;
  const isBw = !!(rows[0].source && bodyweight.has(rows[0].source as string));
  const bwOn = isBw ? loadBodyWeights(db) : () => 0;

  type SessionSet = { weight: number; unit: WeightUnit; reps: number; duration: number | null; rpe: number | null };
  const sessions: { workoutId: string; date: string; workoutName: string; sets: SessionSet[] }[] = [];
  const byWorkout = new Map<string, (typeof sessions)[number]>();

  for (const r of rows) {
    const workoutId = r.workout_id as string;
    let session = byWorkout.get(workoutId);
    if (!session) {
      session = { workoutId, date: r.date as string, workoutName: r.workout_name as string, sets: [] };
      byWorkout.set(workoutId, session);
      sessions.push(session);
    }
    session.sets.push({
      weight: r.weight as number,
      unit: r.unit as WeightUnit,
      reps: r.reps as number,
      duration: r.duration as number | null,
      rpe: r.rpe as number | null,
    });
  }

  const volumeTrend: { date: string; value: number }[] = [];
  const repsTrend: { date: string; value: number }[] = [];
  const rpeTrend: { date: string; value: number }[] = [];
  const prTimeline: PrMilestone[] = [];

  let totalWorkingSets = 0;
  let totalReps = 0;
  let totalVolume = 0;
  let totalRpeSum = 0;
  let totalRpeCount = 0;

  let bestWeightKg = 0;
  let bestWeightReps = 0;
  let bestE1rmScore = 0;
  let bestHold = 0;

  for (const session of sessions) {
    const bw = bwOn(session.date);
    let sessionVol = 0;
    let sessionReps = 0;
    let sessionRpeSum = 0;
    let sessionRpeCount = 0;

    let topWeight: { set: SessionSet; wKg: number } | null = null;
    let topE1rm: { set: SessionSet; score: number; loadKg: number } | null = null;
    let topHold: { set: SessionSet; duration: number } | null = null;

    for (const s of session.sets) {
      totalWorkingSets++;
      totalReps += s.reps;
      sessionReps += s.reps;

      if (s.rpe != null) {
        sessionRpeSum += s.rpe;
        sessionRpeCount++;
        totalRpeSum += s.rpe;
        totalRpeCount++;
      }

      if (mode === 'reps') {
        const wKg = kg(s);
        const loadKg = wKg + bw;
        sessionVol += loadKg * s.reps;

        if (s.reps > 0) {
          if (s.weight > 0 && (!topWeight || wKg > topWeight.wKg || (wKg === topWeight.wKg && s.reps > topWeight.set.reps))) {
            topWeight = { set: s, wKg };
          }
          if (loadKg > 0) {
            const score = loadKg * (30 + s.reps);
            if (!topE1rm || score > topE1rm.score) topE1rm = { set: s, score, loadKg };
          }
        }
      } else if (mode === 'duration') {
        const dur = s.duration ?? 0;
        if (dur > 0 && (!topHold || dur > topHold.duration)) topHold = { set: s, duration: dur };
      }
    }

    totalVolume += sessionVol;
    if (sessionVol > 0) volumeTrend.push({ date: session.date, value: sessionVol });
    if (sessionReps > 0) repsTrend.push({ date: session.date, value: sessionReps });
    if (sessionRpeCount > 0) rpeTrend.push({ date: session.date, value: round1(sessionRpeSum / sessionRpeCount) });

    // Push e1rm before weight so reversing yields newest-first with weight before e1rm on the same session.
    if (topE1rm && topE1rm.score > bestE1rmScore) {
      bestE1rmScore = topE1rm.score;
      prTimeline.push({
        date: session.date,
        workoutId: session.workoutId,
        workoutName: session.workoutName,
        kind: 'e1rm',
        weight: topE1rm.set.weight,
        unit: topE1rm.set.unit,
        reps: topE1rm.set.reps,
        duration: topE1rm.set.duration,
        value: e1rm(topE1rm.loadKg, topE1rm.set.reps),
        bodyWeight: bw,
      });
    }
    if (topWeight && (topWeight.wKg > bestWeightKg || (topWeight.wKg === bestWeightKg && topWeight.set.reps > bestWeightReps))) {
      bestWeightKg = topWeight.wKg;
      bestWeightReps = topWeight.set.reps;
      prTimeline.push({
        date: session.date,
        workoutId: session.workoutId,
        workoutName: session.workoutName,
        kind: 'weight',
        weight: topWeight.set.weight,
        unit: topWeight.set.unit,
        reps: topWeight.set.reps,
        duration: topWeight.set.duration,
        value: topWeight.wKg,
        bodyWeight: bw,
      });
    }
    if (topHold && topHold.duration > bestHold) {
      bestHold = topHold.duration;
      prTimeline.push({
        date: session.date,
        workoutId: session.workoutId,
        workoutName: session.workoutName,
        kind: 'hold',
        weight: topHold.set.weight,
        unit: topHold.set.unit,
        reps: topHold.set.reps,
        duration: topHold.duration,
        value: topHold.duration,
        bodyWeight: 0,
      });
    }
  }

  prTimeline.reverse();

  return {
    volumeTrend,
    repsTrend,
    rpeTrend,
    avgRpe: totalRpeCount ? round1(totalRpeSum / totalRpeCount) : null,
    totalWorkingSets,
    totalReps,
    totalVolume,
    prTimeline,
  };
};

export type FastLiftRow = {
  id: string;
  name: string;
  mode: Mode;
  note: string | null;
  sessions: number;
  lastDate: string;
  bestWeight: number | null;
  bestWeightUnit: WeightUnit;
  bestWeightReps: number;
  bestE1rm: number | null;
  bestE1rmWithBw: boolean;
  longestHold: number | null;
};

export const fastLiftSummaries = (db: Db): FastLiftRow[] => {
  const rows = db.all(
    `SELECT e.id, e.name, e.mode, e.source, e.note,
            w.id AS workout_id, w.date,
            s.weight, s.unit, s.reps, s.duration
     FROM workout_set s
     JOIN workout_exercise we ON we.id = s.workout_exercise_id
     JOIN workout w ON w.id = we.workout_id
     JOIN exercise e ON e.id = we.exercise_id
     WHERE w.finished_at IS NOT NULL AND s.completed = 1 AND s.type != 'warm-up'
       AND e.mode IN ('reps', 'duration')
     ORDER BY w.date ASC, w.started_at ASC, we.position ASC, s.position ASC`,
  );

  if (!rows.length) return [];

  const hasBw = rows.some((r) => r.source && bodyweight.has(r.source as string));
  const bwOn = hasBw ? loadBodyWeights(db) : () => 0;

  type Acc = {
    row: FastLiftRow;
    workouts: Set<string>;
    bestWeightKg: number;
    bestE1rmScore: number;
  };
  const lifts = new Map<string, Acc>();

  for (const r of rows) {
    const id = r.id as string;
    const mode = r.mode as Mode;
    const date = r.date as string;
    let acc = lifts.get(id);
    if (!acc) {
      acc = {
        row: {
          id,
          name: r.name as string,
          mode,
          note: r.note as string | null,
          sessions: 0,
          lastDate: date,
          bestWeight: null,
          bestWeightUnit: 'kg',
          bestWeightReps: 0,
          bestE1rm: null,
          bestE1rmWithBw: false,
          longestHold: null,
        },
        workouts: new Set<string>(),
        bestWeightKg: 0,
        bestE1rmScore: 0,
      };
      lifts.set(id, acc);
    }

    acc.workouts.add(r.workout_id as string);
    if (date > acc.row.lastDate) acc.row.lastDate = date;

    if (mode === 'reps') {
      const weight = r.weight as number;
      const unit = r.unit as WeightUnit;
      const reps = r.reps as number;
      if (reps > 0) {
        const wKg = kg({ weight, unit });
        if (weight > 0 && (wKg > acc.bestWeightKg || (wKg === acc.bestWeightKg && reps > acc.row.bestWeightReps))) {
          acc.bestWeightKg = wKg;
          acc.row.bestWeight = weight;
          acc.row.bestWeightUnit = unit;
          acc.row.bestWeightReps = reps;
        }
        const bw = r.source && bodyweight.has(r.source as string) ? bwOn(date) : 0;
        const loadKg = wKg + bw;
        if (loadKg > 0) {
          const score = loadKg * (30 + reps);
          if (score > acc.bestE1rmScore) {
            acc.bestE1rmScore = score;
            acc.row.bestE1rm = e1rm(loadKg, reps);
            acc.row.bestE1rmWithBw = bw > 0;
          }
        }
      }
    } else if (mode === 'duration') {
      const duration = r.duration as number | null;
      if (duration && duration > (acc.row.longestHold ?? 0)) acc.row.longestHold = duration;
    }
  }

  return [...lifts.values()]
    .map((acc) => ({ ...acc.row, sessions: acc.workouts.size }))
    .sort((a, b) => b.lastDate.localeCompare(a.lastDate) || a.name.localeCompare(b.name));
};

// ---------------------------------------------------------------------------
// 5. Full History Search & Monthly Calendar Browser
// ---------------------------------------------------------------------------

export type WorkoutListItem = {
  id: string;
  name: string;
  date: string;
  startedAt: string;
  finishedAt: string;
  minutes: number;
  workingSets: number;
  volume: number;
  exerciseNames: string[];
  note: string | null;
  hasCheckIn: boolean;
};

export const searchWorkouts = (
  db: Db,
  opts?: { query?: string; yearMonth?: string; limit?: number; offset?: number },
): WorkoutListItem[] => {
  const where = ['w.finished_at IS NOT NULL'];
  const params: Value[] = [];

  if (opts?.yearMonth != null) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(opts.yearMonth)) throw new Error(`Invalid yearMonth: ${opts.yearMonth}`);
    where.push('w.date >= ? AND w.date <= ?');
    params.push(`${opts.yearMonth}-01`, `${opts.yearMonth}-31`);
  }

  const words = (opts?.query ?? '').split(/\s+/).filter(Boolean).map(escapeLike);
  for (const pattern of words) {
    where.push(
      `(LOWER(w.name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(w.note, '')) LIKE ? ESCAPE '\\' OR EXISTS (
          SELECT 1 FROM workout_exercise we JOIN exercise e ON e.id = we.exercise_id
          WHERE we.workout_id = w.id AND LOWER(e.name) LIKE ? ESCAPE '\\'
        ))`,
    );
    params.push(pattern, pattern, pattern);
  }

  const limit = opts?.limit ?? -1;
  const offset = opts?.offset ?? 0;

  const workouts = db.all(
    `SELECT w.id, w.name, w.date, w.started_at, w.finished_at, w.note,
            (w.sleep IS NOT NULL OR w.feel IS NOT NULL OR w.energy IS NOT NULL) AS has_check_in,
            ${bwKgSql('w.date')} AS bw_kg
     FROM workout w
     WHERE ${where.join(' AND ')}
     ORDER BY w.date DESC, w.started_at DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  if (!workouts.length) return [];

  const ids = JSON.stringify(workouts.map((w) => w.id));
  const detailRows = db.all(
    `SELECT we.workout_id, e.name, e.source,
            COUNT(CASE WHEN s.completed = 1 AND s.type != 'warm-up' THEN 1 END) AS working_sets,
            COALESCE(SUM(CASE WHEN e.mode = 'reps' AND s.completed = 1 AND s.type != 'warm-up'
              THEN s.weight * CASE WHEN s.unit = 'lb' THEN ${LB_TO_KG} ELSE 1.0 END * s.reps ELSE 0 END), 0) AS added_vol,
            COALESCE(SUM(CASE WHEN e.mode = 'reps' AND s.completed = 1 AND s.type != 'warm-up'
              THEN s.reps ELSE 0 END), 0) AS working_reps
     FROM workout_exercise we
     JOIN exercise e ON e.id = we.exercise_id
     LEFT JOIN workout_set s ON s.workout_exercise_id = we.id
     WHERE we.workout_id IN (SELECT value FROM json_each(?))
     GROUP BY we.id
     ORDER BY we.workout_id, we.position`,
    [ids],
  );

  const bwByWorkout = new Map(workouts.map((w) => [w.id as string, w.bw_kg as number]));
  const agg = new Map<string, { workingSets: number; volume: number; exerciseNames: string[] }>();
  for (const r of detailRows) {
    const id = r.workout_id as string;
    let entry = agg.get(id);
    if (!entry) {
      entry = { workingSets: 0, volume: 0, exerciseNames: [] };
      agg.set(id, entry);
    }
    const name = r.name as string;
    if (!entry.exerciseNames.includes(name)) entry.exerciseNames.push(name);
    entry.workingSets += r.working_sets as number;
    const isBw = !!(r.source && bodyweight.has(r.source as string));
    entry.volume += (r.added_vol as number) + (isBw ? (bwByWorkout.get(id) ?? 0) * (r.working_reps as number) : 0);
  }

  return workouts.map((w) => {
    const id = w.id as string;
    const startedAt = w.started_at as string;
    const finishedAt = w.finished_at as string;
    const stats = agg.get(id);
    return {
      id,
      name: w.name as string,
      date: w.date as string,
      startedAt,
      finishedAt,
      minutes: minutesOf(startedAt, finishedAt),
      workingSets: stats?.workingSets ?? 0,
      volume: stats?.volume ?? 0,
      exerciseNames: stats?.exerciseNames ?? [],
      note: w.note as string | null,
      hasCheckIn: w.has_check_in === 1,
    };
  });
};

export type MonthSummary = { month: string; workouts: number; workingSets: number; volume: number };

export const historyMonths = (db: Db): MonthSummary[] => {
  const monthRows = db.all(
    'SELECT substr(date, 1, 7) AS month, COUNT(*) AS workouts FROM workout WHERE finished_at IS NOT NULL GROUP BY month ORDER BY month DESC',
  );
  if (!monthRows.length) return [];

  const setRows = db.all(
    `SELECT w.date, e.source,
            COUNT(*) AS working_sets,
            COALESCE(SUM(CASE WHEN e.mode = 'reps'
              THEN s.weight * CASE WHEN s.unit = 'lb' THEN ${LB_TO_KG} ELSE 1.0 END * s.reps ELSE 0 END), 0) AS added_vol,
            COALESCE(SUM(CASE WHEN e.mode = 'reps' THEN s.reps ELSE 0 END), 0) AS working_reps
     FROM workout w
     JOIN workout_exercise we ON we.workout_id = w.id
     JOIN exercise e ON e.id = we.exercise_id
     JOIN workout_set s ON s.workout_exercise_id = we.id
     WHERE w.finished_at IS NOT NULL AND s.completed = 1 AND s.type != 'warm-up'
     GROUP BY w.date, e.source`,
  );

  const hasBw = setRows.some((r) => r.source && bodyweight.has(r.source as string));
  const bwOn = hasBw ? loadBodyWeights(db) : () => 0;

  const byMonth = new Map<string, { workingSets: number; volume: number }>();
  for (const r of setRows) {
    const date = r.date as string;
    const month = date.slice(0, 7);
    const entry = byMonth.get(month) ?? { workingSets: 0, volume: 0 };
    entry.workingSets += r.working_sets as number;
    const isBw = !!(r.source && bodyweight.has(r.source as string));
    entry.volume += (r.added_vol as number) + (isBw ? bwOn(date) * (r.working_reps as number) : 0);
    byMonth.set(month, entry);
  }

  return monthRows.map((r) => {
    const month = r.month as string;
    const stats = byMonth.get(month);
    return {
      month,
      workouts: r.workouts as number,
      workingSets: stats?.workingSets ?? 0,
      volume: stats?.volume ?? 0,
    };
  });
};

export type CalendarMonthDay = {
  date: string;
  day: number;
  inMonth: boolean;
  sets: number;
  workouts: number;
  plannedName: string | null;
  plannedDone: boolean;
};

export const calendarMonth = (db: Db, year: number, month: number, today: string): CalendarMonthDay[] => {
  if (!Number.isInteger(year) || year < 1900 || year > 9999) throw new Error(`Invalid year: ${year}`);
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new Error(`Month must be 1 to 12: ${month}`);
  checkDate(today);

  const ym = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
  const firstOfMonth = `${ym}-01`;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const leading = (new Date(`${firstOfMonth}T00:00:00Z`).getUTCDay() + 6) % 7;
  const totalDays = leading + daysInMonth <= 35 ? 35 : 42;
  const gridStart = addDays(firstOfMonth, -leading);
  const gridEnd = addDays(gridStart, totalDays - 1);

  const countRows = db.all(
    `SELECT w.date,
            COUNT(DISTINCT w.id) AS workouts,
            COUNT(CASE WHEN s.completed = 1 AND s.type != 'warm-up' THEN 1 END) AS sets
     FROM workout w
     LEFT JOIN workout_exercise we ON we.workout_id = w.id
     LEFT JOIN workout_set s ON s.workout_exercise_id = we.id
     WHERE w.finished_at IS NOT NULL AND w.date >= ? AND w.date <= ?
     GROUP BY w.date`,
    [gridStart, gridEnd],
  );
  const counts = new Map(countRows.map((r) => [r.date as string, { workouts: r.workouts as number, sets: r.sets as number }]));

  const hasPlanWindow = gridEnd >= today;
  const weekly = hasPlanWindow ? Object.fromEntries(q.schedule(db).map((s) => [s.weekday, s.name])) : {};
  const planFrom = gridStart > today ? gridStart : today;
  const changes = hasPlanWindow ? new Map(q.scheduleChanges(db, planFrom, gridEnd).map((c) => [c.date, c.template?.name ?? null])) : new Map<string, string | null>();

  const monthPrefix = `${ym}-`;
  return Array.from({ length: totalDays }, (_, i) => {
    const date = addDays(gridStart, i);
    const info = counts.get(date);
    const workouts = info?.workouts ?? 0;
    const sets = info?.sets ?? 0;
    let plannedName: string | null = null;
    if (date >= today) {
      if (changes.has(date)) plannedName = changes.get(date) ?? null;
      else plannedName = weekly[weekdays[new Date(`${date}T00:00:00Z`).getUTCDay()]] ?? null;
    }
    return {
      date,
      day: Number(date.slice(8, 10)),
      inMonth: date.startsWith(monthPrefix),
      sets,
      workouts,
      plannedName,
      plannedDone: !!plannedName && workouts > 0,
    };
  });
};

// ---------------------------------------------------------------------------
// 6. Session Delta & Plain-Text Workout Formatter
// ---------------------------------------------------------------------------

export type WorkoutDelta = {
  prevWorkoutId: string;
  prevDate: string;
  prevName: string;
  volumeDiff: number;
  setsDiff: number;
};

export const workoutDelta = (db: Db, workoutId: string): WorkoutDelta | null => {
  const cur = db.all(
    `SELECT w.id, w.template_id, w.name, w.date, w.started_at, ${bwKgSql('w.date')} AS bw_kg FROM workout w WHERE w.id = ?`,
    [workoutId],
  )[0];
  if (!cur) throw new Error(`Not found: ${workoutId}`);

  const templateId = cur.template_id as string | null;
  const name = cur.name as string;
  const date = cur.date as string;
  const startedAt = cur.started_at as string;

  const prev = templateId
    ? db.all(
        `SELECT w.id, w.date, w.name, ${bwKgSql('w.date')} AS bw_kg
         FROM workout w
         WHERE w.id != ? AND w.finished_at IS NOT NULL AND (w.date, w.started_at) < (?, ?)
           AND (w.template_id = ? OR (w.template_id IS NULL AND LOWER(w.name) = LOWER(?)))
         ORDER BY w.date DESC, w.started_at DESC LIMIT 1`,
        [workoutId, date, startedAt, templateId, name],
      )[0]
    : db.all(
        `SELECT w.id, w.date, w.name, ${bwKgSql('w.date')} AS bw_kg
         FROM workout w
         WHERE w.id != ? AND w.finished_at IS NOT NULL AND (w.date, w.started_at) < (?, ?)
           AND LOWER(w.name) = LOWER(?)
         ORDER BY w.date DESC, w.started_at DESC LIMIT 1`,
        [workoutId, date, startedAt, name],
      )[0];

  if (!prev) return null;

  const prevId = prev.id as string;
  const bwByWorkout = new Map<string, number>([
    [workoutId, cur.bw_kg as number],
    [prevId, prev.bw_kg as number],
  ]);

  const rows = db.all(
    `SELECT we.workout_id, e.source,
            COUNT(*) AS working_sets,
            COALESCE(SUM(CASE WHEN e.mode = 'reps'
              THEN s.weight * CASE WHEN s.unit = 'lb' THEN ${LB_TO_KG} ELSE 1.0 END * s.reps ELSE 0 END), 0) AS added_vol,
            COALESCE(SUM(CASE WHEN e.mode = 'reps' THEN s.reps ELSE 0 END), 0) AS working_reps
     FROM workout_exercise we
     JOIN exercise e ON e.id = we.exercise_id
     JOIN workout_set s ON s.workout_exercise_id = we.id
     WHERE we.workout_id IN (?, ?) AND s.completed = 1 AND s.type != 'warm-up'
     GROUP BY we.workout_id, e.source`,
    [workoutId, prevId],
  );

  const totals = new Map<string, { sets: number; volume: number }>();
  for (const r of rows) {
    const id = r.workout_id as string;
    const entry = totals.get(id) ?? { sets: 0, volume: 0 };
    entry.sets += r.working_sets as number;
    const isBw = !!(r.source && bodyweight.has(r.source as string));
    entry.volume += (r.added_vol as number) + (isBw ? (bwByWorkout.get(id) ?? 0) * (r.working_reps as number) : 0);
    totals.set(id, entry);
  }

  const curTotals = totals.get(workoutId) ?? { sets: 0, volume: 0 };
  const prevTotals = totals.get(prevId) ?? { sets: 0, volume: 0 };

  return {
    prevWorkoutId: prevId,
    prevDate: prev.date as string,
    prevName: prev.name as string,
    volumeDiff: curTotals.volume - prevTotals.volume,
    setsDiff: curTotals.sets - prevTotals.sets,
  };
};

const setTypeTag: Partial<Record<SetType, string>> = { 'warm-up': '[W]', drop: '[D]', failure: '[F]' };

export const formatWorkoutText = (
  db: Db,
  workoutId: string,
  opts?: { weightUnit?: WeightUnit; distanceUnit?: DistanceUnit; intensityScale?: 'rpe' | 'rir' },
): string => {
  const workout = getWorkout(db, workoutId);
  const wUnit = opts?.weightUnit ?? ((q.readSetting(db, 'weightUnit') as WeightUnit | undefined) ?? 'kg');
  const dUnit = opts?.distanceUnit ?? ((q.readSetting(db, 'distanceUnit') as DistanceUnit | undefined) ?? 'km');
  const scale = opts?.intensityScale ?? ((q.readSetting(db, 'intensityScale') as 'rpe' | 'rir' | undefined) ?? 'rpe');

  const hasBw = workout.exercises.some((e) => e.source && bodyweight.has(e.source));
  const bwOn = hasBw ? loadBodyWeights(db) : () => 0;
  const workoutBw = bwOn(workout.date);

  // Batch-load all earlier finished working sets for PR detection in one SQL query.
  const prIds = new Set<string>();
  const scoredExerciseIds = [...new Set(workout.exercises.filter((e) => e.mode === 'reps' || e.mode === 'duration').map((e) => e.exerciseId))];
  if (scoredExerciseIds.length) {
    const earlierRows = db.all(
      `SELECT we.exercise_id, w.date, e.source, s.id, s.type, s.completed, s.weight, s.unit, s.reps, s.duration
       FROM workout_set s
       JOIN workout_exercise we ON we.id = s.workout_exercise_id
       JOIN workout w ON w.id = we.workout_id
       JOIN exercise e ON e.id = we.exercise_id
       WHERE we.exercise_id IN (SELECT value FROM json_each(?))
         AND w.finished_at IS NOT NULL
         AND (w.date, w.started_at) < (?, ?)
         AND s.completed = 1 AND s.type != 'warm-up'`,
      [JSON.stringify(scoredExerciseIds), workout.date, workout.startedAt],
    );

    const earlierByEx = new Map<string, { id: string; type: SetType; completed: boolean; weight: number; unit: WeightUnit; reps: number; bodyWeight: number; duration: number | null }[]>();
    for (const r of earlierRows) {
      const exId = r.exercise_id as string;
      const isBw = !!(r.source && bodyweight.has(r.source as string));
      const list = earlierByEx.get(exId) ?? [];
      list.push({
        id: r.id as string,
        type: r.type as SetType,
        completed: r.completed === 1,
        weight: r.weight as number,
        unit: r.unit as WeightUnit,
        reps: r.reps as number,
        bodyWeight: isBw ? bwOn(r.date as string) : 0,
        duration: r.duration as number | null,
      });
      earlierByEx.set(exId, list);
    }

    for (const exId of scoredExerciseIds) {
      const own = workout.exercises.filter((e) => e.exerciseId === exId);
      const isBw = !!(own[0].source && bodyweight.has(own[0].source));
      const ownSets = own.flatMap((e) => e.sets.map((s) => ({ ...s, bodyWeight: isBw ? workoutBw : 0 })));
      for (const id of personalBests(own[0].mode, earlierByEx.get(exId) ?? [], ownSets)) prIds.add(id);
    }
  }

  let workingSets = 0;
  let totalVolume = 0;
  for (const e of workout.exercises) {
    const isBw = !!(e.source && bodyweight.has(e.source));
    for (const s of e.sets) {
      if (!isWorkingSet(s)) continue;
      workingSets++;
      if (e.mode === 'reps') totalVolume += (kg(s) + (isBw ? workoutBw : 0)) * s.reps;
    }
  }

  const minutes = minutesOf(workout.startedAt, workout.finishedAt);
  const metaParts = [workout.date];
  if (minutes > 0) metaParts.push(`${minutes} min`);
  metaParts.push(`${workingSets} set${workingSets === 1 ? '' : 's'}`);
  if (totalVolume > 0) metaParts.push(`${wholeIn(totalVolume, wUnit).toLocaleString('en')} ${wUnit}`);

  const lines: string[] = [workout.name, metaParts.join(' · ')];
  const checkIn = checkInLine(workout);
  if (checkIn.length) lines.push(checkIn.join(' · '));
  if (workout.note) lines.push(workout.note);

  for (const e of workout.exercises) {
    const done = e.sets.filter((s) => s.completed);
    if (!done.length && !e.note) continue;
    lines.push('', e.name);
    if (e.note) lines.push(`  Note: ${e.note}`);

    const isBw = !!(e.source && bodyweight.has(e.source));
    let workingNum = 0;

    for (const s of done) {
      const tag = setTypeTag[s.type];
      const prefix = tag ?? `${++workingNum}.`;
      const w = convert(s.weight, s.unit ?? 'kg', wUnit);

      let body: string;
      if (e.mode === 'reps') {
        body = isBw ? (s.weight > 0 ? `BW + ${w} ${wUnit} × ${s.reps}` : `BW × ${s.reps}`) : `${w} ${wUnit} × ${s.reps}`;
      } else if (e.mode === 'duration') {
        const dur = formatClock(s.duration ?? 0);
        body = s.weight > 0 ? `${w} ${wUnit} × ${dur}` : dur;
      } else if (e.mode === 'distance') {
        const dist = convert(s.distance ?? 0, s.distanceUnit ?? 'km', dUnit);
        body = `${dist} ${dUnit} in ${formatClock(s.duration ?? 0)}`;
      } else if (e.mode === 'interval') {
        body = `${s.rounds ?? 0} × ${formatClock(s.duration ?? 0)}/${formatClock(s.recovery ?? 0)}`;
      } else {
        body = 'Done';
      }

      const extras: string[] = [];
      if (s.rpe != null) {
        extras.push(scale === 'rir' ? `RIR ${round1(10 - s.rpe)}` : `RPE ${s.rpe}`);
      }
      const pr = prIds.has(s.id) ? ' ★ PR' : '';
      const comment = s.comment ? ` — ${s.comment}` : '';
      lines.push(`  ${prefix} ${body}${extras.length ? ` · ${extras.join(' · ')}` : ''}${pr}${comment}`);
    }
  }

  return lines.join('\n');
};
