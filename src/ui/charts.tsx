import { Canvas, Circle, Line, LinearGradient, Path, Skia, vec } from '@shopify/react-native-skia';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { alerts } from '@/platform/notifications';

import { radius, space, Txt, useColors } from './theme';

export type ChartPoint = { date: string; value: number; label?: string };

const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);

const parseIsoDate = (date: string) => {
  const parts = date.split('-').map(Number);
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }
  return new Date(date);
};

const formatDateShort = (date: string) => {
  const d = parseIsoDate(date);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString('en', {
    day: 'numeric',
    month: 'short',
    year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
};

const hexAlpha = (hex: string, alpha: number) => {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

const formatDefaultValue = (v: number, unit?: string) => {
  if (!Number.isFinite(v)) return '–';
  const text = Number.isInteger(v) ? v.toLocaleString('en') : v.toFixed(1);
  return unit ? `${text} ${unit}` : text;
};

const formatCompactNumber = (v: number) => {
  if (!Number.isFinite(v)) return '0';
  return Number.isInteger(v) ? v.toLocaleString('en') : v.toFixed(1);
};

const buildSmoothPaths = (pts: { x: number; y: number }[], baselineY: number) => {
  const line = Skia.Path.Make();
  const area = Skia.Path.Make();
  const n = pts.length;
  if (n === 0) return { line, area };

  line.moveTo(pts[0].x, pts[0].y);
  area.moveTo(pts[0].x, baselineY);
  area.lineTo(pts[0].x, pts[0].y);

  if (n === 1) {
    area.close();
    return { line, area };
  }

  if (n === 2) {
    line.lineTo(pts[1].x, pts[1].y);
    area.lineTo(pts[1].x, pts[1].y);
    area.lineTo(pts[1].x, baselineY);
    area.close();
    return { line, area };
  }

  // Fritsch-Carlson monotone cubic interpolation prevents overshoot on flat or steep segments.
  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const d = pts[i + 1].x - pts[i].x;
    dx.push(d);
    slope.push(d !== 0 ? (pts[i + 1].y - pts[i].y) / d : 0);
  }

  const tangents = new Array<number>(n).fill(0);
  tangents[0] = slope[0];
  tangents[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (slope[i - 1] * slope[i] <= 0) {
      tangents[i] = 0;
    } else {
      tangents[i] = (slope[i - 1] + slope[i]) / 2;
    }
  }
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i] / slope[i];
      const b = tangents[i + 1] / slope[i];
      const h = Math.hypot(a, b);
      if (h > 3) {
        const t = 3 / h;
        tangents[i] = t * a * slope[i];
        tangents[i + 1] = t * b * slope[i];
      }
    }
  }

  for (let i = 0; i < n - 1; i++) {
    const seg = dx[i] / 3;
    const c1x = pts[i].x + seg;
    const c1y = pts[i].y + tangents[i] * seg;
    const c2x = pts[i + 1].x - seg;
    const c2y = pts[i + 1].y - tangents[i + 1] * seg;
    line.cubicTo(c1x, c1y, c2x, c2y, pts[i + 1].x, pts[i + 1].y);
    area.cubicTo(c1x, c1y, c2x, c2y, pts[i + 1].x, pts[i + 1].y);
  }

  area.lineTo(pts[n - 1].x, baselineY);
  area.close();
  return { line, area };
};

