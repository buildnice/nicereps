import { Canvas, Rect, RoundedRect } from '@shopify/react-native-skia';
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { WeightUnit } from '@/data/queries';

import { radius, space, Txt, useColors } from './theme';

const CANVAS_H = 72;
const CENTER_Y = CANVAS_H / 2;
const MAX_PLATE_H = 60;
const SHAFT_W = 20;
const COLLAR_W = 8;
const COLLAR_H = 22;
const SHAFT_H = 8;
const SLEEVE_H = 12;
const CAP_W = 5;
const PLATE_GAP = 1.5;

const plateDimensions = (weight: number, unit: WeightUnit): { heightRatio: number; width: number } => {
  if (unit === 'lb') {
    if (weight >= 45) return { heightRatio: 1, width: 14 };
    if (weight >= 35) return { heightRatio: 0.92, width: 13 };
    if (weight >= 25) return { heightRatio: 0.82, width: 11.5 };
    if (weight >= 15) return { heightRatio: 0.72, width: 10 };
    if (weight >= 10) return { heightRatio: 0.58, width: 8.5 };
    if (weight >= 5) return { heightRatio: 0.46, width: 7 };
    return { heightRatio: 0.38, width: 6 };
  }
  if (weight >= 25) return { heightRatio: 1, width: 14 };
  if (weight >= 20) return { heightRatio: 0.92, width: 13 };
  if (weight >= 15) return { heightRatio: 0.82, width: 11.5 };
  if (weight >= 10) return { heightRatio: 0.72, width: 10 };
  if (weight >= 5) return { heightRatio: 0.58, width: 8.5 };
  if (weight >= 2.5) return { heightRatio: 0.46, width: 7 };
  return { heightRatio: 0.38, width: 6 };
};

export function PlateVisual({
  bar,
  plates,
  unit,
  loadedWeight,
  targetWeight,
}: {
  bar: number;
  plates: number[];
  unit: WeightUnit;
  loadedWeight?: number;
  targetWeight?: number;
}) {
  const c = useColors();
  const [width, setWidth] = useState(0);

  const sortedPlates = useMemo(() => [...plates].filter((p) => p > 0).sort((a, b) => b - a), [plates]);

  const layout = useMemo(() => {
    if (width <= 0) return null;
    const tones = [c.text, c.heat[3], c.heat[2]];
    const sleeveStart = SHAFT_W + COLLAR_W;
    const sleeveEnd = Math.max(sleeveStart + 24, width - CAP_W - 2);
    const available = Math.max(24, sleeveEnd - sleeveStart - 16);

    const raw = sortedPlates.map((w) => plateDimensions(w, unit));
    const rawTotal = raw.reduce((sum, p) => sum + p.width, 0) + Math.max(0, raw.length) * PLATE_GAP;
    const fit = rawTotal > available ? available / rawTotal : 1;
    const gap = Math.max(1, PLATE_GAP * fit);

    let x = sleeveStart + gap;
    let prevH = COLLAR_H;
    const rects: {
      x: number;
      y: number;
      w: number;
      h: number;
      gapX: number;
      gapY: number;
      gapW: number;
      gapH: number;
      color: string;
      weight: number;
    }[] = [];

    for (let i = 0; i < raw.length; i++) {
      const dim = raw[i];
      const plateW = Math.max(3.5, dim.width * fit);
      const plateH = Math.round(MAX_PLATE_H * dim.heightRatio);
      const gapH = Math.max(SLEEVE_H, Math.min(prevH, plateH));
      rects.push({
        x,
        y: CENTER_Y - plateH / 2,
        w: plateW,
        h: plateH,
        gapX: x - gap,
        gapY: CENTER_Y - gapH / 2,
        gapW: gap,
        gapH,
        color: tones[i % tones.length],
        weight: sortedPlates[i],
      });
      x += plateW + gap;
      prevH = plateH;
    }

    const clipX = rects.length > 0 && x + 6 < sleeveEnd ? x + 1 : null;
    return { sleeveStart, sleeveEnd, rects, clipX };
  }, [width, sortedPlates, unit, c.text, c.heat]);

  const mismatch = loadedWeight != null && targetWeight != null && Math.abs(loadedWeight - targetWeight) > 0.001;
  const summary = sortedPlates.length
    ? `Per side: ${sortedPlates.join(' · ')}${mismatch ? ` (loads ${loadedWeight} ${unit})` : ''}`
    : `Bar only (${bar} ${unit})${mismatch ? ` (loads ${loadedWeight} ${unit})` : ''}`;

  const a11yLabel = sortedPlates.length
    ? `Barbell loading: ${bar} ${unit} bar, per side ${sortedPlates.join(', ')} ${unit}${mismatch ? `, loads ${loadedWeight} ${unit}` : ''}`
    : `Barbell loading: bar only, ${bar} ${unit}${mismatch ? `, loads ${loadedWeight} ${unit}` : ''}`;

  return (
    <View accessible accessibilityRole="image" accessibilityLabel={a11yLabel} style={styles.container}>
      {/* Measure wrapper via onLayout; Canvas onLayout is unreliable on Fabric. */}
      <View
        style={styles.canvasWrap}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {layout ? (
          <Canvas style={{ width, height: CANVAS_H }}>
            <RoundedRect x={0} y={CENTER_Y - SHAFT_H / 2} width={SHAFT_W + 4} height={SHAFT_H} r={3} color={c.heat[1]} />
            <RoundedRect
              x={layout.sleeveStart - 2}
              y={CENTER_Y - SLEEVE_H / 2}
              width={layout.sleeveEnd - layout.sleeveStart + 4}
              height={SLEEVE_H}
              r={3}
              color={c.heat[1]}
            />
            <RoundedRect x={SHAFT_W} y={CENTER_Y - COLLAR_H / 2} width={COLLAR_W} height={COLLAR_H} r={2.5} color={c.heat[2]} />
            {layout.rects.map((p, i) => (
              <Rect key={`gap-${i}`} x={p.gapX} y={p.gapY} width={p.gapW} height={p.gapH} color={c.bg} />
            ))}
            {layout.rects.map((p, i) => (
              <RoundedRect key={`plate-${i}`} x={p.x} y={p.y} width={p.w} height={p.h} r={2.5} color={p.color} />
            ))}
            {layout.clipX !== null && (
              <RoundedRect x={layout.clipX} y={CENTER_Y - 9} width={4.5} height={18} r={2} color={c.heat[2]} />
            )}
            <RoundedRect x={layout.sleeveEnd} y={CENTER_Y - SLEEVE_H / 2 - 1} width={CAP_W} height={SLEEVE_H + 2} r={2.5} color={c.heat[2]} />
          </Canvas>
        ) : (
          <View style={{ height: CANVAS_H }} />
        )}
      </View>

      <View style={styles.footer} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Txt variant="small" tone="muted">{summary}</Txt>
        {sortedPlates.length > 0 && (
          <View style={styles.pills}>
            {sortedPlates.map((p, i) => (
              <View key={`${p}-${i}`} style={[styles.pill, { backgroundColor: c.raised, borderColor: c.line }]}>
                <Txt variant="small" tone="text" style={styles.pillText}>{p}</Txt>
              </View>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { width: '100%' },
  canvasWrap: { width: '100%' },
  footer: { marginTop: space.xs, gap: space.xs },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs },
  pill: {
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.s,
    paddingVertical: 2,
  },
  pillText: { fontWeight: '700' },
});
