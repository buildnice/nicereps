import { createId } from '@paralleldrive/cuid2';

import { transaction, type Db } from '../data/db.ts';
import * as q from '../data/queries.ts';
import type { SetType } from '../data/queries.ts';
import { distanceUnit, weightUnit } from './workouts.ts';

export type StarterPack = {
  id: string;
  name: string;
  folder: string;
  daysPerWeek: number;
  summary: string;
  templates: {
    name: string;
    exercises: {
      source: string;
      sets: { type?: SetType; reps: number; targetRepsMax?: number | null }[];
    }[];
  }[];
};

const warmup = (reps: number, count = 1): { type: SetType; reps: number }[] =>
  Array.from({ length: count }, () => ({ type: 'warm-up', reps }));

const work = (count: number, reps: number, targetRepsMax?: number | null): { reps: number; targetRepsMax?: number | null }[] =>
  Array.from({ length: count }, () => (targetRepsMax == null ? { reps } : { reps, targetRepsMax }));

export const starterPacks: StarterPack[] = [
  {
    id: 'full-body',
    name: 'Full Body 3-Day',
    folder: 'Full Body',
    daysPerWeek: 3,
    summary: 'Two alternating full-body sessions covering every major movement pattern.',
    templates: [
      {
        name: 'Full Body A',
        exercises: [
          { source: 'Barbell_Squat', sets: [...warmup(8), ...work(3, 6, 8)] },
          { source: 'Barbell_Bench_Press_-_Medium_Grip', sets: [...warmup(10), ...work(3, 6, 8)] },
          { source: 'Bent_Over_Barbell_Row', sets: work(3, 8, 10) },
          { source: 'Side_Lateral_Raise', sets: work(3, 12, 15) },
          { source: 'Dumbbell_Bicep_Curl', sets: work(3, 10, 12) },
        ],
      },
      {
        name: 'Full Body B',
        exercises: [
          { source: 'Romanian_Deadlift', sets: [...warmup(8), ...work(3, 8, 10)] },
          { source: 'Standing_Military_Press', sets: [...warmup(8), ...work(3, 6, 8)] },
          { source: 'Wide-Grip_Lat_Pulldown', sets: work(3, 8, 12) },
          { source: 'Leg_Press', sets: work(3, 10, 12) },
          { source: 'Triceps_Pushdown_-_Rope_Attachment', sets: work(3, 10, 12) },
        ],
      },
    ],
  },
  {
    id: 'upper-lower',
    name: 'Upper / Lower 4-Day',
    folder: 'Upper / Lower',
    daysPerWeek: 4,
    summary: 'Four-day upper/lower split balancing compound strength and accessory volume.',
    templates: [
      {
        name: 'Upper A',
        exercises: [
          { source: 'Barbell_Bench_Press_-_Medium_Grip', sets: [...warmup(10), ...work(3, 6, 8)] },
          { source: 'Bent_Over_Barbell_Row', sets: [...warmup(10), ...work(3, 6, 8)] },
          { source: 'Dumbbell_Shoulder_Press', sets: work(3, 8, 12) },
          { source: 'Wide-Grip_Lat_Pulldown', sets: work(3, 8, 12) },
          { source: 'Triceps_Pushdown_-_Rope_Attachment', sets: work(3, 10, 15) },
          { source: 'Dumbbell_Bicep_Curl', sets: work(3, 10, 15) },
        ],
      },
      {
        name: 'Lower A',
        exercises: [
          { source: 'Barbell_Squat', sets: [...warmup(8), ...work(3, 6, 8)] },
          { source: 'Romanian_Deadlift', sets: [...warmup(8), ...work(3, 8, 10)] },
          { source: 'Leg_Press', sets: work(3, 10, 12) },
          { source: 'Seated_Leg_Curl', sets: work(3, 10, 12) },
          { source: 'Standing_Calf_Raises', sets: work(3, 12, 15) },
        ],
      },
      {
        name: 'Upper B',
        exercises: [
          { source: 'Incline_Dumbbell_Press', sets: [...warmup(10), ...work(3, 8, 12)] },
          { source: 'Seated_Cable_Rows', sets: work(3, 8, 12) },
          { source: 'Standing_Military_Press', sets: work(3, 6, 8) },
          { source: 'Pullups', sets: work(3, 6, 10) },
          { source: 'Face_Pull', sets: work(3, 12, 15) },
          { source: 'Hammer_Curls', sets: work(3, 10, 12) },
        ],
      },
      {
        name: 'Lower B',
        exercises: [
          { source: 'Barbell_Deadlift', sets: [...warmup(5), ...work(3, 5)] },
          { source: 'Dumbbell_Lunges', sets: work(3, 8, 12) },
          { source: 'Leg_Extensions', sets: work(3, 10, 15) },
          { source: 'Lying_Leg_Curls', sets: work(3, 10, 12) },
          { source: 'Seated_Calf_Raise', sets: work(3, 12, 15) },
        ],
      },
    ],
  },
  {
    id: 'ppl',
    name: 'Push / Pull / Legs',
    folder: 'PPL',
    daysPerWeek: 6,
    summary: 'Classic Push / Pull / Legs split suited to 3 or 6 training days per week.',
    templates: [
      {
        name: 'Push',
        exercises: [
          { source: 'Barbell_Bench_Press_-_Medium_Grip', sets: [...warmup(10), ...work(3, 6, 8)] },
          { source: 'Standing_Military_Press', sets: [...warmup(8), ...work(3, 6, 8)] },
          { source: 'Incline_Dumbbell_Press', sets: work(3, 8, 12) },
          { source: 'Side_Lateral_Raise', sets: work(3, 12, 15) },
          { source: 'Triceps_Pushdown_-_Rope_Attachment', sets: work(3, 10, 12) },
          { source: 'EZ-Bar_Skullcrusher', sets: work(3, 8, 12) },
        ],
      },
      {
        name: 'Pull',
        exercises: [
          { source: 'Barbell_Deadlift', sets: [...warmup(5), ...work(3, 5)] },
          { source: 'Pullups', sets: work(3, 6, 10) },
          { source: 'Seated_Cable_Rows', sets: work(3, 8, 12) },
          { source: 'One-Arm_Dumbbell_Row', sets: work(3, 8, 12) },
          { source: 'Face_Pull', sets: work(3, 12, 15) },
          { source: 'Barbell_Curl', sets: work(3, 8, 12) },
        ],
      },
      {
        name: 'Legs',
        exercises: [
          { source: 'Barbell_Squat', sets: [...warmup(8), ...work(3, 6, 8)] },
          { source: 'Romanian_Deadlift', sets: work(3, 8, 10) },
          { source: 'Leg_Press', sets: work(3, 10, 12) },
          { source: 'Leg_Extensions', sets: work(3, 12, 15) },
          { source: 'Lying_Leg_Curls', sets: work(3, 10, 12) },
          { source: 'Standing_Calf_Raises', sets: work(4, 12, 15) },
        ],
      },
    ],
  },
  {
    id: 'strength-5x5',
    name: 'Strength 5×5',
    folder: 'Strength 5×5',
    daysPerWeek: 3,
    summary: 'Linear barbell strength program alternating two compound 5×5 sessions.',
    templates: [
      {
        name: 'Strength A',
        exercises: [
          { source: 'Barbell_Squat', sets: [...warmup(5, 2), ...work(5, 5)] },
          { source: 'Barbell_Bench_Press_-_Medium_Grip', sets: [...warmup(5, 2), ...work(5, 5)] },
          { source: 'Bent_Over_Barbell_Row', sets: [...warmup(5), ...work(5, 5)] },
        ],
      },
      {
        name: 'Strength B',
        exercises: [
          { source: 'Barbell_Squat', sets: [...warmup(5, 2), ...work(5, 5)] },
          { source: 'Standing_Military_Press', sets: [...warmup(5, 2), ...work(5, 5)] },
          { source: 'Barbell_Deadlift', sets: [...warmup(5, 2), ...work(1, 5)] },
        ],
      },
    ],
  },
  {
    id: 'bodyweight',
    name: 'Bodyweight Minimal',
    folder: 'Bodyweight',
    daysPerWeek: 3,
    summary: 'No-equipment full-body session you can run anywhere.',
    templates: [
      {
        name: 'Bodyweight Full Body',
        exercises: [
          { source: 'Bodyweight_Squat', sets: [...warmup(12), ...work(3, 12, 15)] },
          { source: 'Pushups', sets: work(3, 8, 15) },
          { source: 'Bodyweight_Walking_Lunge', sets: work(3, 10, 12) },
          { source: 'Butt_Lift_Bridge', sets: work(3, 12, 15) },
          { source: 'Push-Ups_-_Close_Triceps_Position', sets: work(3, 8, 12) },
          { source: 'Crunches', sets: work(3, 15, 20) },
        ],
      },
    ],
  },
];