export function TrendChart({
  points,
  unit,
  title,
  formatValue,
  compact,
  height,
}: {
  points: ChartPoint[];
  unit?: string;
  title: string;
  formatValue?: (v: number) => string;
  compact?: boolean;
  height?: number;
}) {
  const c = useColors();
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const [scrubIndex, setScrubIndex] = useState<number | null>(null);

  const chartHeight = height ?? (compact ? 40 : 120);
  const padX = compact ? 5 : 10;
  const padTop = compact ? 5 : 12;
  const padBottom = compact ? 5 : 10;
  const last = points.length - 1;

  const { plotPoints, line, area, min, max, seriesKey } = useMemo(() => {
    const empty = {
      plotPoints: [] as { x: number; y: number }[],
      line: Skia.Path.Make(),
      area: Skia.Path.Make(),
      min: 0,
      max: 0,
      seriesKey: '',
    };
    if (!points.length || width <= 0) return empty;

    const values = points.map((p) => (Number.isFinite(p.value) ? p.value : 0));
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const innerW = Math.max(1, width - padX * 2);
    const innerH = Math.max(1, chartHeight - padTop - padBottom);
    const baseline = chartHeight - padBottom;

    const mapped = values.map((v, i) => {
      const nx = points.length === 1 ? 0.5 : i / (points.length - 1);
      const ny = hi > lo ? (hi - v) / (hi - lo) : 0.5;
      return {
        x: padX + nx * innerW,
        y: padTop + ny * innerH,
      };
    });

    const paths = buildSmoothPaths(mapped, baseline);
    return {
      plotPoints: mapped,
      line: paths.line,
      area: paths.area,
      min: lo,
      max: hi,
      seriesKey: points.map((p) => `${p.date}:${p.value}`).join('|'),
    };
  }, [points, width, padX, padTop, padBottom, chartHeight]);

  const drawn = useSharedValue(1);
  const activeIdx = useSharedValue(-1);
  const hapticArmed = useSharedValue(false);
  const coords = useSharedValue<{ xs: number[]; ys: number[] }>({ xs: [], ys: [] });

  useEffect(() => {
    coords.set({ xs: plotPoints.map((p) => p.x), ys: plotPoints.map((p) => p.y) });
  }, [plotPoints, coords]);

  useEffect(() => {
    activeIdx.set(-1);
    hapticArmed.set(false);
    if (reduced || points.length < 2) {
      drawn.set(1);
      return;
    }
    drawn.set(0);
    drawn.set(withTiming(1, { duration: 360, easing: EASE_OUT, reduceMotion: ReduceMotion.System }));
  }, [seriesKey, reduced, points.length, drawn, activeIdx, hapticArmed]);

  const handleScrubIndex = useCallback((idx: number, withHaptic: boolean) => {
    setScrubIndex(idx < 0 ? null : idx);
    if (idx >= 0 && withHaptic && alerts().haptics) void Haptics.selectionAsync();
  }, []);

  useAnimatedReaction(
    () => activeIdx.get(),
    (idx, prev) => {
      if (idx !== prev) scheduleOnRN(handleScrubIndex, idx, hapticArmed.get());
    },
  );

  const fallbackX = plotPoints[plotPoints.length - 1]?.x ?? 0;
  const fallbackY = plotPoints[plotPoints.length - 1]?.y ?? 0;

  const activeX = useDerivedValue(() => {
    const idx = activeIdx.get();
    if (idx < 0) return fallbackX;
    const { xs } = coords.get();
    if (!xs.length) return fallbackX;
    return xs[Math.min(xs.length - 1, Math.max(0, idx))];
  }, [fallbackX]);

  const activeY = useDerivedValue(() => {
    const idx = activeIdx.get();
    if (idx < 0) return fallbackY;
    const { ys } = coords.get();
    if (!ys.length) return fallbackY;
    return ys[Math.min(ys.length - 1, Math.max(0, idx))];
  }, [fallbackY]);

  const scrubOpacity = useDerivedValue(() => (activeIdx.get() >= 0 ? 1 : 0));
  const guideP1 = useDerivedValue(() => vec(activeX.get(), padTop));
  const guideP2 = useDerivedValue(() => vec(activeX.get(), chartHeight - padBottom));

  const scrub = useMemo(() => {
    const pick = (touchX: number) => {
      'worklet';
      const { xs } = coords.get();
      if (xs.length < 2) return -1;
      let best = 0;
      let bestDist = Math.abs(touchX - xs[0]);
      for (let i = 1; i < xs.length; i++) {
        const d = Math.abs(touchX - xs[i]);
        if (d < bestDist) {
          bestDist = d;
          best = i;
        }
      }
      return best;
    };

    return Gesture.Pan()
      .enabled(!compact && points.length >= 2)
      .activeOffsetX([-8, 8])
      .failOffsetY([-10, 10])
      .onBegin((g) => {
        hapticArmed.set(false);
        activeIdx.set(pick(g.x));
      })
      .onStart((g) => {
        hapticArmed.set(true);
        activeIdx.set(pick(g.x));
      })
      .onUpdate((g) => {
        hapticArmed.set(true);
        activeIdx.set(pick(g.x));
      })
      .onFinalize(() => {
        hapticArmed.set(false);
        activeIdx.set(-1);
      });
  }, [compact, points.length, coords, activeIdx, hapticArmed]);

  if (!points.length) return null;

  const shownIdx = scrubIndex !== null && scrubIndex <= last ? scrubIndex : last;
  const shown = points[shownIdx];
  const formatVal = (v: number) => (formatValue ? formatValue(v) : formatDefaultValue(v, unit));
  const shownValueText = formatVal(shown.value);
  const shownDateText = shown.label ?? formatDateShort(shown.date);
  const trendDir =
    points.length < 2
      ? ''
      : points[last].value > points[0].value
        ? ', trending up'
        : points[last].value < points[0].value
          ? ', trending down'
          : ', level';

  const startLabel = points[0].label ?? formatDateShort(points[0].date);
  const endLabel = points[last].label ?? formatDateShort(points[last].date);
  const showAllDots = !compact && plotPoints.length <= 24;

  const canvasNode = (
    <View
      style={styles.canvasWrap}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {width > 0 ? (
        <Canvas style={{ width, height: chartHeight }}>
          {!compact && plotPoints.length >= 2 && (
            <Path path={area}>
              <LinearGradient
                start={vec(0, padTop)}
                end={vec(0, chartHeight - padBottom)}
                colors={[hexAlpha(c.text, 0.1), hexAlpha(c.text, 0)]}
              />
            </Path>
          )}
          {plotPoints.length === 1 && !compact && (
            <Line
              p1={vec(padX, chartHeight / 2)}
              p2={vec(width - padX, chartHeight / 2)}
              color={c.line}
              strokeWidth={1}
            />
          )}
          {plotPoints.length >= 2 && (
            <Path
              path={line}
              style="stroke"
              strokeWidth={3.5}
              strokeJoin="round"
              strokeCap="round"
              color={compact ? c.heat[2] : c.text}
              end={drawn}
            />
          )}
          {showAllDots &&
            plotPoints.slice(0, -1).map((p, i) => (
              <Circle key={i} cx={p.x} cy={p.y} r={3} color={c.heat[3]} />
            ))}
          {!compact && plotPoints.length > 24 && (
            <Circle cx={plotPoints[0].x} cy={plotPoints[0].y} r={3} color={c.heat[3]} />
          )}
          {!compact && plotPoints.length >= 2 && (
            <Line p1={guideP1} p2={guideP2} color={hexAlpha(c.muted, 0.5)} strokeWidth={1} opacity={scrubOpacity} />
          )}
          {!compact && plotPoints.length >= 2 && (
            <Circle cx={activeX} cy={activeY} r={10} color={hexAlpha(c.text, 0.16)} opacity={scrubOpacity} />
          )}
          {plotPoints.length > 0 && (
            <Circle cx={activeX} cy={activeY} r={compact ? 3.5 : 4.5} color={c.text} />
          )}
        </Canvas>
      ) : (
        <View style={{ height: chartHeight }} />
      )}
    </View>
  );

  if (compact) {
    return (
      <View
        accessible
        accessibilityLabel={`${title}, ${shownValueText}${trendDir}`}
        style={styles.compactContainer}
      >
        {canvasNode}
      </View>
    );
  }

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={`${title}, ${points.length} ${points.length === 1 ? 'point' : 'points'}${trendDir}`}
      accessibilityValue={{ text: `${shownValueText}, ${shownDateText}` }}
      accessibilityActions={points.length >= 2 ? [{ name: 'increment' }, { name: 'decrement' }] : undefined}
      onAccessibilityAction={(e) => {
        if (points.length < 2) return;
        const step = e.nativeEvent.actionName === 'increment' ? 1 : -1;
        const next = Math.min(last, Math.max(0, shownIdx + step));
        hapticArmed.set(true);
        activeIdx.set(next);
      }}
      style={styles.trendContainer}
    >
      <View style={styles.trendHeader} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <View style={styles.trendTitleCol}>
          <Txt variant="caps" tone="muted" numberOfLines={1}>{title}</Txt>
          <Txt variant="value" style={styles.trendValue}>{shownValueText}</Txt>
        </View>
        <Txt variant="meta" tone={scrubIndex !== null ? 'text' : 'muted'}>{shownDateText}</Txt>
      </View>

      <GestureDetector gesture={scrub}>
        <View onStartShouldSetResponder={() => points.length >= 2}>{canvasNode}</View>
      </GestureDetector>

      {points.length >= 2 && (
        <View style={styles.trendAxis} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <Txt variant="small" tone="muted">{startLabel}</Txt>
          <Txt variant="small" tone="faint">
            {min === max ? formatVal(min) : `${formatCompactNumber(min)} – ${formatVal(max)}`}
          </Txt>
          <Txt variant="small" tone="muted">{endLabel}</Txt>
        </View>
      )}
    </View>
  );
}

