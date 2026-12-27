import * as Haptics from 'expo-haptics';
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { CaretDownIcon } from 'phosphor-react-native/src/icons/CaretDown';
import { CaretRightIcon } from 'phosphor-react-native/src/icons/CaretRight';
import { type RefObject, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';

import * as q from '@/data/queries';
import type { Mode } from '@/data/queries';
import {
  consistency,
  fastLiftSummaries,
  liftAnalytics,
  muscleAnalysis,
  readinessSummary,
  type Consistency,
  type FastLiftRow,
  type MuscleAnalysis,
  type MuscleInsight,
  type PrMilestone,
  type ReadinessSummary,
} from '@/domain/analytics';
import { formatIntensity, rpeToRir } from '@/domain/calculators';
import { canDeleteExercise, deleteCustomExercise, setExerciseRest, updateCustomExercise } from '@/domain/library';
import * as measures from '@/domain/measurements';
import { equipment as resolveEquipment } from '@/domain/plates';
import { convert, digitClock, digitSeconds, isWorkingSet, kg, timeDigits, volume, wholeIn } from '@/domain/rules';
import * as ops from '@/domain/workouts';
import { db } from '@/platform/db';
import { alerts } from '@/platform/notifications';

import { BalanceBar, TrendChart } from './charts';
import { type Draft } from './draft';
import { dayLabel, parseDate, Row, Section } from './home';
import { Keypad } from './keypad';
import { Page, Trend } from './measurements';
import { MuscleMap } from './muscle-map';
import { today } from './plan';
import { BottomSheet, Reveal } from './sheet';
import {
  clock,
  describeSet,
  Icon,
  inUnit,
  radius,
  Segmented,
  space,
  Tap,
  touch,
  Txt,
  type,
  useColors,
  usePrototype,
  type Units,
} from './theme';
import { Chip, ExerciseNote } from './workout';

type Range = keyof typeof ops.volumeRanges;
const rangeNames: Record<Range, string> = { week: 'Past week', month: 'Past month', all: 'All time' };
const muscleRangeNames: Record<Range, string> = { week: '7 days', month: '30 days', all: 'All time' };

export const volumeLabel = (kgValue: number, unit: 'kg' | 'lb') => `${wholeIn(kgValue, unit).toLocaleString('en')} ${unit}`;

type Pr = ReturnType<typeof ops.personalRecords>[number];

export const recordLabel = (r: Pr, units: Units) => {
  const weight = inUnit({ ...r.set, weight: r.value }, units).weight;
  const value =
    r.kind === 'weight'
      ? `Weight ${weight} ${units.weight} × ${r.set.reps}`
      : r.kind === 'e1rm'
        ? `e1RM ${weight.toFixed(1)} ${units.weight}${r.set.bodyWeight ? ' with body weight' : ''}`
        : `Hold ${clock(r.value)}`;
  if (!r.change) return `${value} · 1 workout`;
  const date = parseDate(r.change.since);
  const since = date.toLocaleDateString('en', {
    day: 'numeric',
    month: 'short',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
  const gain = r.kind === 'hold' ? r.change.gain : Number(convert(r.change.gain, 'kg', units.weight).toFixed(1));
  if (gain <= 0) return `${value} · no change since ${since}`;
  return `${value} · +${r.kind === 'hold' ? clock(gain) : `${gain} ${units.weight}`} since ${since}`;
};

const kindNames: Record<ops.RecordKind, string> = { weight: 'Weight', e1rm: 'e1RM', hold: 'Hold' };

const formatSets = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const capFirst = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

const statusLabel: Record<MuscleInsight['status'], string> = {
  worked: 'Worked',
  recovering: 'Recovering',
  fresh: 'Fresh',
};

const recencyLabel = (daysSince: number | null) =>
  daysSince == null ? null : daysSince === 0 ? 'Today' : `${daysSince}d ago`;

const deltaLabel = (delta: number) => `${delta > 0 ? '+' : '−'}${formatSets(Math.abs(delta))} vs prior`;

const liftSummaryMeta = (l: FastLiftRow, units: Units) =>
  l.bestE1rm != null
    ? `Best e1RM ${convert(l.bestE1rm, 'kg', units.weight).toFixed(1)} ${units.weight}${l.bestE1rmWithBw ? ' with body weight' : ''}`
    : l.longestHold != null
      ? `Longest hold ${clock(l.longestHold)}`
      : 'Bodyweight';

export function RecordTrend({ record: r, compact }: { record: Pr; compact?: boolean }) {
  const { units } = usePrototype();
  const value = (v: number) => (r.kind === 'hold' ? v : Number(convert(v, 'kg', units.weight).toFixed(1)));
  const entries = r.trend.map((t) => ({ date: t.date, value: value(t.value) }));
  if (compact) {
    return (
      <Trend
        compact
        series={{ name: `${r.name} ${kindNames[r.kind]}`, entries }}
        unit={r.kind === 'hold' ? 's' : units.weight}
      />
    );
  }
  return (
    <View style={{ marginTop: space.m }}>
      <TrendChart
        title={`${kindNames[r.kind]} trend`}
        points={entries}
        unit={r.kind === 'hold' ? undefined : units.weight}
        formatValue={
          r.kind === 'hold'
            ? (v) => clock(v)
            : r.kind === 'weight'
              ? (v) => `${Number.isInteger(v) ? v : v.toFixed(1)} ${units.weight}`
              : (v) => `${v.toFixed(1)} ${units.weight}`
        }
      />
    </View>
  );
}

function ConsistencyCard({ data: con }: { data: Consistency }) {
  const c = useColors();
  return (
    <Section title="Consistency" aside={con.workoutsAll ? `${con.workoutsAll} total` : undefined}>
      <View style={styles.consistencyGrid}>
        <View
          accessible
          accessibilityLabel={`Streak, ${con.currentStreak} ${con.currentStreak === 1 ? 'week' : 'weeks'}, best ${con.longestStreak} ${con.longestStreak === 1 ? 'week' : 'weeks'}`}
          style={[styles.statTile, { backgroundColor: c.raised }]}
        >
          <Txt variant="caps" tone="muted">Streak</Txt>
          <Txt variant="display" numberOfLines={1} adjustsFontSizeToFit style={{ marginTop: 2 }}>
            {con.currentStreak}w
          </Txt>
          <Txt variant="small" tone="muted">Best {con.longestStreak}w</Txt>
        </View>

        <View
          accessible
          accessibilityLabel={`This week, ${con.workoutsThisWeek} of ${con.weeklyGoal} workouts`}
          style={[styles.statTile, { backgroundColor: c.raised }]}
        >
          <Txt variant="caps" tone="muted">This week</Txt>
          <Txt variant="display" numberOfLines={1} adjustsFontSizeToFit style={{ marginTop: 2 }}>
            {con.workoutsThisWeek}
            <Txt variant="value" tone="muted">/{con.weeklyGoal}</Txt>
          </Txt>
          <View style={styles.goalDots} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            {Array.from({ length: con.weeklyGoal }, (_, i) => (
              <View
                key={i}
                style={[styles.goalDot, { backgroundColor: i < con.workoutsThisWeek ? c.text : c.heat[0] }]}
              />
            ))}
          </View>
        </View>

        <View
          accessible
          accessibilityLabel={`30 days, ${con.workoutsMonth} ${con.workoutsMonth === 1 ? 'workout' : 'workouts'}`}
          style={[styles.statTile, { backgroundColor: c.raised }]}
        >
          <Txt variant="caps" tone="muted">30 days</Txt>
          <Txt variant="display" numberOfLines={1} adjustsFontSizeToFit style={{ marginTop: 2 }}>
            {con.workoutsMonth}
            <Txt variant="meta" tone="muted"> {con.workoutsMonth === 1 ? 'workout' : 'workouts'}</Txt>
          </Txt>
        </View>

        <View
          accessible
          accessibilityLabel={con.avgMinutes > 0 ? `Average length, ${con.avgMinutes} minutes` : 'Average length, none yet'}
          style={[styles.statTile, { backgroundColor: c.raised }]}
        >
          <Txt variant="caps" tone="muted">Avg length</Txt>
          <Txt variant="display" tone={con.avgMinutes > 0 ? 'text' : 'faint'} numberOfLines={1} adjustsFontSizeToFit style={{ marginTop: 2 }}>
            {con.avgMinutes > 0 ? `${con.avgMinutes}` : '–'}
            {con.avgMinutes > 0 && <Txt variant="meta" tone="muted"> min</Txt>}
          </Txt>
        </View>
      </View>
    </Section>
  );
}

function Volume() {
  const { units } = usePrototype();
  const [range, setRange] = useState<Range>('week');
  const [data, setData] = useState(() => {
    const now = today();
    return { total: ops.totalVolume(db, now, 'week'), hasBw: measures.bodyWeight(db, now) != null };
  });

  useFocusEffect(
    useCallback(() => {
      const now = today();
      setData({ total: ops.totalVolume(db, now, range), hasBw: measures.bodyWeight(db, now) != null });
    }, [range]),
  );

  const selectRange = (next: Range) => {
    setRange(next);
    const now = today();
    setData({ total: ops.totalVolume(db, now, next), hasBw: measures.bodyWeight(db, now) != null });
  };

  return (
    <Section title="Volume">
      <Segmented
        label="Volume range"
        value={range}
        options={(Object.keys(rangeNames) as Range[]).map((r) => [r, rangeNames[r]])}
        onChange={selectRange}
      />
      <Txt variant="display" style={{ marginTop: space.m }}>{volumeLabel(data.total, units.weight)}</Txt>
      <Txt variant="small" tone="muted" style={{ marginTop: space.s }}>
        Weight × reps of completed normal, drop and failure sets in finished workouts, adding your body weight on bodyweight lifts. Warm-ups excluded.
        {!data.hasBw && ' Log your body weight to count it.'}
      </Txt>
    </Section>
  );
}

function MuscleBalanceSection({
  analysis,
  range,
  onRangeChange,
}: {
  analysis: MuscleAnalysis;
  range: Range;
  onRangeChange: (next: Range) => void;
}) {
  const c = useColors();
  const reduced = useReducedMotion();
  const [selected, setSelected] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const worked = analysis.muscles.filter((m) => m.sets > 0);
  const selectedInfo = selected
    ? analysis.muscles.find((m) => m.muscle.toLowerCase() === selected.toLowerCase())
    : undefined;
  const selectedBeyondTop =
    !!selectedInfo && selectedInfo.sets > 0 && worked.findIndex((m) => m.muscle === selectedInfo.muscle) >= 6;
  const visible = showAll || selectedBeyondTop ? worked : worked.slice(0, 6);
  const selectedNotWorked = !!selected && (!selectedInfo || selectedInfo.sets <= 0);
  const activeBalances = analysis.balances.filter((b) => b.leftSets + b.rightSets > 0);

  const handleSelect = (muscle: string | null) => {
    setSelected(muscle);
    if (!muscle) return;
    const idx = worked.findIndex((m) => m.muscle.toLowerCase() === muscle.toLowerCase());
    if (idx >= 6) setShowAll(true);
  };

  return (
    <Section title="Muscle balance & recovery">
      <View accessibilityRole="radiogroup" accessibilityLabel="Muscle analysis range" style={styles.chips}>
        {(Object.keys(muscleRangeNames) as Range[]).map((r) => (
          <Chip key={r} label={muscleRangeNames[r]} selected={range === r} onPress={() => onRangeChange(r)} />
        ))}
      </View>

      <MuscleMap muscles={worked} selected={selected} onSelect={handleSelect} />

      {selectedNotWorked && (
        <Animated.View
          entering={reduced ? undefined : FadeIn.duration(160)}
          style={[styles.muscleCallout, { backgroundColor: c.raised }]}
        >
          <View style={styles.muscleCalloutHead}>
            <Txt variant="label">{capFirst(selected)}</Txt>
            <View style={[styles.statusBadge, { backgroundColor: c.surface }]}>
              <Txt variant="small" tone="muted">
                {selectedInfo ? statusLabel[selectedInfo.status] : 'Fresh'}
                {selectedInfo?.daysSince != null ? ` · ${recencyLabel(selectedInfo.daysSince)}` : ''}
              </Txt>
            </View>
          </View>
          <Txt variant="meta" tone="muted" style={{ marginTop: space.xs }}>
            No working sets in this period
            {range !== 'all' && selectedInfo && selectedInfo.delta !== 0 ? ` · ${deltaLabel(selectedInfo.delta)}` : ''}.
          </Txt>
        </Animated.View>
      )}

      {worked.length > 0 ? (
        <View style={{ marginTop: space.m }}>
          {visible.map((m) => {
            const isSelected = !!selected && m.muscle.toLowerCase() === selected.toLowerCase();
            const recency = recencyLabel(m.daysSince);
            const showDelta = range !== 'all' && m.delta !== 0;
            const metaParts = [
              `${statusLabel[m.status]}${recency ? ` · ${recency}` : ''}`,
              ...(showDelta ? [deltaLabel(m.delta)] : []),
            ];
            return (
              <View
                key={m.muscle}
                style={[
                  styles.muscleItem,
                  { borderColor: c.line },
                  isSelected && [styles.muscleItemSelected, { backgroundColor: c.raised }],
                ]}
              >
                <Tap
                  onPress={() => handleSelect(isSelected ? null : m.muscle)}
                  accessibilityState={{ expanded: isSelected }}
                  accessibilityLabel={`${capFirst(m.muscle)}, ${formatSets(m.sets)} ${m.sets === 1 ? 'set' : 'sets'}, ${metaParts.join(', ')}`}
                  style={styles.muscleRow}
                >
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Txt variant="body">{capFirst(m.muscle)}</Txt>
                    <Txt variant="small" tone="muted" numberOfLines={1}>
                      {metaParts.join(' · ')}
                    </Txt>
                  </View>
                  <Txt variant="label">{formatSets(m.sets)}</Txt>
                  <Icon of={isSelected ? CaretDownIcon : CaretRightIcon} size="s" tone="faint" />
                </Tap>

                {isSelected && (
                  <Animated.View
                    entering={reduced ? undefined : FadeIn.duration(160)}
                    style={[styles.muscleDetail, { borderColor: c.line }]}
                  >
                    <View style={styles.musclePillRow}>
                      <View style={[styles.statusBadge, { backgroundColor: c.surface }]}>
                        <Txt variant="small" tone={m.status === 'worked' ? 'text' : 'muted'} style={{ fontWeight: '700' }}>
                          {statusLabel[m.status]}{recency ? ` · ${recency}` : ''}
                        </Txt>
                      </View>
                      {showDelta && (
                        <View style={[styles.statusBadge, { backgroundColor: c.surface }]}>
                          <Txt variant="small" tone="muted">{deltaLabel(m.delta)}</Txt>
                        </View>
                      )}
                    </View>
                    {m.exercises.map((e) => (
                      <View
                        key={e.exercise}
                        accessible
                        accessibilityLabel={`${e.exercise}, ${formatSets(e.sets)} ${m.muscle} ${e.sets === 1 ? 'set' : 'sets'}`}
                        style={styles.breakdownRow}
                      >
                        <Txt variant="meta" tone="muted" style={{ flex: 1 }}>{e.exercise}</Txt>
                        <Txt variant="meta" tone="muted">{formatSets(e.sets)}</Txt>
                      </View>
                    ))}
                  </Animated.View>
                )}
              </View>
            );
          })}

          {worked.length > 6 && (
            <Tap
              onPress={() => {
                if (showAll && selectedBeyondTop) setSelected(null);
                setShowAll(!showAll);
              }}
              accessibilityState={{ expanded: showAll }}
              style={[styles.ghost, { borderColor: c.line }]}
            >
              <Txt variant="label">{showAll ? 'Top 6' : `All ${worked.length} muscles`}</Txt>
            </Tap>
          )}
        </View>
      ) : (
        <Txt variant="meta" tone="muted" style={{ marginTop: space.m }}>
          Complete a working set in a finished workout to see muscle volume and balance.
        </Txt>
      )}

      {activeBalances.length > 0 && (
        <View style={[styles.balancesWrap, { borderColor: c.line }]}>
          {activeBalances.map((b) => (
            <BalanceBar
              key={b.label}
              label={b.label}
              leftLabel={b.leftLabel}
              rightLabel={b.rightLabel}
              leftValue={b.leftSets}
              rightValue={b.rightSets}
            />
          ))}
        </View>
      )}

      <Txt variant="small" tone="muted" style={{ marginTop: space.m }}>
        Completed normal, drop and failure sets in finished workouts. Primary muscle 1, secondary 0.5.
      </Txt>
    </Section>
  );
}

function ReadinessCard({ data }: { data: ReadinessSummary }) {
  const c = useColors();
  const cols: [string, number | null][] = [
    ['Sleep', data.avgSleep],
    ['Feeling', data.avgFeel],
    ['Energy', data.avgEnergy],
  ];

  let insight: string | null = null;
  if (
    data.highReadinessAvgVolume != null &&
    data.lowReadinessAvgVolume != null &&
    data.lowReadinessAvgVolume > 0
  ) {
    const pct = Math.round(
      ((data.highReadinessAvgVolume - data.lowReadinessAvgVolume) / data.lowReadinessAvgVolume) * 100,
    );
    insight =
      pct > 0
        ? `High readiness sessions average +${pct}% more volume`
        : pct < 0
          ? `High readiness sessions average ${Math.abs(pct)}% less volume`
          : 'High and low readiness sessions average similar volume';
  }

  return (
    <Section title="Readiness" aside={`90 days · ${data.count}`}>
      <View style={styles.readinessRow}>
        {cols.map(([label, avg]) => (
          <View
            key={label}
            style={{ flex: 1 }}
            accessible
            accessibilityLabel={avg != null ? `${label}, ${avg.toFixed(1)} of 5` : `${label}, not rated`}
          >
            <Txt variant="caps" tone="muted" numberOfLines={1} adjustsFontSizeToFit>{label}</Txt>
            <Txt variant="value" tone={avg != null ? 'text' : 'faint'} style={{ marginTop: space.xs }}>
              {avg != null ? avg.toFixed(1) : '–'}
              {avg != null && <Txt variant="meta" tone="muted">/5</Txt>}
            </Txt>
          </View>
        ))}
      </View>
      {insight && (
        <View style={[styles.insightBox, { backgroundColor: c.raised }]}>
          <Txt variant="small" tone="muted">{insight}</Txt>
        </View>
      )}
    </Section>
  );
}

const readStatsCore = (goal: number) => {
  const now = today();
  return {
    con: consistency(db, now, goal),
    readiness: readinessSummary(db, now, 90),
    prs: ops.personalRecords(db),
    lifts: fastLiftSummaries(db),
  };
};

export function Stats() {
  const { units, weeklyGoal } = usePrototype();
  const [muscleRange, setMuscleRange] = useState<Range>('week');
  const [core, setCore] = useState(() => readStatsCore(weeklyGoal));
  const [analysis, setAnalysis] = useState(() => muscleAnalysis(db, today(), 'week'));

  useFocusEffect(
    useCallback(() => {
      setCore(readStatsCore(weeklyGoal));
      setAnalysis(muscleAnalysis(db, today(), muscleRange));
    }, [weeklyGoal, muscleRange]),
  );

  const changeMuscleRange = (next: Range) => {
    setMuscleRange(next);
    setAnalysis(muscleAnalysis(db, today(), next));
  };

  const { con, readiness, prs, lifts } = core;

  return (
    <Page title="Stats">
      <ConsistencyCard data={con} />
      <Volume />
      <Section title="PRs" aside={prs.length ? `${prs.length}` : undefined}>
        {!prs.length && (
          <Txt variant="meta" tone="muted">
            {"Each lift's best weight, e1RM and hold appear here once you finish a workout."}
          </Txt>
        )}
        {prs.map((r) => (
          <Row
            key={`${r.exerciseId} ${r.kind}`}
            title={r.name}
            meta={recordLabel(r, units)}
            starred={r.starred}
            onPress={() => {
              ops.starRecord(db, r.exerciseId, r.kind, !r.starred);
              setCore((prev) => ({ ...prev, prs: ops.personalRecords(db) }));
            }}
          />
        ))}
      </Section>

      <MuscleBalanceSection analysis={analysis} range={muscleRange} onRangeChange={changeMuscleRange} />

      {readiness.count > 0 && <ReadinessCard data={readiness} />}

      <Section title="Tools & library">
        <Row
          title="1RM & Plate Calculator"
          meta="Estimate maxes, % loads, RPE/RIR & barbell plates"
          onPress={() => router.push('/calculators')}
        />
        <Row
          title="Exercise Library"
          meta="Browse, filter and manage exercises"
          onPress={() => router.push('/exercises')}
        />
      </Section>

      <Section title="Lifts" aside={lifts.length ? `${lifts.length}` : undefined}>
        {!lifts.length && (
          <Txt variant="meta" tone="muted">Finish a workout with a completed working set and its records show here.</Txt>
        )}
        {lifts.map((l) => (
          <Row
            key={l.id}
            title={l.name}
            meta={liftSummaryMeta(l, units)}
            onPress={() => router.push({ pathname: '/lift/[id]', params: { id: l.id } })}
          />
        ))}
      </Section>
    </Page>
  );
}

export function VolumeDetail() {
  const { units } = usePrototype();
  const [weeks, setWeeks] = useState(() => ops.weeklyVolume(db, today()));
  useFocusEffect(useCallback(() => setWeeks(ops.weeklyVolume(db, today())), []));
  const points = weeks.map((w) => ({ date: w.date, value: wholeIn(w.value, units.weight) }));

  return (
    <Page title="Volume">
      <Volume />
      <Section title="Weekly">
        {weeks.length > 1 ? (
          <TrendChart
            title="Weekly volume"
            points={points}
            unit={units.weight}
            formatValue={(v) => `${Math.round(v).toLocaleString('en')} ${units.weight}`}
          />
        ) : (
          <Txt variant="meta" tone="muted">Train across two weeks to see your weekly volume over time.</Txt>
        )}
        <Txt variant="small" tone="muted" style={{ marginTop: space.s }}>
          Each point totals the 7 days ending on its date; the last is the past week.
        </Txt>
      </Section>
    </Page>
  );
}

const readLift = (id: string) => {
  let raw;
  try {
    raw = q.exercise(db, id);
  } catch (e) {
    if (!String(e).includes('Not found')) throw e;
    return undefined;
  }
  const lift = { id, ...raw, equipment: resolveEquipment(raw.source, raw.equipment) };
  return {
    lift,
    p: ops.progress(db, lift.name),
    deep: liftAnalytics(db, id),
    prs: ops
      .personalRecords(db)
      .filter((r) => r.exerciseId === id)
      .sort((a, b) => ops.recordKinds.indexOf(a.kind) - ops.recordKinds.indexOf(b.kind)),
    del: canDeleteExercise(db, id),
  };
};

type LiftState = NonNullable<ReturnType<typeof readLift>>;
type Session = ReturnType<typeof ops.progress>['sessions'][number];

const dated = (date: string) => dayLabel(parseDate(date));

const sessionSetLabel = (sets: { type: string }[], j: number) =>
  sets[j].type === 'warm-up'
    ? 'W'
    : sets[j].type === 'drop'
      ? 'D'
      : sets[j].type === 'failure'
        ? 'F'
        : String(sets.slice(0, j + 1).filter((x) => x.type === 'normal').length);

function SessionCard({ session: x, mode, current, from }: { session: Session; mode: Mode; current: boolean; from: string }) {
  const c = useColors();
  const { units, intensityScale } = usePrototype();
  const done = x.sets.filter((s) => s.completed);
  const working = done.filter(isWorkingSet);
  const reps = working.reduce((n, s) => n + s.reps, 0);
  const title = `${dated(x.date)}${current ? ' · this workout' : ''}`;
  const average = reps && +convert(working.reduce((n, s) => n + kg(s) * s.reps, 0) / reps, 'kg', units.weight).toFixed(1);
  const scaleTag = intensityScale === 'rir' ? 'RIR' : 'RPE';

  return (
    <View style={[styles.card, { backgroundColor: c.surface }]}>
      <Tap
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${x.name}`}
        onPress={() => router.push({ pathname: '/workout/[id]', params: { id: x.workoutId, from } })}
        style={styles.head}
      >
        <View style={{ flex: 1 }}>
          <Txt>{title}</Txt>
          <Txt variant="meta" tone="muted">{x.name}</Txt>
        </View>
        <Icon of={CaretRightIcon} tone="faint" />
      </Tap>
      {done.map((s, i) => {
        const set = mode === 'reps' ? `${inUnit(s, units).weight} ${units.weight} × ${s.reps}` : describeSet(s, mode, units);
        const label = sessionSetLabel(done, i);
        const spokenKind =
          label === 'W' ? 'Warm-up' : label === 'D' ? 'Drop set' : label === 'F' ? 'Failure set' : `Set ${label}`;
        const intensity = s.rpe != null ? `${scaleTag} ${formatIntensity(s.rpe, intensityScale)}` : null;
        return (
          <View
            key={s.id}
            accessible
            accessibilityLabel={`${spokenKind}, ${set}${intensity ? `, ${intensity}` : ''}${s.comment ? `, ${s.comment}` : ''}`}
            style={[styles.set, { borderColor: c.line, opacity: s.type === 'warm-up' ? 0.5 : 1 }]}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.m }}>
              <Txt variant="label" tone="muted" style={{ width: 24 }}>{label}</Txt>
              <Txt variant="label" style={{ flex: 1 }}>{set}</Txt>
              {intensity && <Txt variant="small" tone="muted">{intensity}</Txt>}
            </View>
            {s.comment && <Txt variant="meta" tone="muted" style={{ marginLeft: 24 + space.m }}>{s.comment}</Txt>}
          </View>
        );
      })}
      {!done.length && <Txt variant="meta" tone="muted" style={{ paddingVertical: space.s }}>No completed sets</Txt>}
      {mode === 'reps' && reps > 0 && (
        <Txt variant="meta" tone="muted" style={[styles.set, { borderColor: c.line }]}>
          Volume {volumeLabel(volume(x.sets), units.weight)} · {reps} reps · Avg {average} {units.weight}
        </Txt>
      )}
    </View>
  );
}

const milestoneTitle = (m: PrMilestone, units: Units) => {
  if (m.kind === 'weight') {
    const w = convert(m.weight, m.unit, units.weight);
    return `◆ Weight ${w} ${units.weight} × ${m.reps}`;
  }
  if (m.kind === 'e1rm') {
    const w = convert(m.value, 'kg', units.weight).toFixed(1);
    return `◆ e1RM ${w} ${units.weight}${m.bodyWeight > 0 ? ' with body weight' : ''}`;
  }
  return `◆ Hold ${clock(m.duration ?? m.value)}`;
};

function LiftSettings({
  lift,
  del,
  commitRef,
  onUpdated,
}: {
  lift: LiftState['lift'];
  del: LiftState['del'];
  commitRef: RefObject<(() => boolean) | null>;
  onUpdated: () => void;
}) {
  const c = useColors();
  const reveal = useContext(Reveal);
  const restRowRef = useRef<View>(null);
  const [editingRest, setEditingRest] = useState(false);
  const [sheetHeight, setSheetHeight] = useState(0);
  const [restDraft, setRestDraft] = useState<Draft>(() => ({ text: timeDigits(lift.rest), fresh: true }));
  const [restError, setRestError] = useState<string | null>(null);

  const [synced, setSynced] = useState({ name: lift.name, equipment: lift.equipment ?? '' });
  const [nameText, setNameText] = useState(lift.name);
  const [equipText, setEquipText] = useState(lift.equipment ?? '');
  if (synced.name !== lift.name || synced.equipment !== (lift.equipment ?? '')) {
    setSynced({ name: lift.name, equipment: lift.equipment ?? '' });
    setNameText(lift.name);
    setEquipText(lift.equipment ?? '');
  }
  const [editError, setEditError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!editingRest || !sheetHeight) return;
    const id = requestAnimationFrame(() =>
      restRowRef.current?.measureInWindow((_x, y, _w, h) => reveal({ bottom: y + h, sheet: sheetHeight })),
    );
    return () => cancelAnimationFrame(id);
  }, [editingRest, sheetHeight, restDraft.text, reveal]);

  const isCustom = !lift.source;
  const dirty = isCustom && (nameText.trim() !== lift.name || equipText.trim() !== (lift.equipment ?? ''));

  const openRest = () => {
    setRestDraft({ text: timeDigits(lift.rest), fresh: true });
    setRestError(null);
    setEditingRest(true);
  };

  const commitRest = () => {
    const seconds = restDraft.text === '' ? 0 : (digitSeconds(restDraft.text) ?? lift.rest);
    try {
      setExerciseRest(db, lift.id, seconds);
      setRestError(null);
      setEditingRest(false);
      reveal(null);
      onUpdated();
    } catch (e) {
      setRestError((e as Error).message);
      setEditingRest(false);
      reveal(null);
    }
  };

  const saveCustom = (): boolean => {
    if (!dirty) return true;
    setEditError(null);
    setSavedNotice(false);
    try {
      updateCustomExercise(db, lift.id, {
        name: nameText,
        equipment: equipText.trim() || null,
      });
      if (alerts().haptics) void Haptics.selectionAsync();
      setSavedNotice(true);
      onUpdated();
      return true;
    } catch (e) {
      setEditError((e as Error).message);
      return false;
    }
  };

  useEffect(() => {
    commitRef.current = saveCustom;
    return () => {
      if (commitRef.current === saveCustom) commitRef.current = null;
    };
  });

  const handleDelete = () => {
    if (!del.allowed) return;
    if (!confirmDelete) {
      if (alerts().haptics) void Haptics.selectionAsync();
      setConfirmDelete(true);
      return;
    }
    try {
      deleteCustomExercise(db, lift.id);
      commitRef.current = null;
      router.back();
    } catch (e) {
      setEditError((e as Error).message);
      setConfirmDelete(false);
    }
  };

  return (
    <Section title="Lift settings">
      <Tap
        ref={restRowRef}
        onPress={openRest}
        accessibilityLabel={`Default rest, ${clock(lift.rest)}, edit`}
        style={[styles.settingRow, { borderColor: c.line }]}
      >
        <View style={{ flex: 1 }}>
          <Txt>Default rest</Txt>
          <Txt variant="meta" tone="muted">Used when completing a set</Txt>
        </View>
        <View style={[styles.valuePill, { backgroundColor: c.raised }]}>
          <Txt variant="label">{clock(lift.rest)}</Txt>
        </View>
      </Tap>

      {restError && (
        <Txt variant="small" tone="warning" accessibilityLiveRegion="polite" style={{ marginTop: space.xs }}>
          {restError}
        </Txt>
      )}

      <BottomSheet modal open={editingRest} onClose={commitRest} onHeight={setSheetHeight}>
        <Keypad
          title="Default rest"
          decimal={false}
          draft={restDraft}
          display={digitClock(restDraft.text)}
          onChange={setRestDraft}
          onDone={commitRest}
        />
      </BottomSheet>

      {isCustom && (
        <View style={[styles.customGroup, { borderColor: c.line }]}>
          <Txt variant="caps" tone="muted">Custom exercise</Txt>

          <Txt variant="small" tone="muted" style={{ marginTop: space.m }}>Name</Txt>
          <TextInput
            value={nameText}
            onChangeText={(t) => {
              setNameText(t);
              setEditError(null);
              setSavedNotice(false);
            }}
            onBlur={() => {
              if (dirty) saveCustom();
            }}
            onSubmitEditing={() => {
              if (dirty) saveCustom();
            }}
            placeholder="Exercise name"
            placeholderTextColor={c.faint}
            accessibilityLabel="Exercise name"
            style={[styles.textField, { backgroundColor: c.raised, color: c.text }]}
          />

          <Txt variant="small" tone="muted" style={{ marginTop: space.m }}>Equipment</Txt>
          <TextInput
            value={equipText}
            onChangeText={(t) => {
              setEquipText(t);
              setEditError(null);
              setSavedNotice(false);
            }}
            onBlur={() => {
              if (dirty) saveCustom();
            }}
            onSubmitEditing={() => {
              if (dirty) saveCustom();
            }}
            placeholder="e.g. Barbell, Dumbbell, Cable"
            placeholderTextColor={c.faint}
            accessibilityLabel="Equipment"
            style={[styles.textField, { backgroundColor: c.raised, color: c.text }]}
          />

          {dirty && (
            <Tap
              onPress={saveCustom}
              style={[styles.saveBtn, { backgroundColor: c.accent }]}
            >
              <Txt variant="label" tone="onAccent">Save changes</Txt>
            </Tap>
          )}

          {editError && (
            <Txt variant="small" tone="warning" accessibilityLiveRegion="polite" style={{ marginTop: space.s }}>
              {editError}
            </Txt>
          )}
          {savedNotice && !dirty && (
            <Txt variant="small" tone="muted" accessibilityLiveRegion="polite" style={{ marginTop: space.s }}>
              Saved.
            </Txt>
          )}

          <View style={[styles.deleteBlock, { borderColor: c.line }]}>
            <Tap
              disabled={!del.allowed}
              onPress={handleDelete}
              accessibilityState={{ disabled: !del.allowed }}
              accessibilityLabel={
                !del.allowed
                  ? `Delete custom exercise disabled, ${del.reason ?? 'cannot delete'}`
                  : confirmDelete
                    ? 'Tap again to delete custom exercise'
                    : 'Delete custom exercise'
              }
              style={[
                styles.deleteBtn,
                { borderColor: c.line, opacity: del.allowed ? 1 : 0.4 },
              ]}
            >
              <Txt variant="label" tone="muted">
                {confirmDelete ? 'Tap again to delete exercise' : 'Delete custom exercise'}
              </Txt>
            </Tap>
            {!del.allowed && del.reason && (
              <Txt variant="small" tone="muted" style={{ marginTop: space.xs }}>
                {del.reason}.
              </Txt>
            )}
          </View>
        </View>
      )}
    </Section>
  );
}

export function LiftDetail() {
  const c = useColors();
  const navigation = useNavigation();
  const { units, intensityScale } = usePrototype();
  const { id, workout } = useLocalSearchParams<{ id: string; workout?: string }>();
  const [state, setState] = useState(() => readLift(id));
  const [tab, setTab] = useState<'history' | 'records'>('history');
  const [by, setBy] = useState<'weight' | 'reps'>('weight');
  const [all, setAll] = useState(false);
  const [allPrs, setAllPrs] = useState(false);
  const commitSettingsRef = useRef<(() => boolean) | null>(null);
  useFocusEffect(useCallback(() => setState(readLift(id)), [id]));
  useEffect(
    () =>
      navigation.addListener('beforeRemove', (e) => {
        if (commitSettingsRef.current && !commitSettingsRef.current()) e.preventDefault();
      }),
    [navigation],
  );

  if (!state) {
    return (
      <Page title="Stats">
        <Txt tone="muted" style={{ marginTop: space.l }}>Lift not found</Txt>
      </Page>
    );
  }

  const { lift, p, deep, prs, del } = state;
  const w = (s: Session['sets'][number], weight = s.weight) => inUnit({ ...s, weight }, units).weight;
  const open = (workoutId: string) => () => router.push({ pathname: '/workout/[id]', params: { id: workoutId, from: lift.name } });
  const rows =
    lift.mode === 'duration'
      ? p.holds.map((r) => ({ hit: r, title: r.set.weight ? `${w(r.set)} ${units.weight}` : 'Bodyweight', meta: clock(r.set.duration ?? 0) }))
      : lift.mode !== 'reps'
        ? []
        : by === 'weight'
          ? p.reps.map((r) => ({ hit: r, title: `${w(r.set)} ${units.weight}`, meta: `${r.set.reps} rep${r.set.reps === 1 ? '' : 's'}` }))
          : p.weights.map((r) => ({ hit: r, title: `${r.set.reps} rep${r.set.reps === 1 ? '' : 's'}`, meta: `${w(r.set)} ${units.weight}` }));
  const max = (weight: number) => p.estimate && w(p.estimate.set, weight).toFixed(1);
  const bestOneRm = p.estimate ? Number(w(p.estimate.set, p.estimate.value).toFixed(1)) : undefined;
  const scaleTag = intensityScale === 'rir' ? 'RIR' : 'RPE';
  const shownTimeline = allPrs ? deep.prTimeline : deep.prTimeline.slice(0, 8);

  return (
    <Page title={lift.name}>
      <Segmented
        label="Lift view"
        value={tab}
        options={[
          ['history', 'History'],
          ['records', 'Records'],
        ]}
        onChange={(next) => {
          if (next !== tab && commitSettingsRef.current && !commitSettingsRef.current()) return;
          setTab(next);
        }}
        style={{ marginTop: space.m }}
      />
      {tab === 'history' ? (
        <>
          {!p.sessions.length && <Txt variant="meta" tone="muted" style={{ marginTop: space.l }}>No finished sessions yet.</Txt>}
          {(all ? p.sessions : p.sessions.slice(0, 10)).map((x) => (
            <SessionCard key={x.workoutId} session={x} mode={lift.mode} current={x.workoutId === workout} from={lift.name} />
          ))}
          {p.sessions.length > 10 && (
            <Tap onPress={() => setAll(!all)} style={[styles.more, { borderColor: c.line }]}>
              <Txt variant="label" tone="muted">{all ? 'Recent sessions' : `All ${p.sessions.length} sessions`}</Txt>
            </Tap>
          )}
        </>
      ) : (
        <>
          {(lift.mode === 'reps' || lift.mode === 'duration') && (
            <Section title={lift.mode === 'reps' ? 'Best sets' : 'Longest holds'}>
              {lift.mode === 'reps' && (
                <Segmented
                  label="Best sets by"
                  value={by}
                  options={[
                    ['weight', 'Weight'],
                    ['reps', 'Reps'],
                  ]}
                  onChange={setBy}
                  style={{ marginBottom: space.s }}
                />
              )}
              {!rows.length && (
                <Txt variant="meta" tone="muted">Finish a workout with a completed working set and its records show here.</Txt>
              )}
              {rows.map((r) => (
                <Row key={r.hit.set.id + r.title} title={r.title} meta={`${r.meta} · ${dated(r.hit.date)}`} onPress={open(r.hit.workoutId)} />
              ))}
            </Section>
          )}

          {prs.map((r) => [r, ...recordLabel(r, units).split(' · ')] as const).map(([r, best, change]) => (
            <Section key={r.kind} title={kindNames[r.kind]}>
              <Row
                title={best}
                meta={change}
                starred={r.starred}
                onPress={() => {
                  ops.starRecord(db, r.exerciseId, r.kind, !r.starred);
                  setState(readLift(id));
                }}
              />
              {r.trend.length > 1 && <RecordTrend record={r} />}
            </Section>
          ))}

          {p.estimate && (
            <Section title="Rep maxes" aside={`${units.weight}${p.estimate.set.bodyWeight ? ' with body weight' : ''}`}>
              <View
                accessible
                accessibilityLabel={`Rep maxes from best e1RM: ${p.maxes.map((m) => `${m.reps} reps about ${max(m.weight)} ${units.weight}`).join(', ')}`}
                style={styles.maxes}
              >
                {p.maxes.map((m) => (
                  <View key={m.reps} style={{ flexGrow: 1, minWidth: 64 }}>
                    <Txt variant="caps" tone="muted">{m.reps}RM</Txt>
                    <Txt variant="label">≈ {max(m.weight)}</Txt>
                  </View>
                ))}
              </View>
              <Txt variant="small" tone="muted" style={{ marginTop: space.s }}>
                From best e1RM = {p.estimate.set.bodyWeight ? '(body weight + weight)' : 'weight'} × (1 + reps / 30), working sets only.
              </Txt>
            </Section>
          )}

          {lift.mode === 'reps' && (
            <Section title="Load calculator">
              <Row
                title="Calculate % loads & plates"
                meta={
                  bestOneRm
                    ? `Pre-filled from best e1RM (${bestOneRm.toFixed(1)} ${units.weight})`
                    : 'Estimate 1RM, % loads & barbell plates'
                }
                onPress={() =>
                  router.push({
                    pathname: '/calculators',
                    params: {
                      ...(bestOneRm ? { oneRm: String(bestOneRm) } : {}),
                      exerciseId: lift.id,
                    },
                  })
                }
              />
            </Section>
          )}

          {deep.totalWorkingSets > 0 && (
            <Section title="Volume & effort" aside={deep.avgRpe != null ? `Avg ${scaleTag} ${formatIntensity(deep.avgRpe, intensityScale)}` : undefined}>
              <Txt variant="meta" tone="muted">
                {p.sessions.length} session{p.sessions.length === 1 ? '' : 's'} · {deep.totalWorkingSets} set{deep.totalWorkingSets === 1 ? '' : 's'}
                {deep.totalVolume > 0 ? ` · ${volumeLabel(deep.totalVolume, units.weight)} total` : ''}
              </Txt>
              {deep.volumeTrend.length >= 2 && (
                <View style={{ marginTop: space.m }}>
                  <TrendChart
                    title="Session volume"
                    points={deep.volumeTrend.map((pt) => ({ date: pt.date, value: wholeIn(pt.value, units.weight) }))}
                    unit={units.weight}
                    formatValue={(v) => `${Math.round(v).toLocaleString('en')} ${units.weight}`}
                  />
                </View>
              )}
              {deep.rpeTrend.length >= 2 && (
                <View style={{ marginTop: space.l }}>
                  <TrendChart
                    title={`Session avg ${scaleTag}`}
                    points={deep.rpeTrend.map((pt) => ({
                      date: pt.date,
                      value: intensityScale === 'rir' ? rpeToRir(pt.value) : pt.value,
                    }))}
                    formatValue={(v) => `${scaleTag} ${v.toFixed(1)}`}
                    height={96}
                  />
                </View>
              )}
            </Section>
          )}

          {deep.prTimeline.length > 0 && (
            <Section title="PR timeline" aside={`${deep.prTimeline.length}`}>
              {shownTimeline.map((m, i) => (
                <Row
                  key={`${m.workoutId}-${m.kind}-${i}`}
                  title={milestoneTitle(m, units)}
                  meta={`${dated(m.date)} · ${m.workoutName}`}
                  onPress={open(m.workoutId)}
                />
              ))}
              {deep.prTimeline.length > 8 && (
                <Tap onPress={() => setAllPrs(!allPrs)} style={[styles.ghost, { borderColor: c.line }]}>
                  <Txt variant="label">{allPrs ? 'Recent milestones' : `All ${deep.prTimeline.length} milestones`}</Txt>
                </Tap>
              )}
            </Section>
          )}

          <Section title="Note">
            <ExerciseNote exerciseId={lift.id} name={lift.name} note={lift.note} />
          </Section>

          <LiftSettings key={lift.id} lift={lift} del={del} commitRef={commitSettingsRef} onUpdated={() => setState(readLift(id))} />
        </>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s },
  consistencyGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s },
  statTile: { flexBasis: '46%', flexGrow: 1, borderRadius: radius.m, paddingHorizontal: space.m, paddingVertical: space.s + 2 },
  goalDots: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: space.xs },
  goalDot: { width: 7, height: 7, borderRadius: radius.pill },
  muscleCallout: { borderRadius: radius.m, padding: space.m, marginTop: space.m },
  muscleCalloutHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.s },
  statusBadge: { borderRadius: radius.pill, paddingHorizontal: space.s, paddingVertical: 2 },
  muscleItem: { borderTopWidth: StyleSheet.hairlineWidth },
  muscleItemSelected: { borderRadius: radius.m, borderTopWidth: 0, paddingHorizontal: space.m, marginHorizontal: -space.m, marginVertical: space.xs },
  muscleRow: { flexDirection: 'row', alignItems: 'center', gap: space.s, paddingVertical: space.s + 2 },
  muscleDetail: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: space.s, paddingBottom: space.m },
  musclePillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginBottom: space.s },
  breakdownRow: { flexDirection: 'row', gap: space.s, paddingVertical: space.xs },
  balancesWrap: { gap: space.m, marginTop: space.l, paddingTop: space.m, borderTopWidth: StyleSheet.hairlineWidth },
  readinessRow: { flexDirection: 'row', gap: space.m },
  insightBox: { borderRadius: radius.m, paddingHorizontal: space.m, paddingVertical: space.s + 2, marginTop: space.m },
  head: { flexDirection: 'row', alignItems: 'center', paddingBottom: space.s },
  card: { borderRadius: radius.l, padding: 18, marginTop: space.m },
  set: { paddingVertical: space.s, borderTopWidth: StyleSheet.hairlineWidth, gap: space.xs },
  more: { alignItems: 'center', justifyContent: 'center', minHeight: touch.min, borderWidth: 1, borderRadius: radius.pill, marginTop: space.m },
  ghost: { alignSelf: 'flex-start', marginTop: space.m, paddingHorizontal: space.l, borderWidth: 1, borderRadius: radius.pill },
  maxes: { flexDirection: 'row', flexWrap: 'wrap', rowGap: space.xs },
  settingRow: { flexDirection: 'row', alignItems: 'center', gap: space.m, paddingVertical: space.s, borderTopWidth: StyleSheet.hairlineWidth },
  valuePill: { borderRadius: radius.s, paddingHorizontal: space.m, paddingVertical: space.xs + 2 },
  customGroup: { marginTop: space.l, paddingTop: space.m, borderTopWidth: StyleSheet.hairlineWidth },
  textField: { borderRadius: radius.s, paddingHorizontal: space.m, minHeight: 48, ...type.input, marginTop: space.xs },
  saveBtn: { minHeight: touch.min, borderRadius: radius.m, alignItems: 'center', marginTop: space.m },
  deleteBlock: { marginTop: space.l, paddingTop: space.m, borderTopWidth: StyleSheet.hairlineWidth },
  deleteBtn: { alignItems: 'center', borderRadius: radius.m, borderWidth: 1, paddingHorizontal: space.l },
});
