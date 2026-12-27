import * as Haptics from 'expo-haptics';
import { router, useFocusEffect } from 'expo-router';
import { CaretLeftIcon } from 'phosphor-react-native/src/icons/CaretLeft';
import { CaretRightIcon } from 'phosphor-react-native/src/icons/CaretRight';
import { MagnifyingGlassIcon } from 'phosphor-react-native/src/icons/MagnifyingGlass';
import { XIcon } from 'phosphor-react-native/src/icons/X';
import { memo, useCallback, useDeferredValue, useMemo, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';

import type { WeightUnit } from '@/data/queries';
import { type CalendarMonthDay, calendarMonth, historyMonths, searchWorkouts, type WorkoutListItem } from '@/domain/analytics';
import { convert } from '@/domain/rules';
import * as ops from '@/domain/workouts';
import { db } from '@/platform/db';
import { alerts } from '@/platform/notifications';

import { dayLabel, parseDate, Row } from './home';
import { Page } from './measurements';
import { today } from './plan';
import { Icon, radius, space, Tap, touch, Txt, type, useColors, usePrototype } from './theme';
import { Chip } from './workout';

const PAGE_SIZE = 40;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

const heatLevel = (sets: number) => (sets === 0 ? 0 : sets < 5 ? 1 : sets < 9 ? 2 : sets < 15 ? 3 : 4);

const formatVolume = (volumeKg: number, unit: WeightUnit) => {
  const converted = convert(volumeKg, 'kg', unit);
  if (unit === 'kg' && converted >= 1000) return `${(converted / 1000).toFixed(1)} t`;
  return `${Math.round(converted).toLocaleString('en')} ${unit}`;
};

const monthTitle = (ym: string) => parseDate(`${ym}-01`).toLocaleDateString('en', { month: 'long', year: 'numeric' });

const monthStats = (workouts: number, workingSets: number, volumeKg: number, unit: WeightUnit) => {
  const parts = [`${workouts} workout${workouts === 1 ? '' : 's'}`, `${workingSets} set${workingSets === 1 ? '' : 's'}`];
  if (volumeKg > 0) parts.push(formatVolume(volumeKg, unit));
  return parts.join(' · ');
};

export function History() {
  const [tab, setTab] = useState<'workouts' | 'calendar'>('workouts');
  const [now, setNow] = useState(today);
  const [rev, setRev] = useState(0);

  useFocusEffect(
    useCallback(() => {
      setNow(today());
      setRev((n) => n + 1);
    }, []),
  );

  return (
    <Page title="History">
      <View accessibilityRole="radiogroup" accessibilityLabel="History view" style={styles.tabs}>
        <Chip label="Workouts" selected={tab === 'workouts'} onPress={() => setTab('workouts')} />
        <Chip label="Calendar" selected={tab === 'calendar'} onPress={() => setTab('calendar')} />
      </View>
      {tab === 'workouts' ? <WorkoutsTab rev={rev} /> : <CalendarTab now={now} rev={rev} />}
      <View style={{ height: space.xxl }} />
    </Page>
  );
}

function WorkoutsTab({ rev }: { rev: number }) {
  const c = useColors();
  const { units } = usePrototype();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const deferred = useDeferredValue(query);
  const trimmed = deferred.trim();

  const onQueryChange = (text: string) => {
    setQuery(text);
    setLimit(PAGE_SIZE);
  };

  const months = useMemo(() => {
    void rev;
    return historyMonths(db);
  }, [rev]);

  const monthByKey = useMemo(() => new Map(months.map((m) => [m.month, m])), [months]);
  const totalWorkouts = useMemo(() => months.reduce((sum, m) => sum + m.workouts, 0), [months]);

  const { items, hasMore } = useMemo(() => {
    void rev;
    const rows = searchWorkouts(db, { query: trimmed || undefined, limit: limit + 1 });
    return {
      items: rows.length > limit ? rows.slice(0, limit) : rows,
      hasMore: rows.length > limit,
    };
  }, [rev, trimmed, limit]);

  const groups = useMemo(() => {
    const out: { month: string; workouts: WorkoutListItem[] }[] = [];
    for (const w of items) {
      const ym = w.date.slice(0, 7);
      const last = out[out.length - 1];
      if (last && last.month === ym) last.workouts.push(w);
      else out.push({ month: ym, workouts: [w] });
    }
    return out;
  }, [items]);

  return (
    <>
      <View style={[styles.searchBox, { backgroundColor: c.surface, borderColor: c.line }]}>
        <Icon of={MagnifyingGlassIcon} size="s" tone="muted" />
        <TextInput
          value={query}
          onChangeText={onQueryChange}
          placeholder="Search workouts, exercises, notes"
          placeholderTextColor={c.faint}
          accessibilityLabel="Search workouts, exercises, notes"
          returnKeyType="search"
          autoCorrect={false}
          style={[styles.searchInput, { color: c.text }]}
        />
        {query.length > 0 && (
          <Tap accessibilityLabel="Clear search" onPress={() => onQueryChange('')} style={styles.clearBtn}>
            <Icon of={XIcon} size="s" tone="muted" />
          </Tap>
        )}
      </View>

      {!trimmed && totalWorkouts > 0 && (
        <View style={[styles.summaryStrip, { backgroundColor: c.surface }]}>
          <View style={styles.summaryCell} accessible accessibilityLabel={`${totalWorkouts} workout${totalWorkouts === 1 ? '' : 's'} total`}>
            <Txt variant="caps" tone="muted">Workouts</Txt>
            <Txt variant="value" style={{ marginTop: space.xs }}>{totalWorkouts.toLocaleString('en')}</Txt>
          </View>
          <View style={[styles.summaryDivider, { backgroundColor: c.line }]} />
          <View style={styles.summaryCell} accessible accessibilityLabel={`${months.length} month${months.length === 1 ? '' : 's'} active`}>
            <Txt variant="caps" tone="muted">Months active</Txt>
            <Txt variant="value" style={{ marginTop: space.xs }}>{months.length}</Txt>
          </View>
        </View>
      )}

      {groups.length === 0 ? (
        <View style={[styles.card, { backgroundColor: c.surface }]}>
          <Txt variant="body">{trimmed ? `No workouts match “${trimmed}”` : 'No finished workouts yet'}</Txt>
          <Txt variant="meta" tone="muted" style={{ marginTop: space.xs }}>
            {trimmed
              ? 'Try another workout name, exercise or note.'
              : 'Finish a workout and your full training history will appear here.'}
          </Txt>
          {trimmed.length > 0 && (
            <Tap onPress={() => onQueryChange('')} style={[styles.ghost, { borderColor: c.line }]}>
              <Txt variant="label">Clear search</Txt>
            </Tap>
          )}
        </View>
      ) : (
        groups.map((g) => {
          const full = !trimmed ? monthByKey.get(g.month) : undefined;
          const count = full ? full.workouts : g.workouts.length;
          const sets = full ? full.workingSets : g.workouts.reduce((sum, w) => sum + w.workingSets, 0);
          const vol = full ? full.volume : g.workouts.reduce((sum, w) => sum + w.volume, 0);
          const heading = monthTitle(g.month);
          const stats = monthStats(count, sets, vol, units.weight);
          return (
            <View key={g.month} style={[styles.card, { backgroundColor: c.surface }]}>
              <View style={styles.monthHead} accessible accessibilityRole="header" accessibilityLabel={`${heading} · ${stats}`}>
                <Txt variant="label">{heading}</Txt>
                <Txt variant="small" tone="muted">{stats}</Txt>
              </View>
              {g.workouts.map((w) => (
                <HistoryWorkoutRow key={w.id} workout={w} unit={units.weight} />
              ))}
            </View>
          );
        })
      )}

      {hasMore && (
        <Tap onPress={() => setLimit((n) => n + PAGE_SIZE)} style={[styles.showMore, { borderColor: c.line }]}>
          <Txt variant="label">Show more</Txt>
        </Tap>
      )}
    </>
  );
}

function HistoryWorkoutRow({ workout: w, unit }: { workout: WorkoutListItem; unit: WeightUnit }) {
  const c = useColors();
  const metaParts = [dayLabel(parseDate(w.date))];
  if (w.minutes > 0) metaParts.push(`${w.minutes} min`);
  metaParts.push(`${w.workingSets} set${w.workingSets === 1 ? '' : 's'}`);
  if (w.volume > 0) metaParts.push(formatVolume(w.volume, unit));
  const meta = metaParts.join(' · ');
  const preview = w.exerciseNames.join(', ');
  return (
    <Tap
      accessibilityLabel={`${w.name}, ${meta}${preview ? `, ${preview}` : ''}`}
      onPress={() => router.push({ pathname: '/workout/[id]', params: { id: w.id, from: 'History' } })}
      style={[styles.workoutRow, { borderColor: c.line }]}
    >
      <View style={{ flex: 1 }}>
        <Txt>{w.name}</Txt>
        <Txt variant="meta" tone="muted" style={{ marginTop: 2 }}>{meta}</Txt>
        {preview.length > 0 && (
          <Txt variant="small" tone="muted" numberOfLines={2} style={{ marginTop: space.xs }}>
            {preview}
          </Txt>
        )}
      </View>
      <Icon of={CaretRightIcon} tone="faint" />
    </Tap>
  );
}

type DayCellProps = {
  day: CalendarMonthDay;
  now: string;
  selected: boolean;
  onSelect: (date: string) => void;
};

const CalendarCell = memo(function CalendarCell({ day: d, now, selected, onSelect }: DayCellProps) {
  const c = useColors();
  const isToday = d.date === now;
  const isPlanned = !!d.plannedName && !d.plannedDone && d.date >= now;
  const isFuture = !isPlanned && d.date > now;
  const level = heatLevel(d.sets);
  const bg = isPlanned || isFuture ? 'transparent' : c.heat[level];
  const numberTone = isPlanned || isFuture ? 'muted' : level >= 3 ? 'onAccent' : 'text';
  const dotColor = isPlanned || isFuture ? c.text : level >= 3 ? c.onAccent : c.text;

  const spokenDate = parseDate(d.date).toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const spoken = `${spokenDate}, ${d.date > now ? 'future' : `${d.sets} working set${d.sets === 1 ? '' : 's'}`}${d.plannedName ? `, ${d.plannedDone ? 'done' : 'planned'} ${d.plannedName}` : ''}${isToday ? ', today' : ''}`;

  return (
    <Tap
      accessibilityLabel={spoken}
      accessibilityState={{ selected }}
      onPress={() => onSelect(d.date)}
      style={styles.cellTouch}
    >
      <View
        style={[
          styles.cell,
          { backgroundColor: bg, opacity: d.inMonth ? 1 : 0.35 },
          isPlanned && { borderWidth: 1.5, borderStyle: 'dashed', borderColor: c.muted },
          isFuture && { borderWidth: 1.5, borderColor: c.faint },
          isToday && !isPlanned && { borderWidth: 1.5, borderColor: c.text },
          selected && { outlineWidth: 2, outlineColor: c.muted, outlineOffset: 2, outlineStyle: 'solid' },
        ]}
      >
        <Txt variant="small" tone={numberTone} numberOfLines={1} adjustsFontSizeToFit style={level > 0 || isToday ? { fontWeight: '700' } : undefined}>
          {d.day}
        </Txt>
        {isToday && <View style={[styles.todayDot, { backgroundColor: dotColor }]} />}
      </View>
    </Tap>
  );
});

function CalendarTab({ now, rev }: { now: string; rev: number }) {
  const c = useColors();
  const reduce = useReducedMotion();
  const [todayYear, todayMonth] = now.split('-').map(Number);
  const [cursor, setCursor] = useState(() => ({ year: todayYear, month: todayMonth }));
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const curIdx = cursor.year * 12 + (cursor.month - 1);
  const todayIdx = todayYear * 12 + (todayMonth - 1);
  const maxIdx = todayIdx + 1;
  const isCurrentMonth = curIdx === todayIdx;
  const canGoNext = curIdx < maxIdx;

  const stepMonth = (delta: -1 | 1) => {
    const nextIdx = curIdx + delta;
    if (nextIdx > maxIdx) return;
    const nextYear = Math.floor(nextIdx / 12);
    const nextMonth = (nextIdx % 12) + 1;
    if (nextYear < 1900) return;
    if (alerts().haptics) void Haptics.selectionAsync();
    setCursor({ year: nextYear, month: nextMonth });
    setSelectedDate(null);
  };

  const jumpToday = () => {
    if (alerts().haptics) void Haptics.selectionAsync();
    setCursor({ year: todayYear, month: todayMonth });
    setSelectedDate(now);
  };

  const toggleDate = useCallback((date: string) => {
    if (alerts().haptics) void Haptics.selectionAsync();
    setSelectedDate((current) => (current === date ? null : date));
  }, []);

  const days = useMemo(() => {
    void rev;
    return calendarMonth(db, cursor.year, cursor.month, now);
  }, [rev, cursor.year, cursor.month, now]);

  const rows = useMemo(
    () => Array.from({ length: days.length / 7 }, (_, r) => days.slice(r * 7, r * 7 + 7)),
    [days],
  );

  const monthTotals = useMemo(() => {
    let workouts = 0;
    let sets = 0;
    for (const d of days) {
      if (!d.inMonth) continue;
      workouts += d.workouts;
      sets += d.sets;
    }
    return { workouts, sets };
  }, [days]);

  const ym = `${String(cursor.year).padStart(4, '0')}-${String(cursor.month).padStart(2, '0')}`;
  const selectedDay = selectedDate ? days.find((d) => d.date === selectedDate) ?? null : null;

  return (
    <View style={[styles.card, { backgroundColor: c.surface }]}>
      <View style={styles.calHeader}>
        <Tap accessibilityLabel="Previous month" onPress={() => stepMonth(-1)} style={[styles.stepBtn, { backgroundColor: c.raised }]}>
          <Icon of={CaretLeftIcon} size="s" tone="muted" />
        </Tap>
        <View style={styles.calTitleWrap}>
          <Txt variant="heading" accessibilityRole="header" style={{ textAlign: 'center' }}>
            {monthTitle(ym)}
          </Txt>
          <Txt variant="small" tone="muted" style={{ marginTop: 2, textAlign: 'center' }}>
            {monthTotals.workouts > 0
              ? `${monthTotals.workouts} workout${monthTotals.workouts === 1 ? '' : 's'} · ${monthTotals.sets} set${monthTotals.sets === 1 ? '' : 's'}`
              : 'No workouts logged'}
          </Txt>
        </View>
        <Tap
          accessibilityLabel="Next month"
          disabled={!canGoNext}
          onPress={() => stepMonth(1)}
          style={[styles.stepBtn, { backgroundColor: c.raised, opacity: canGoNext ? 1 : 0.3 }]}
        >
          <Icon of={CaretRightIcon} size="s" tone="muted" />
        </Tap>
      </View>

      {!isCurrentMonth && (
        <View style={styles.todayRow}>
          <Tap onPress={jumpToday} hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }} style={[styles.todayPill, { borderColor: c.line }]}>
            <Txt variant="small" style={{ fontWeight: '700' }}>Today</Txt>
          </Tap>
        </View>
      )}

      <View style={styles.weekdays} accessible={false} importantForAccessibility="no-hide-descendants">
        {WEEKDAYS.map((w) => (
          <View key={w} style={styles.weekdaySlot}>
            <Txt variant="small" tone="muted">{w}</Txt>
          </View>
        ))}
      </View>

      <View style={styles.grid}>
        {rows.map((row, idx) => (
          <View key={idx} style={styles.gridRow}>
            {row.map((d) => (
              <CalendarCell key={d.date} day={d} now={now} selected={d.date === selectedDate} onSelect={toggleDate} />
            ))}
          </View>
        ))}
      </View>

      {selectedDay && (
        <Animated.View key={selectedDay.date} entering={reduce ? undefined : FadeIn.duration(160)}>
          <CalendarDayDetail day={selectedDay} now={now} rev={rev} />
        </Animated.View>
      )}

      <View style={styles.legend}>
        <Txt variant="small" tone="muted">Less</Txt>
        {c.heat.map((color) => (
          <View key={color} style={[styles.legendDot, { backgroundColor: color }]} />
        ))}
        <Txt variant="small" tone="muted">More ·</Txt>
        <View style={[styles.legendDot, { borderWidth: 1.5, borderStyle: 'dashed', borderColor: c.muted }]} />
        <Txt variant="small" tone="muted">Planned ·</Txt>
        <View style={[styles.legendDot, { borderWidth: 1.5, borderColor: c.faint }]} />
        <Txt variant="small" tone="muted">Future</Txt>
      </View>
    </View>
  );
}

