import type { WeightUnit } from '../data/queries.ts';
import { loadPlates, type Kit } from './plates.ts';

export type IntensityScale = 'rpe' | 'rir';

export const rpeToRir = (rpe: number) => Math.round((10 - rpe) * 10) / 10;

export const rirToRpe = (rir: number) => Math.round((10 - rir) * 10) / 10;

export const formatIntensity = (rpe: number, scale: IntensityScale) => (scale === 'rir' ? String(rpeToRir(rpe)) : String(rpe));

export const parseIntensity = (value: number, scale: IntensityScale): number => {
  if (scale === 'rir') {
    if (!(Number.isFinite(value) && value >= 0 && value <= 9)) throw new Error('RIR must be between 0 and 9');
    return rirToRpe(value);
  }
  if (!(Number.isFinite(value) && value >= 1 && value <= 10)) throw new Error('RPE must be between 1 and 10');
  return Math.round(value * 10) / 10;
};

export type Formula = 'epley' | 'brzycki' | 'lombardi';

const roundHalf = (n: number) => Math.round(n * 2) / 2;

const snapWeight = (raw: number, kit?: Kit): { weight: number; plates: number[] | null } => {
  if (!(Number.isFinite(raw) && raw > 0)) return { weight: 0, plates: null };
  if (kit) {
    const loaded = loadPlates(raw, kit);
    if (loaded) return { weight: Math.round(loaded.weight * 100) / 100, plates: loaded.side };
  }
  return { weight: roundHalf(raw), plates: null };
};

// Returns weight unchanged for a true 1RM (effectiveReps <= 1); matches rules.e1rm for Epley when reps > 1 without RPE.
export const estimate1rm = (weight: number, reps: number, opts?: { formula?: Formula; rpe?: number | null }): number => {
  if (!(Number.isFinite(weight) && Number.isFinite(reps) && weight > 0 && reps >= 1)) return 0;
  const formula = opts?.formula ?? 'epley';
  const rpe = opts?.rpe != null && Number.isFinite(opts.rpe) ? Math.min(10, Math.max(5, opts.rpe)) : null;
  const effectiveReps = reps + (rpe == null ? 0 : 10 - rpe);
  if (effectiveReps <= 1) return weight;
  if (formula === 'brzycki') return effectiveReps >= 36 ? weight * 36 : weight * (36 / (37 - effectiveReps));
  if (formula === 'lombardi') return weight * Math.pow(effectiveReps, 0.1);
  return weight * (1 + effectiveReps / 30);
};

const percentRows: [number, number][] = [
  [100, 1],
  [95, 2],
  [90, 4],
  [85, 6],
  [80, 8],
  [75, 10],
  [70, 12],
  [65, 15],
  [60, 18],
  [50, 25],
];

export const percentTable = (oneRm: number, kit?: Kit): { pct: number; weight: number; reps: number; plates: number[] | null }[] => {
  if (!(Number.isFinite(oneRm) && oneRm > 0)) return [];
  return percentRows.map(([pct, reps]) => ({ pct, reps, ...snapWeight((oneRm * pct) / 100, kit) }));
};

export const rpeLoad = (
  oneRm: number,
  reps: number,
  rpe: number,
  opts?: { formula?: Formula; kit?: Kit },
): { weight: number; pct: number; plates: number[] | null } => {
  if (!(Number.isFinite(oneRm) && oneRm > 0 && Number.isFinite(reps) && reps >= 1)) return { weight: 0, pct: 0, plates: null };
  const formula = opts?.formula ?? 'epley';
  const clampedRpe = Number.isFinite(rpe) ? Math.min(10, Math.max(5, rpe)) : 10;
  const effectiveReps = reps + (10 - clampedRpe);
  const raw =
    effectiveReps <= 1
      ? oneRm
      : formula === 'brzycki'
        ? effectiveReps >= 36
          ? oneRm / 36
          : oneRm * ((37 - effectiveReps) / 36)
        : formula === 'lombardi'
          ? oneRm / Math.pow(effectiveReps, 0.1)
          : oneRm / (1 + effectiveReps / 30);
  const pct = Math.round((raw / oneRm) * 1000) / 10;
  return { ...snapWeight(raw, opts?.kit), pct };
};

export type RpeGridRow = {
  reps: number;
  loads: { rpe: number; weight: number; pct: number; plates: number[] | null }[];
};

export const rpeGrid = (
  oneRm: number,
  repsList = [1, 3, 5, 8, 10, 12],
  rpes = [10, 9, 8, 7],
  kit?: Kit,
  formula: Formula = 'epley',
): RpeGridRow[] => {
  if (!(Number.isFinite(oneRm) && oneRm > 0)) return [];
  return repsList.map((reps) => ({
    reps,
    loads: rpes.map((rpe) => ({ rpe, ...rpeLoad(oneRm, reps, rpe, { formula, kit }) })),
  }));
};

export const backoffWeights = (
  topWeight: number,
  drops = [5, 10, 15, 20],
  kit?: Kit,
): { dropPct: number; weight: number; plates: number[] | null }[] => {
  if (!(Number.isFinite(topWeight) && topWeight > 0)) return [];
  return drops.map((dropPct) => ({ dropPct, ...snapWeight(topWeight * (1 - dropPct / 100), kit) }));
};

export const quickStep = (field: string, unit: WeightUnit, kit?: Kit): number => {
  if (field === 'weight' || field === 'bar') {
    const plates = kit?.plates.filter((p) => Number.isFinite(p) && p > 0) ?? [];
    return plates.length ? Math.round(Math.min(...plates) * 2 * 100) / 100 : unit === 'kg' ? 2.5 : 5;
  }
  if (field === 'reps' || field === 'rounds') return 1;
  if (field === 'rpe' || field === 'targetRpe') return 0.5;
  if (field === 'rest' || field === 'duration' || field === 'recovery') return 15;
  if (field === 'distance') return 0.5;
  return 1;
};
