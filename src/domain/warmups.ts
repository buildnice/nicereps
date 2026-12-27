import { createId } from '@paralleldrive/cuid2';

import { transaction, type Db } from '../data/db.ts';
import * as q from '../data/queries.ts';
import type { WeightUnit } from '../data/queries.ts';
import { loadPlates, type Kit } from './plates.ts';

export type WarmupScheme = 'quick' | 'standard' | 'heavy';

export const warmupSchemes: Record<WarmupScheme, { label: string; steps: { pct: number; reps: number }[] }> = {
  quick: {
    label: 'Quick',
    steps: [
      { pct: 0.5, reps: 8 },
      { pct: 0.75, reps: 4 },
    ],
  },
  standard: {
    label: 'Standard',
    steps: [
      { pct: 0, reps: 10 },
      { pct: 0.5, reps: 6 },
      { pct: 0.7, reps: 4 },
      { pct: 0.85, reps: 2 },
    ],
  },
  heavy: {
    label: 'Heavy',
    steps: [
      { pct: 0, reps: 8 },
      { pct: 0.5, reps: 5 },
      { pct: 0.7, reps: 3 },
      { pct: 0.85, reps: 2 },
      { pct: 0.92, reps: 1 },
    ],
  },
};

export type WarmupSet = { weight: number; unit: WeightUnit; reps: number; pct: number; plates: number[] | null };

const round2 = (n: number) => Math.round(n * 100) / 100;

export const generateWarmups = (workingWeight: number, unit: WeightUnit, opts?: { kit?: Kit; scheme?: WarmupScheme }): WarmupSet[] => {
  if (!(Number.isFinite(workingWeight) && workingWeight > 0)) return [];
  const scheme = opts?.scheme ?? 'standard';
  const kit = opts?.kit;
  const steps = warmupSchemes[scheme].steps;

  if (kit) {
    if (workingWeight <= kit.bar) return [];
    const sets: WarmupSet[] = [];
    let prev = -Infinity;
    for (const step of steps) {
      const raw = step.pct === 0 ? kit.bar : Math.max(kit.bar, workingWeight * step.pct);
      const loaded = loadPlates(raw, kit);
      if (!loaded) continue;
      const weight = round2(loaded.weight);
      if (weight >= workingWeight || weight <= prev) continue;
      sets.push({ weight, unit, reps: step.reps, pct: Math.round((weight / workingWeight) * 100), plates: loaded.side });
      prev = weight;
    }
    return sets;
  }

  const increment = workingWeight <= 15 ? 1 : unit === 'kg' ? 2.5 : 5;
  const sets: WarmupSet[] = [];
  let prev = 0;
  for (const step of steps) {
    const ratio = step.pct === 0 ? 0.35 : step.pct;
    const weight = round2(Math.round((workingWeight * ratio) / increment) * increment);
    if (weight <= 0 || weight >= workingWeight || weight <= prev) continue;
    sets.push({ weight, unit, reps: step.reps, pct: Math.round((weight / workingWeight) * 100), plates: null });
    prev = weight;
  }
  return sets;
};

export const applyWarmups = (db: Db, workoutExerciseId: string, warmups: WarmupSet[], replaceUncompleted = true): string[] =>
  transaction(db, () => {
    if (!db.all('SELECT id FROM workout_exercise WHERE id = ?', [workoutExerciseId]).length) throw new Error(`Not found: ${workoutExerciseId}`);
    for (const w of warmups)
      if (!(Number.isFinite(w.weight) && w.weight >= 0 && Number.isInteger(w.reps) && w.reps >= 0))
        throw new Error('Weight and reps must be non-negative numbers');

    const existing = db.all('SELECT id, type, completed FROM workout_set WHERE workout_exercise_id = ? ORDER BY position', [workoutExerciseId]);
    let cut = 0;
    if (replaceUncompleted) {
      while (cut < existing.length && existing[cut].type === 'warm-up' && existing[cut].completed === 0) cut++;
      for (let i = 0; i < cut; i++) db.run('DELETE FROM workout_set WHERE id = ?', [existing[i].id]);
    }
    const kept = existing.slice(cut).map((r) => r.id as string);
    const ids = warmups.map((w) => {
      const id = createId();
      q.insertSet(db, id, workoutExerciseId, {
        type: 'warm-up',
        weight: w.weight,
        unit: w.unit,
        reps: 0,
        repsEntered: false,
        targetReps: w.reps,
        completed: false,
      });
      return id;
    });
    q.renumber(db, 'workout_set', [...ids, ...kept]);
    return ids;
  });
