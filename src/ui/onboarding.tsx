import { Canvas, Circle, DashPathEffect } from '@shopify/react-native-skia';
import { CheckIcon } from 'phosphor-react-native/src/icons/Check';
import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  interpolateColor,
  Keyframe,
  ReduceMotion,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { EASE_OUT, ENTER_DOCK, EXIT_DOCK, hapticLight, hapticSelection, hapticSuccess } from './motion';
import { Choice, Icon, radius, space, Tap, touch, Txt, type, useColors, usePrototype } from './theme';

const SLIDES = 4;

type OnboardingProps = {
  onComplete: (openImport?: boolean) => void;
};

export function Onboarding({ onComplete }: OnboardingProps) {
  const c = useColors();
  const reduced = useReducedMotion();
  const { width } = useWindowDimensions();
  const pager = useRef<Animated.ScrollView>(null);
  const scrollX = useSharedValue(0);
  const [page, setPage] = useState(0);

  const onScroll = useAnimatedScrollHandler((event) => {
    scrollX.set(event.contentOffset.x);
  });

  useAnimatedReaction(
    () => (width > 0 ? Math.round(scrollX.get() / width) : 0),
    (next, prev) => {
      if (prev !== null && next !== prev) {
        scheduleOnRN(setPage, next);
        scheduleOnRN(hapticSelection);
      }
    },
  );

  const finish = (openImport = false) => {
    hapticSuccess();
    onComplete(openImport);
  };

  const advance = () => {
    if (page < SLIDES - 1) {
      hapticLight();
      pager.current?.scrollTo({ x: (page + 1) * width, animated: !reduced });
      if (reduced) setPage(page + 1);
      return;
    }
    finish(false);
  };

  const isLast = page === SLIDES - 1;

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: c.bg }]} edges={['top', 'bottom']}>
      <View style={styles.topBar}>
        <Txt variant="brand">
          nice<Txt variant="brand" tone="muted">reps</Txt>
        </Txt>
        <Tap
          accessibilityLabel="Skip onboarding"
          onPress={() => {
            hapticSelection();
            onComplete(false);
          }}
          style={styles.skip}
        >
          <Txt variant="label" tone="muted">Skip</Txt>
        </Tap>
      </View>

      <Animated.ScrollView
        ref={pager}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={onScroll}
        decelerationRate="fast"
        style={{ flex: 1 }}
      >
        <Slide width={width} index={0} scrollX={scrollX}>
          <HeatmapWave />
          <SlideCopy
            eyebrow="Offline workout tracker"
            title={'Built for the\ngym floor.'}
            body="Fast at arm's length, dark by default, and quiet enough to stay out of your way between sets."
          />
        </Slide>

        <Slide width={width} index={1} scrollX={scrollX}>
          <InteractiveSetDemo />
          <SlideCopy
            eyebrow="One tap · Zero friction"
            title={'Tap to log.\nRest starts itself.'}
            body="Complete a set to sweep it done, catch a personal record, and launch your rest timer automatically."
          />
        </Slide>

        <Slide width={width} index={2} scrollX={scrollX}>
          <SetupCard />
          <SlideCopy
            eyebrow="Your gym · Your units"
            title={'Make it\nfeel yours.'}
            body="Pick your theme and units once. Everything converts cleanly and can be changed anytime in Settings."
          />
        </Slide>

        <Slide width={width} index={3} scrollX={scrollX}>
          <OfflineVault />
          <SlideCopy
            eyebrow="Zero accounts · Zero network"
            title={'Your lifts stay\non your phone.'}
            body="No sign-in, no tracking, no subscriptions. Export a full ZIP anytime, or import from Strong, Hevy, FitNotes or StrengthLog."
          />
        </Slide>
      </Animated.ScrollView>

      <View style={styles.footer}>
        <View style={styles.dots} accessibilityRole="progressbar" accessibilityLabel={`Step ${page + 1} of ${SLIDES}`} accessibilityValue={{ min: 1, max: SLIDES, now: page + 1 }}>
          {Array.from({ length: SLIDES }, (_, i) => (
            <PageDot key={i} index={i} width={width} scrollX={scrollX} />
          ))}
        </View>

        <Tap
          accessibilityLabel={isLast ? 'Get started' : 'Next'}
          onPress={advance}
          style={[styles.primary, { backgroundColor: c.accent }]}
        >
          <Txt variant="heading" tone="onAccent">{isLast ? 'Get started' : 'Next'}</Txt>
        </Tap>

        <View style={styles.secondarySlot}>
          {isLast && (
            <Tap
              accessibilityLabel="Import existing data"
              onPress={() => finish(true)}
              style={styles.secondary}
            >
              <Txt variant="label" tone="muted">Import existing data</Txt>
            </Tap>
          )}
        </View>
      </View>
    </SafeAreaView>
  );
}

