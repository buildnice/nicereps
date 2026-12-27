import { transaction, type Db } from '../data/db.ts';
import type { Mode, Role, WeightUnit } from '../data/queries.ts';
import { equipment as resolveEquipment } from './plates.ts';
import { modes } from './rules.ts';

export const equipmentGroups = ['barbell', 'dumbbell', 'cable', 'machine', 'bodyweight', 'kettlebell', 'bands', 'other'] as const;
export type EquipmentGroup = (typeof equipmentGroups)[number];

export const normalizeEquipment = (raw: string | null): EquipmentGroup => {
  const v = raw?.trim().toLowerCase() ?? '';
  if (!v) return 'other';
  if (v === 'barbell' || v === 'e-z curl bar' || v === 'trap bar' || /\b(barbells?|e-?z[- ]?(curl )?bar|trap bar|hex bar)\b/.test(v)) return 'barbell';
  if (v === 'dumbbell' || /\bdumbbells?\b/.test(v)) return 'dumbbell';
  if (v === 'cable' || /\bcables?\b/.test(v)) return 'cable';
  if (v === 'machine' || /\bmachines?\b/.test(v)) return 'machine';
  if (v === 'body only' || v === 'bodyweight' || v === 'body weight' || /\bbody[- ]?weight\b/.test(v)) return 'bodyweight';
  if (v === 'kettlebells' || v === 'kettlebell' || /\bkettlebells?\b/.test(v)) return 'kettlebell';
  if (v === 'bands' || v === 'band' || /\bbands?\b/.test(v)) return 'bands';
  return 'other';
};

export type LibraryItem = {
  id: string;
  name: string;
  mode: Mode;
  source: string | null;
  equipment: string | null;
  equipmentGroup: EquipmentGroup;
  bar: number | null;
  barUnit: WeightUnit | null;
  rest: number;
  note: string | null;
  primary: string[];
  secondary: string[];
  lastUsed: string | null;
  uses: number;
};