function CalendarDayDetail({ day, now, rev }: { day: CalendarMonthDay; now: string; rev: number }) {
  const c = useColors();
  const workouts = useMemo(() => {
    void rev;
    return ops.workoutsOn(db, day.date);
  }, [rev, day.date]);

  const parsed = parseDate(day.date);
  const sameYear = parsed.getFullYear() === parseDate(now).getFullYear();
  const title = parsed.toLocaleDateString('en', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: sameYear ? undefined : 'numeric',
  });
  const isPlanned = !!day.plannedName && !day.plannedDone && day.date >= now;
  const status = isPlanned ? 'Planned' : day.date > now ? 'Future' : `${day.sets} working set${day.sets === 1 ? '' : 's'}`;

  const logOnDate = () => {
    const id = ops.logWorkout(db, day.date);
    router.dismissTo({ pathname: '/', params: { open: id } });
  };

  return (
    <View style={[styles.dayCard, { backgroundColor: c.raised }]}>
      <View style={styles.dayCardHead}>
        <Txt variant="label">{title}</Txt>
        <Txt variant="meta" tone="muted">{status}</Txt>
      </View>

      {day.plannedName && (
        <View style={[styles.planned, { borderColor: c.muted }]}>
          <Txt>{day.plannedName}</Txt>
          <Txt variant="meta" tone="muted">{day.plannedDone ? 'Done' : 'Planned'}</Txt>
        </View>
      )}

      {workouts.map((w) => {
        const sets = w.exercises.flatMap((e) => e.sets).filter((s) => s.completed && s.type !== 'warm-up').length;
        const minutes = Math.max(0, Math.round((Date.parse(w.finishedAt ?? w.startedAt) - Date.parse(w.startedAt)) / 60000));
        return (
          <Row
            key={w.id}
            title={w.name}
            meta={`${minutes ? `${minutes} min · ` : ''}${sets} set${sets === 1 ? '' : 's'}`}
            onPress={() => router.push({ pathname: '/workout/[id]', params: { id: w.id, from: 'History' } })}
          />
        );
      })}

      {!workouts.length && !day.plannedName && (
        <Txt variant="meta" tone="muted">{day.date <= now ? 'Nothing logged.' : 'Rest day.'}</Txt>
      )}

      {day.date <= now && (
        <Tap onPress={logOnDate} style={[styles.ghost, { borderColor: c.line }]}>
          <Txt variant="label">Log workout</Txt>
        </Tap>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.m },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    marginTop: space.m,
    paddingLeft: space.l,
    paddingRight: space.xs,
    borderRadius: radius.m,
    borderWidth: 1,
    minHeight: 48,
  },
  searchInput: { flex: 1, minWidth: 0, ...type.input, paddingVertical: space.s },
  clearBtn: { width: touch.min, height: touch.min, alignItems: 'center', justifyContent: 'center' },
  summaryStrip: { flexDirection: 'row', alignItems: 'center', borderRadius: radius.l, padding: 18, marginTop: space.m },
  summaryCell: { flex: 1 },
  summaryDivider: { width: StyleSheet.hairlineWidth, alignSelf: 'stretch', marginHorizontal: space.l },
  card: { borderRadius: radius.l, padding: 18, marginTop: space.m },
  monthHead: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.m, rowGap: space.xs, justifyContent: 'space-between', alignItems: 'baseline', marginBottom: space.s },
  workoutRow: { flexDirection: 'row', alignItems: 'center', gap: space.m, paddingVertical: space.m, borderTopWidth: StyleSheet.hairlineWidth },
  showMore: { alignSelf: 'center', marginTop: space.l, paddingHorizontal: space.xl, borderWidth: 1, borderRadius: radius.pill },
  ghost: { alignSelf: 'flex-start', marginTop: space.m, paddingHorizontal: space.l, borderWidth: 1, borderRadius: radius.pill },
  calHeader: { flexDirection: 'row', alignItems: 'center', gap: space.s },
  stepBtn: { width: touch.min, height: touch.min, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
  calTitleWrap: { flex: 1, minWidth: 0, alignItems: 'center' },
  todayRow: { alignItems: 'center', marginTop: space.s },
  todayPill: { minHeight: 32, paddingHorizontal: space.l, borderWidth: 1, borderRadius: radius.pill, alignItems: 'center' },
  weekdays: { flexDirection: 'row', marginTop: space.l, marginBottom: space.xs },
  weekdaySlot: { flex: 1, alignItems: 'center' },
  grid: { gap: space.xs },
  gridRow: { flexDirection: 'row', gap: space.xs },
  cellTouch: { flex: 1, minHeight: touch.min, alignItems: 'center', justifyContent: 'center' },
  cell: { width: '100%', maxWidth: 42, aspectRatio: 1, borderRadius: radius.s, alignItems: 'center', justifyContent: 'center' },
  todayDot: { position: 'absolute', bottom: 4, width: 4, height: 4, borderRadius: 2 },
  dayCard: { borderRadius: radius.m, padding: space.l, marginTop: space.l },
  dayCardHead: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.m, justifyContent: 'space-between', alignItems: 'baseline', marginBottom: space.m },
  planned: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: space.m, marginBottom: space.s, borderWidth: 1.5, borderStyle: 'dashed', borderRadius: radius.s },
  legend: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: space.l },
  legendDot: { width: 10, height: 10, borderRadius: 5 },
});