function Slide({ width, index, scrollX, children }: { width: number; index: number; scrollX: SharedValue<number>; children: [React.ReactNode, React.ReactNode] }) {
  const reduced = useReducedMotion();
  const [hero, copy] = children;

  const heroStyle = useAnimatedStyle(() => {
    if (reduced || width <= 0) return { opacity: 1, transform: [{ translateX: 0 }, { scale: 1 }] };
    const input = [(index - 1) * width, index * width, (index + 1) * width];
    return {
      opacity: interpolate(scrollX.get(), input, [0.2, 1, 0.2], Extrapolation.CLAMP),
      transform: [
        { translateX: interpolate(scrollX.get(), input, [44, 0, -44], Extrapolation.CLAMP) },
        { scale: interpolate(scrollX.get(), input, [0.92, 1, 0.92], Extrapolation.CLAMP) },
      ],
    };
  });

  const copyStyle = useAnimatedStyle(() => {
    if (reduced || width <= 0) return { opacity: 1, transform: [{ translateX: 0 }] };
    const input = [(index - 1) * width, index * width, (index + 1) * width];
    return {
      opacity: interpolate(scrollX.get(), input, [0.25, 1, 0.25], Extrapolation.CLAMP),
      transform: [{ translateX: interpolate(scrollX.get(), input, [22, 0, -22], Extrapolation.CLAMP) }],
    };
  });

  return (
    <ScrollView
      style={{ width }}
      contentContainerStyle={styles.slide}
      showsVerticalScrollIndicator={false}
      bounces={false}
    >
      <Animated.View style={[styles.heroBox, heroStyle]}>{hero}</Animated.View>
      <Animated.View style={[styles.copyBox, copyStyle]}>{copy}</Animated.View>
    </ScrollView>
  );
}

function SlideCopy({ eyebrow, title, body }: { eyebrow: string; title: string; body: string }) {
  return (
    <View style={{ marginTop: space.xl }}>
      <Txt variant="caps" tone="muted">{eyebrow}</Txt>
      <Txt variant="title" accessibilityRole="header" style={{ marginTop: space.s }}>{title}</Txt>
      <Txt variant="body" tone="muted" style={{ marginTop: space.m, fontWeight: '400', lineHeight: 23 }}>{body}</Txt>
    </View>
  );
}

function PageDot({ index, width, scrollX }: { index: number; width: number; scrollX: SharedValue<number> }) {
  const c = useColors();
  const dotStyle = useAnimatedStyle(() => {
    const progress = width > 0 ? scrollX.get() / width : 0;
    const distance = Math.abs(progress - index);
    return {
      width: interpolate(distance, [0, 1], [26, 8], Extrapolation.CLAMP),
      opacity: interpolate(distance, [0, 1], [1, 0.28], Extrapolation.CLAMP),
    };
  });
  return <Animated.View style={[styles.dot, { backgroundColor: c.text }, dotStyle]} />;
}

// Slide 1: GPU-rendered 12-week monochrome heatmap wave (zero JS frame updates).
const HEAT_COLS = 14;
const HEAT_ROWS = 6;
const HEAT_CELLS = Array.from({ length: HEAT_ROWS * HEAT_COLS }, (_, idx) => ({
  idx,
  row: Math.floor(idx / HEAT_COLS),
  col: idx % HEAT_COLS,
}));
const HEAT_PLANNED = new Set([78, 80, 82]);
const HEAT_TODAY = 76;