export function BalanceBar({
  label,
  leftLabel,
  rightLabel,
  leftValue,
  rightValue,
}: {
  label: string;
  leftLabel: string;
  rightLabel: string;
  leftValue: number;
  rightValue: number;
}) {
  const c = useColors();
  const left = Math.max(0, Number.isFinite(leftValue) ? leftValue : 0);
  const right = Math.max(0, Number.isFinite(rightValue) ? rightValue : 0);
  const total = left + right;

  const ratio =
    total === 0
      ? '–'
      : right === 0
        ? `${formatCompactNumber(left)} : 0`
        : left === 0
          ? `0 : ${formatCompactNumber(right)}`
          : Math.abs(left - right) < 0.05
            ? '1 : 1'
            : left > right
              ? `${(left / right).toFixed(1)} : 1`
              : `1 : ${(right / left).toFixed(1)}`;

  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${leftLabel} ${formatCompactNumber(left)}, ${rightLabel} ${formatCompactNumber(right)}, ratio ${ratio}`}
      style={styles.balanceContainer}
    >
      <View style={styles.balanceHeader} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Txt variant="caps" tone="muted">{label}</Txt>
        <View style={[styles.ratioBadge, { backgroundColor: c.raised }]}>
          <Txt variant="small" tone="text" style={styles.ratioText}>{ratio}</Txt>
        </View>
      </View>

      <View
        style={[styles.balanceTrack, { backgroundColor: c.heat[0] }]}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        {total > 0 && (
          <>
            {left > 0 && <View style={{ flex: left, backgroundColor: c.text }} />}
            {left > 0 && right > 0 && <View style={{ width: 2, backgroundColor: c.surface }} />}
            {right > 0 && <View style={{ flex: right, backgroundColor: c.heat[2] }} />}
          </>
        )}
      </View>

      <View style={styles.balanceFooter} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <View style={styles.balanceSide}>
          <View style={[styles.balanceDot, { backgroundColor: c.text }]} />
          <Txt variant="meta" tone="muted">{leftLabel}</Txt>
          <Txt variant="label">{formatCompactNumber(left)}</Txt>
        </View>
        <View style={styles.balanceSide}>
          <Txt variant="label">{formatCompactNumber(right)}</Txt>
          <Txt variant="meta" tone="muted">{rightLabel}</Txt>
          <View style={[styles.balanceDot, { backgroundColor: c.heat[2] }]} />
        </View>
      </View>
    </View>
  );
}

const BAR_MAX_H = 72;

function MiniBar({
  value,
  max,
  label,
  index,
  isLatest,
  reduced,
}: {
  value: number;
  max: number;
  label: string;
  index: number;
  isLatest: boolean;
  reduced: boolean;
}) {
  const c = useColors();
  const safeVal = Math.max(0, Number.isFinite(value) ? value : 0);
  const barHeight = safeVal <= 0 ? 3 : Math.max(6, Math.round((safeVal / Math.max(max, 1)) * BAR_MAX_H));
  const tone =
    safeVal <= 0
      ? c.heat[0]
      : isLatest
        ? c.text
        : safeVal / Math.max(max, 1) >= 0.7
          ? c.heat[3]
          : c.heat[2];

  const progress = useSharedValue(reduced ? 1 : 0);

  useEffect(() => {
    if (reduced) {
      progress.set(1);
      return;
    }
    progress.set(0);
    progress.set(
      withDelay(
        Math.min(index, 8) * 24,
        withTiming(1, { duration: 260, easing: EASE_OUT, reduceMotion: ReduceMotion.System }),
      ),
    );
  }, [safeVal, max, index, reduced, progress]);

  const animatedBarStyle = useAnimatedStyle(() => {
    const p = progress.get();
    return {
      opacity: 0.25 + 0.75 * p,
      transform: [{ translateY: (1 - p) * barHeight }],
    };
  });

  return (
    <View style={styles.barCol}>
      <Txt variant="small" tone={safeVal > 0 && isLatest ? 'text' : 'muted'} numberOfLines={1}>
        {safeVal > 0 ? formatCompactNumber(safeVal) : '·'}
      </Txt>
      <View style={styles.barSlot}>
        <View style={[styles.barMask, { height: barHeight }]}>
          <Animated.View style={[styles.barFill, { height: barHeight, backgroundColor: tone }, animatedBarStyle]} />
        </View>
      </View>
      <Txt variant="small" tone={isLatest ? 'text' : 'muted'} numberOfLines={1}>
        {label}
      </Txt>
    </View>
  );
}

export function WeeklyBars({
  values,
  labels,
  unit,
}: {
  values: number[];
  labels: string[];
  unit?: string;
}) {
  const reduced = useReducedMotion();
  if (!values.length) return null;

  const max = Math.max(0, ...values.map((v) => (Number.isFinite(v) ? v : 0)));
  const summary = values
    .map((v, i) => `${labels[i] ?? `Bar ${i + 1}`}: ${formatCompactNumber(v)}${unit ? ` ${unit}` : ''}`)
    .join(', ');

  return (
    <View accessible accessibilityRole="image" accessibilityLabel={summary} style={styles.barsRow}>
      {values.map((v, i) => (
        <MiniBar
          key={`${labels[i] ?? i}-${i}`}
          value={v}
          max={max}
          label={labels[i] ?? ''}
          index={i}
          isLatest={i === values.length - 1}
          reduced={reduced}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  compactContainer: { width: '100%' },
  trendContainer: { width: '100%' },
  trendHeader: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: space.m,
    marginBottom: space.xs,
  },
  trendTitleCol: { flex: 1, minWidth: 0 },
  trendValue: { marginTop: 2 },
  canvasWrap: { width: '100%' },
  trendAxis: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: space.xs,
    gap: space.s,
  },
  balanceContainer: { width: '100%' },
  balanceHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.s,
  },
  ratioBadge: {
    borderRadius: radius.pill,
    paddingHorizontal: space.s,
    paddingVertical: 2,
  },
  ratioText: { fontWeight: '700' },
  balanceTrack: {
    flexDirection: 'row',
    height: 10,
    borderRadius: radius.pill,
    overflow: 'hidden',
    marginTop: space.s,
  },
  balanceFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: space.s,
    gap: space.s,
  },
  balanceSide: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  balanceDot: { width: 8, height: 8, borderRadius: 4 },
  barsRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: space.s,
    paddingTop: space.xs,
  },
  barCol: {
    flex: 1,
    alignItems: 'center',
    gap: space.xs,
  },
  barSlot: {
    height: BAR_MAX_H,
    width: '100%',
    justifyContent: 'flex-end',
  },
  barMask: {
    width: '100%',
    overflow: 'hidden',
    borderRadius: radius.s / 2,
  },
  barFill: {
    width: '100%',
    borderRadius: radius.s / 2,
  },
});