export const searchLibrary = (
  db: Db,
  opts?: {
    query?: string;
    muscle?: string | null;
    equipment?: EquipmentGroup | null;
    mode?: Mode | null;
    scope?: 'all' | 'recent' | 'custom';
    exclude?: string[];
    limit?: number;
  },
): LibraryItem[] => {
  const rows = db.all(
    `SELECT e.id, e.name, e.mode, e.source, e.equipment, e.bar, e.bar_unit, e.rest, e.note,
      MAX(w.date) AS last_used, COUNT(DISTINCT we.id) AS uses
     FROM exercise e
     LEFT JOIN workout_exercise we ON we.exercise_id = e.id
     LEFT JOIN workout w ON w.id = we.workout_id
     GROUP BY e.id`,
  );
  const muscleRows = db.all('SELECT exercise_id, muscle, role FROM exercise_muscle ORDER BY role, muscle');
  const musclesByExercise = new Map<string, { primary: string[]; secondary: string[] }>();
  for (const m of muscleRows) {
    const id = m.exercise_id as string;
    let bucket = musclesByExercise.get(id);
    if (!bucket) {
      bucket = { primary: [], secondary: [] };
      musclesByExercise.set(id, bucket);
    }
    ((m.role as Role) === 'primary' ? bucket.primary : bucket.secondary).push(m.muscle as string);
  }

  const excluded = opts?.exclude?.length ? new Set(opts.exclude) : null;
  const muscleFilter = opts?.muscle?.trim().toLowerCase() || null;
  const equipmentFilter = opts?.equipment ?? null;
  const modeFilter = opts?.mode ?? null;
  const scope = opts?.scope ?? 'all';
  const words = (opts?.query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const query = words.join(' ');

  const matched: { item: LibraryItem; rank: number }[] = [];
  for (const r of rows) {
    const id = r.id as string;
    if (excluded?.has(id)) continue;
    const mode = r.mode as Mode;
    if (modeFilter && mode !== modeFilter) continue;
    const source = (r.source as string | null) ?? null;
    const uses = Number(r.uses ?? 0);
    if (scope === 'recent' && uses === 0) continue;
    if (scope === 'custom' && source !== null) continue;

    const eq = resolveEquipment(source, (r.equipment as string | null) ?? null);
    const equipmentGroup = normalizeEquipment(eq);
    if (equipmentFilter && equipmentGroup !== equipmentFilter) continue;

    const muscles = musclesByExercise.get(id) ?? { primary: [], secondary: [] };
    if (muscleFilter && !muscles.primary.some((m) => m.toLowerCase() === muscleFilter) && !muscles.secondary.some((m) => m.toLowerCase() === muscleFilter))
      continue;

    const item: LibraryItem = {
      id,
      name: r.name as string,
      mode,
      source,
      equipment: eq,
      equipmentGroup,
      bar: (r.bar as number | null) ?? null,
      barUnit: (r.bar_unit as WeightUnit | null) ?? null,
      rest: r.rest as number,
      note: (r.note as string | null) ?? null,
      primary: muscles.primary,
      secondary: muscles.secondary,
      lastUsed: (r.last_used as string | null) ?? null,
      uses,
    };

    if (words.length) {
      const name = item.name.toLowerCase();
      const haystack = [
        name,
        eq?.toLowerCase() ?? '',
        equipmentGroup !== 'other' ? equipmentGroup : '',
        ...item.primary.map((m) => m.toLowerCase()),
        ...item.secondary.map((m) => m.toLowerCase()),
      ].join(' ');
      if (!words.every((w) => haystack.includes(w))) continue;
      const rank =
        name === query ? 0 : name.startsWith(query) ? 1 : words.every((w) => name.includes(w)) ? 2 : words.some((w) => name.includes(w)) ? 3 : 4;
      matched.push({ item, rank });
    } else {
      matched.push({ item, rank: 0 });
    }
  }

  if (words.length) {
    matched.sort(
      (a, b) =>
        a.rank - b.rank ||
        b.item.uses - a.item.uses ||
        Number(a.item.source !== null) - Number(b.item.source !== null) ||
        a.item.name.localeCompare(b.item.name),
    );
  } else if (scope === 'recent') {
    matched.sort(
      (a, b) =>
        (b.item.lastUsed ?? '').localeCompare(a.item.lastUsed ?? '') ||
        b.item.uses - a.item.uses ||
        a.item.name.localeCompare(b.item.name),
    );
  } else {
    const group = (x: LibraryItem) => (x.source === null ? 0 : x.uses > 0 ? 1 : 2);
    matched.sort(
      (a, b) =>
        group(a.item) - group(b.item) ||
        (b.item.lastUsed ?? '').localeCompare(a.item.lastUsed ?? '') ||
        b.item.uses - a.item.uses ||
        a.item.name.localeCompare(b.item.name),
    );
  }

  const items = matched.map((m) => m.item);
  return opts?.limit != null && opts.limit >= 0 ? items.slice(0, opts.limit) : items;
};

export const libraryFacets = (db: Db): { muscles: string[]; equipment: EquipmentGroup[] } => {
  const muscles = db.all('SELECT DISTINCT muscle FROM exercise_muscle ORDER BY muscle').map((r) => r.muscle as string);
  const present = new Set<EquipmentGroup>();
  for (const r of db.all('SELECT source, equipment FROM exercise')) {
    present.add(normalizeEquipment(resolveEquipment((r.source as string | null) ?? null, (r.equipment as string | null) ?? null)));
  }
  return { muscles, equipment: equipmentGroups.filter((g) => present.has(g)) };
};

const checkRest = (rest: number) => {
  if (!(Number.isInteger(rest) && rest >= 0 && rest <= 3600)) throw new Error('Rest must be whole seconds between 0 and 3600');
};

export const setExerciseRest = (db: Db, exerciseId: string, rest: number): void => {
  checkRest(rest);
  if (!db.all('SELECT id FROM exercise WHERE id = ?', [exerciseId])[0]) throw new Error(`Not found: ${exerciseId}`);
  db.run('UPDATE exercise SET rest = ? WHERE id = ?', [rest, exerciseId]);
};

export const updateCustomExercise = (
  db: Db,
  exerciseId: string,
  patch: { name?: string; equipment?: string | null; rest?: number; note?: string | null; mode?: Mode },
): void =>
  transaction(db, () => {
    const row = db.all('SELECT id, name, mode, source, equipment, rest, note, bar, bar_unit FROM exercise WHERE id = ?', [exerciseId])[0];
    if (!row) throw new Error(`Not found: ${exerciseId}`);
    if (row.source !== null) throw new Error('Only custom exercises can be edited');

    const name = patch.name !== undefined ? patch.name.trim() : (row.name as string);
    if (!name) throw new Error('Exercise name is required');
    if (patch.name !== undefined && db.all('SELECT id FROM exercise WHERE name = ? COLLATE NOCASE AND id != ?', [name, exerciseId]).length)
      throw new Error(`An exercise named ${name} already exists`);

    const rest = patch.rest !== undefined ? patch.rest : (row.rest as number);
    if (patch.rest !== undefined) checkRest(rest);

    const mode = patch.mode !== undefined ? patch.mode : (row.mode as Mode);
    if (!modes.includes(mode)) throw new Error(`Mode must be one of: ${modes.join(', ')}`);
    if (mode !== row.mode && db.all('SELECT 1 FROM workout_exercise WHERE exercise_id = ? LIMIT 1', [exerciseId]).length)
      throw new Error('Cannot change mode of an exercise used in workouts');

    const equipment = patch.equipment !== undefined ? patch.equipment?.trim() || null : ((row.equipment as string | null) ?? null);
    const note = patch.note !== undefined ? patch.note?.trim() || null : ((row.note as string | null) ?? null);
    const bar = mode === 'reps' ? ((row.bar as number | null) ?? null) : null;
    const barUnit = mode === 'reps' ? ((row.bar_unit as WeightUnit | null) ?? null) : null;

    db.run('UPDATE exercise SET name = ?, equipment = ?, rest = ?, note = ?, mode = ?, bar = ?, bar_unit = ? WHERE id = ?', [
      name,
      equipment,
      rest,
      note,
      mode,
      bar,
      barUnit,
      exerciseId,
    ]);
  });

export const canDeleteExercise = (db: Db, exerciseId: string): { allowed: boolean; reason?: string } => {
  const row = db.all('SELECT source FROM exercise WHERE id = ?', [exerciseId])[0];
  if (!row) return { allowed: false, reason: `Not found: ${exerciseId}` };
  if (row.source !== null) return { allowed: false, reason: 'Catalog exercises cannot be deleted' };
  if (db.all('SELECT 1 FROM workout_exercise WHERE exercise_id = ? LIMIT 1', [exerciseId]).length)
    return { allowed: false, reason: 'Exercise is used in recorded workouts' };
  if (db.all('SELECT 1 FROM template_exercise WHERE exercise_id = ? LIMIT 1', [exerciseId]).length)
    return { allowed: false, reason: 'Exercise is used in saved templates' };
  return { allowed: true };
};

export const deleteCustomExercise = (db: Db, exerciseId: string): void =>
  transaction(db, () => {
    const check = canDeleteExercise(db, exerciseId);
    if (!check.allowed) throw new Error(check.reason ?? 'Exercise cannot be deleted');
    db.run('DELETE FROM exercise WHERE id = ?', [exerciseId]);
  });