function WaveDot({
  cx,
  cy,
  r,
  row,
  col,
  idx,
  phase,
  heat,
  muted,
  faint,
  text,
  surface,
}: {
  cx: number;
  cy: number;
  r: number;
  row: number;
  col: number;
  idx: number;
  phase: SharedValue<number>;
  heat: string[];
  muted: string;
  faint: string;
  text: string;
  surface: string;
}) {
  const isFuture = idx > HEAT_TODAY;
  const isPlanned = HEAT_PLANNED.has(idx);
  const isToday = idx === HEAT_TODAY;

  const color = useDerivedValue(() => {
    const wave = Math.sin(phase.get() * Math.PI * 2 - (col * 0.42 + row * 0.65));
    const seed = ((col * 7 + row * 13) % 5) / 4;
    const level = Math.max(0, Math.min(1, 0.45 + 0.35 * wave + (seed - 0.5) * 0.35));
    return interpolateColor(level, [0, 0.25, 0.5, 0.78, 1], heat);
  });

  if (isPlanned) {
    return (
      <Circle cx={cx} cy={cy} r={r - 1} style="stroke" strokeWidth={1.5} color={muted}>
        <DashPathEffect intervals={[3, 2.5]} />
      </Circle>
    );
  }
  if (isFuture) {
    return <Circle cx={cx} cy={cy} r={r - 1} style="stroke" strokeWidth={1.5} color={faint} />;
  }
  return (
    <>
      <Circle cx={cx} cy={cy} r={r} color={color} />
      {isToday && (
        <>
          <Circle cx={cx} cy={cy} r={r * 0.62} color={surface} />
          <Circle cx={cx} cy={cy} r={r * 0.36} color={text} />
        </>
      )}
    </>
  );
}