export const installStarterPack = (db: Db, packId: string): { templateIds: string[]; names: string[] } => {
  const pack = starterPacks.find((p) => p.id === packId);
  if (!pack) throw new Error(`Unknown starter pack: ${packId}`);
  return transaction(db, () => {
    const idBySource = new Map<string, string>();
    for (const template of pack.templates) {
      for (const item of template.exercises) {
        if (idBySource.has(item.source)) continue;
        const row = db.all('SELECT id FROM exercise WHERE source = ?', [item.source])[0];
        if (!row) throw new Error(`Catalog exercise not found: ${item.source}`);
        idBySource.set(item.source, row.id as string);
      }
    }
    const existing = new Set(q.templates(db).map((t) => t.name));
    const unit = weightUnit(db);
    const distUnit = distanceUnit(db);
    const templateIds: string[] = [];
    const names: string[] = [];
    for (const template of pack.templates) {
      let name = template.name;
      if (existing.has(name)) {
        let n = 2;
        while (existing.has(`${template.name} (${n})`)) n++;
        name = `${template.name} (${n})`;
      }
      existing.add(name);
      const id = createId();
      q.insertTemplate(db, id, name, pack.folder);
      template.exercises.forEach((e, i) => {
        const templateExerciseId = createId();
        q.insertTemplateExercise(db, templateExerciseId, id, idBySource.get(e.source)!, i, null);
        e.sets.forEach((s, j) =>
          q.insertTemplateSet(db, createId(), templateExerciseId, j, {
            type: s.type ?? 'normal',
            weight: 0,
            unit,
            reps: s.reps,
            targetRepsMax: s.targetRepsMax ?? null,
            distanceUnit: distUnit,
          }),
        );
      });
      templateIds.push(id);
      names.push(name);
    }
    return { templateIds, names };
  });
};