function HeatmapWave() {
  const c = useColors();
  const reduced = useReducedMotion();
  const [boxWidth, setBoxWidth] = useState(280);
  const phase = useSharedValue(0);

  useEffect(() => {
    if (reduced) {
      phase.set(0.25);
      return;
    }
    phase.set(withRepeat(withTiming(1, { duration: 5200, easing: Easing.linear }), -1, false));
  }, [reduced, phase]);

  const gap = 5;
  const diameter = Math.max(10, (boxWidth - gap * (HEAT_COLS - 1)) / HEAT_COLS);
  const r = diameter / 2;
  const rowGap = 8;
  const canvasHeight = HEAT_ROWS * diameter + (HEAT_ROWS - 1) * rowGap;

  return (
    <View style={[styles.showcaseCard, { backgroundColor: c.surface }]}>
      <View style={styles.showcaseHead}>
        <Txt variant="label">12 weeks</Txt>
        <Txt variant="meta" tone="muted">312 working sets</Txt>
      </View>
      <View onLayout={(e) => setBoxWidth(e.nativeEvent.layout.width)}>
        <Canvas style={{ width: boxWidth, height: canvasHeight }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {HEAT_CELLS.map(({ idx, row, col }) => (
            <WaveDot
              key={idx}
              idx={idx}
              row={row}
              col={col}
              cx={r + col * (diameter + gap)}
              cy={r + row * (diameter + rowGap)}
              r={r}
              phase={phase}
              heat={c.heat}
              muted={c.muted}
              faint={c.faint}
              text={c.text}
              surface={c.surface}
            />
          ))}
        </Canvas>
      </View>
      <View style={styles.legend}>
        <Txt variant="small" tone="muted">Less</Txt>
        {c.heat.map((color) => (
          <View key={color} style={[styles.legendDot, { backgroundColor: color }]} />
        ))}
        <Txt variant="small" tone="muted">More ·</Txt>
        <View style={[styles.legendDot, { borderWidth: 1.5, borderStyle: 'dashed', borderColor: c.muted }]} />
        <Txt variant="small" tone="muted">Planned</Txt>
      </View>
    </View>
  );
}

// Slide 2: Live interactive set-sweep + PR pop + GPU rest-timer bar demo.
const demoPop = new Keyframe({
  0: { opacity: 0, transform: [{ scale: 0.8 }] },
  55: { opacity: 1, transform: [{ scale: 1.12 }], easing: Easing.bezier(0.23, 1, 0.32, 1) },
  100: { transform: [{ scale: 1 }], easing: Easing.bezier(0.77, 0, 0.175, 1) },
}).duration(320).delay(150).reduceMotion(ReduceMotion.System);

const demoBurst = new Keyframe({
  0: { opacity: 0.65, transform: [{ scale: 0.9 }] },
  100: { opacity: 0, transform: [{ scale: 1.55 }], easing: Easing.bezier(0.23, 1, 0.32, 1) },
}).duration(460).delay(170).reduceMotion(ReduceMotion.System);

function InteractiveSetDemo() {
  const c = useColors();
  const { units } = usePrototype();
  const reduced = useReducedMotion();
  const [done, setDone] = useState(false);
  const fill = useSharedValue(0);
  const checkScale = useSharedValue(1);
  const restBar = useSharedValue(1);

  const toggle = () => {
    const next = !done;
    setDone(next);
    if (next) hapticSuccess();
    else hapticSelection();
    fill.set(reduced ? +next : withTiming(+next, { duration: 240, easing: EASE_OUT }));
    if (next && !reduced) {
      checkScale.set(
        withSequence(
          withTiming(0.8, { duration: 55, easing: EASE_OUT }),
          withSpring(1, { duration: 320, dampingRatio: 0.62, reduceMotion: ReduceMotion.System }),
        ),
      );
      restBar.set(1);
      restBar.set(withTiming(0, { duration: 90_000, easing: Easing.linear }));
    } else if (!next) {
      restBar.set(1);
    }
  };

  const sweepStyle = useAnimatedStyle(() => ({ transform: [{ scaleX: fill.get() }] }));
  const checkStyle = useAnimatedStyle(() => ({ transform: [{ scale: checkScale.get() }] }));
  const restFillStyle = useAnimatedStyle(() => ({ transform: [{ scaleX: restBar.get() }] }));
  const labelColor = useAnimatedStyle(() => ({ color: interpolateColor(fill.get(), [0, 0.25], [c.muted, c.bg]) }));
  const valueColor = useAnimatedStyle(() => ({ color: interpolateColor(fill.get(), [0.2, 0.6], [c.text, c.bg]) }));
  const unitColor = useAnimatedStyle(() => ({ color: interpolateColor(fill.get(), [0.2, 0.6], [c.muted, `${c.bg}99`]) }));

  const sampleWeight = units.weight === 'lb' ? '225' : '100';

  return (
    <View style={{ gap: space.m }}>
      <View style={[styles.showcaseCard, { backgroundColor: c.surface }]}>
        <Txt variant="heading">Bench Press</Txt>
        <Txt variant="meta" tone="muted" style={{ marginTop: 2, marginBottom: space.m }}>Weight × reps · {done ? '1 / 1 ✓' : '0 / 1'}</Txt>
        <View style={styles.demoRowWrap}>
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.demoFill, { backgroundColor: c.text }, sweepStyle]} />
          <View style={styles.demoRow}>
            <Animated.Text style={[type.label, { width: 22 }, labelColor]}>1</Animated.Text>
            <View style={[styles.demoField, { backgroundColor: done ? 'transparent' : c.raised }]}>
              <Animated.Text style={[type.value, valueColor]}>{sampleWeight}</Animated.Text>
              <Animated.Text style={[type.small, { fontWeight: '600' }, unitColor]}> {units.weight}</Animated.Text>
            </View>
            <View style={[styles.demoField, { backgroundColor: done ? 'transparent' : c.raised }]}>
              <Animated.Text style={[type.value, valueColor]}>5</Animated.Text>
              <Animated.Text style={[type.small, { fontWeight: '600' }, unitColor]}> reps</Animated.Text>
            </View>
            {done && (
              <View style={{ justifyContent: 'center', alignItems: 'center' }}>
                {!reduced && <Animated.View pointerEvents="none" entering={demoBurst} style={[styles.demoHalo, { borderColor: c.bg }]} />}
                <Animated.View entering={demoPop} style={[styles.demoBadge, { backgroundColor: c.bg }]}>
                  <Txt variant="caps">◆ PR</Txt>
                </Animated.View>
              </View>
            )}
            <Animated.View style={checkStyle}>
              <Tap
                accessibilityRole="checkbox"
                accessibilityLabel="Try completing demo set"
                accessibilityState={{ checked: done }}
                onPress={toggle}
                hitSlop={12}
                style={[styles.demoCheck, done ? { backgroundColor: c.bg, borderColor: c.bg } : { borderColor: c.faint }]}
              >
                {done && <Icon of={CheckIcon} size="s" />}
              </Tap>
            </Animated.View>
          </View>
        </View>
        <Txt variant="small" tone="muted" style={{ marginTop: space.m, textAlign: 'center' }}>
          {done ? 'Personal record swept & rest running · tap to reset' : 'Tap the circle to feel a completed set'}
        </Txt>
      </View>

      <View style={styles.demoTimerSlot}>
        {done && (
          <Animated.View entering={ENTER_DOCK} exiting={EXIT_DOCK} style={[styles.demoRest, { backgroundColor: c.text }]}>
            <View>
              <Txt variant="caps" style={{ color: c.bg, opacity: 0.6 }}>Rest</Txt>
              <Txt variant="heading" style={{ color: c.bg }}>1:30</Txt>
            </View>
            <Txt variant="small" style={{ flex: 1, color: c.bg, opacity: 0.6 }}>of 1:30{'\n'}Bench Press</Txt>
            <View style={[styles.demoPill, { borderColor: c.bg }]}>
              <Txt variant="small" style={{ color: c.bg, fontWeight: '700' }}>+30s</Txt>
            </View>
            <View pointerEvents="none" style={[styles.demoTrack, { backgroundColor: `${c.bg}24` }]}>
              <Animated.View style={[styles.demoTrackFill, { backgroundColor: c.bg }, restFillStyle]} />
            </View>
          </Animated.View>
        )}
      </View>
    </View>
  );
}

// Slide 3: Real live-wired Theme & Units setup.
function SetupCard() {
  const c = useColors();
  const { scheme, setScheme, units, setUnit } = usePrototype();
  return (
    <View style={[styles.showcaseCard, { backgroundColor: c.surface, paddingTop: space.xs }]}>
      <Choice title="Theme" value={scheme} options={[['dark', 'Dark'], ['light', 'Light']]} onChange={setScheme} />
      <Choice title="Weight" value={units.weight} options={[['kg', 'kg'], ['lb', 'lb']]} onChange={(u) => setUnit('weight', u)} />
      <View style={styles.unitPair}>
        <View style={{ flex: 1 }}>
          <Choice title="Length" value={units.length} options={[['cm', 'cm'], ['in', 'in']]} onChange={(u) => setUnit('length', u)} />
        </View>
        <View style={{ flex: 1 }}>
          <Choice title="Distance" value={units.distance} options={[['km', 'km'], ['mi', 'mi']]} onChange={(u) => setUnit('distance', u)} />
        </View>
      </View>
    </View>
  );
}

// Slide 4: GPU-rendered concentric monochrome pulse representing local-first ownership.
function OfflineVault() {
  const c = useColors();
  const reduced = useReducedMotion();
  const pulse = useSharedValue(0);

  useEffect(() => {
    if (reduced) {
      pulse.set(0.35);
      return;
    }
    pulse.set(withRepeat(withTiming(1, { duration: 3200, easing: Easing.linear }), -1, false));
  }, [reduced, pulse]);

  const ring1R = useDerivedValue(() => 48 + ((pulse.get() + 0) % 1) * 56);
  const ring1O = useDerivedValue(() => interpolate((pulse.get() + 0) % 1, [0, 0.25, 1], [0, 0.36, 0], Extrapolation.CLAMP));
  const ring2R = useDerivedValue(() => 48 + ((pulse.get() + 0.33) % 1) * 56);
  const ring2O = useDerivedValue(() => interpolate((pulse.get() + 0.33) % 1, [0, 0.25, 1], [0, 0.36, 0], Extrapolation.CLAMP));
  const ring3R = useDerivedValue(() => 48 + ((pulse.get() + 0.66) % 1) * 56);
  const ring3O = useDerivedValue(() => interpolate((pulse.get() + 0.66) % 1, [0, 0.25, 1], [0, 0.36, 0], Extrapolation.CLAMP));

  return (
    <View style={[styles.showcaseCard, styles.vaultCard, { backgroundColor: c.surface }]}>
      <View style={styles.vaultCanvasWrap}>
        <Canvas style={{ width: 220, height: 220 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Circle cx={110} cy={110} r={ring1R} style="stroke" strokeWidth={1.5} color={c.text} opacity={ring1O} />
          <Circle cx={110} cy={110} r={ring2R} style="stroke" strokeWidth={1.5} color={c.text} opacity={ring2O} />
          <Circle cx={110} cy={110} r={ring3R} style="stroke" strokeWidth={1.5} color={c.text} opacity={ring3O} />
          <Circle cx={110} cy={110} r={46} color={c.raised} />
          <Circle cx={110} cy={110} r={46} style="stroke" strokeWidth={1.5} color={c.line} />
        </Canvas>
        <View pointerEvents="none" style={styles.vaultCore}>
          <Txt variant="display">0</Txt>
          <Txt variant="caps" tone="muted" style={{ marginTop: -2 }}>TRACKERS</Txt>
        </View>
      </View>
      <View style={styles.vaultBadges}>
        {['Local SQLite', 'ZIP Export', 'GPL-3.0'].map((tag) => (
          <View key={tag} style={[styles.vaultTag, { backgroundColor: c.raised }]}>
            <Txt variant="small" tone="muted" style={{ fontWeight: '700' }}>{tag}</Txt>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.xl,
    paddingTop: space.s,
  },
  skip: { paddingHorizontal: space.m, alignItems: 'flex-end' },
  slide: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: space.xl,
    paddingVertical: space.l,
  },
  heroBox: { width: '100%' },
  copyBox: { width: '100%' },
  showcaseCard: { borderRadius: radius.l, padding: 18 },
  showcaseHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: space.m },
  legend: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: space.m },
  legendDot: { width: 10, height: 10, borderRadius: 5 },
  demoRowWrap: { borderRadius: radius.s, overflow: 'hidden' },
  demoFill: { borderRadius: radius.s, transformOrigin: 'left' },
  demoRow: { flexDirection: 'row', alignItems: 'center', gap: space.s, minHeight: 62, paddingHorizontal: space.s },
  demoField: { flex: 1, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', borderRadius: radius.s, minHeight: 44, paddingTop: 10 },
  demoBadge: { borderRadius: radius.pill, paddingHorizontal: space.s, paddingVertical: 2 },
  demoHalo: { position: 'absolute', top: -2, left: -2, right: -2, bottom: -2, borderRadius: radius.pill, borderWidth: 1.5 },
  demoCheck: { width: 24, height: 24, minHeight: 24, borderRadius: radius.pill, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  demoTimerSlot: { minHeight: 68 },
  demoRest: { flexDirection: 'row', alignItems: 'center', gap: space.m, borderRadius: radius.l, paddingHorizontal: space.l, paddingVertical: space.m, overflow: 'hidden' },
  demoPill: { paddingHorizontal: space.m, paddingVertical: 6, borderRadius: radius.pill, borderWidth: 1.5 },
  demoTrack: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 3 },
  demoTrackFill: { height: '100%', width: '100%', opacity: 0.7, transformOrigin: 'left' },
  unitPair: { flexDirection: 'row', gap: space.m },
  vaultCard: { alignItems: 'center', paddingVertical: space.m },
  vaultCanvasWrap: { width: 220, height: 220, alignItems: 'center', justifyContent: 'center' },
  vaultCore: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  vaultBadges: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.s, marginTop: space.s },
  vaultTag: { borderRadius: radius.pill, paddingHorizontal: space.m, paddingVertical: 6 },
  footer: { paddingHorizontal: space.xl, paddingBottom: space.m, gap: space.m },
  dots: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6 },
  dot: { height: 8, borderRadius: radius.pill },
  primary: { minHeight: touch.primary, borderRadius: radius.m, alignItems: 'center', justifyContent: 'center' },
  secondarySlot: { minHeight: touch.min, alignItems: 'center', justifyContent: 'center' },
  secondary: { paddingHorizontal: space.l, alignItems: 'center' },
});
