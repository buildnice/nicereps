import { Canvas, Group, Oval, Path, Skia, type SkPath } from '@shopify/react-native-skia';
import * as Haptics from 'expo-haptics';
import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';

import { alerts } from '@/platform/notifications';

import { space, Txt, useColors } from './theme';

export type MuscleVolume = { muscle: string; sets: number };

type Point = readonly [number, number];
type Polygon = readonly Point[];

type RegionSpec = {
  id: string;
  muscle: string;
  view: 'front' | 'back';
  polygons: Polygon[];
};

const FIGURE_W = 116;
const FIGURE_CX = FIGURE_W / 2;
const FIGURE_GAP = 24;
const SCENE_W = FIGURE_W * 2 + FIGURE_GAP;
const SCENE_H = 232;
const BACK_OFFSET = FIGURE_W + FIGURE_GAP;
const HIT_PADDING = 10;

const mirror = (pts: Polygon): Polygon => pts.map(([x, y]) => [FIGURE_W - x, y]);
const pair = (pts: Polygon): Polygon[] => [pts, mirror(pts)];
const shift = (polys: Polygon[], dx: number): Polygon[] =>
  polys.map((poly) => poly.map(([x, y]) => [x + dx, y]));

const smoothPolygonPath = (pts: Polygon, corner = 3.5): SkPath => {
  const path = Skia.Path.Make();
  const n = pts.length;
  if (n < 3) return path;

  const corners = pts.map((curr, i) => {
    const prev = pts[(i - 1 + n) % n];
    const next = pts[(i + 1) % n];
    const d1x = prev[0] - curr[0];
    const d1y = prev[1] - curr[1];
    const d2x = next[0] - curr[0];
    const d2y = next[1] - curr[1];
    const len1 = Math.hypot(d1x, d1y);
    const len2 = Math.hypot(d2x, d2y);
    const r1 = len1 > 0 ? Math.min(corner, len1 * 0.42) / len1 : 0;
    const r2 = len2 > 0 ? Math.min(corner, len2 * 0.42) / len2 : 0;
    return {
      before: [curr[0] + d1x * r1, curr[1] + d1y * r1] as Point,
      ctrl: curr,
      after: [curr[0] + d2x * r2, curr[1] + d2y * r2] as Point,
    };
  });

  path.moveTo(corners[0].before[0], corners[0].before[1]);
  for (let i = 0; i < n; i++) {
    const c = corners[i];
    const next = corners[(i + 1) % n];
    path.quadTo(c.ctrl[0], c.ctrl[1], c.after[0], c.after[1]);
    path.lineTo(next.before[0], next.before[1]);
  }
  path.close();
  return path;
};

const combinePaths = (polys: Polygon[], corner = 3.2): SkPath => {
  const combined = Skia.Path.Make();
  for (const poly of polys) combined.addPath(smoothPolygonPath(poly, corner));
  return combined;
};

const HAND_LEFT: Polygon = [
  [16, 123],
  [22.5, 123.5],
  [21.5, 134.5],
  [17, 136],
  [13.5, 132],
];

const FOOT_LEFT: Polygon = [
  [43, 217.5],
  [50, 217.5],
  [51.5, 224.5],
  [40.5, 224.5],
];

const FRONT_REGIONS: RegionSpec[] = [
  {
    id: 'front-neck',
    muscle: 'neck',
    view: 'front',
    polygons: [
      [
        [52.5, 31],
        [63.5, 31],
        [65, 42.5],
        [58, 45.5],
        [51, 42.5],
      ],
    ],
  },
  {
    id: 'front-traps',
    muscle: 'traps',
    view: 'front',
    polygons: pair([
      [49.5, 36.5],
      [50.5, 44.5],
      [37.5, 45.5],
      [40.5, 40.5],
    ]),
  },
  {
    id: 'front-shoulders',
    muscle: 'shoulders',
    view: 'front',
    polygons: pair([
      [35.5, 46.5],
      [35, 59],
      [25.5, 64.5],
      [22.5, 56],
      [26, 48.5],
    ]),
  },
  {
    id: 'front-chest',
    muscle: 'chest',
    view: 'front',
    polygons: pair([
      [37.5, 47.5],
      [56.5, 47.5],
      [56.5, 66.5],
      [45.5, 68.5],
      [36.5, 62.5],
    ]),
  },
  {
    id: 'front-biceps',
    muscle: 'biceps',
    view: 'front',
    polygons: pair([
      [25, 66.5],
      [34, 62.5],
      [32, 87],
      [22.5, 89],
      [22, 77],
    ]),
  },
  {
    id: 'front-forearms',
    muscle: 'forearms',
    view: 'front',
    polygons: pair([
      [21.5, 91.5],
      [31, 90],
      [27.5, 105],
      [22.5, 121],
      [16.5, 120.5],
      [18.5, 103],
    ]),
  },
  {
    id: 'front-abdominals',
    muscle: 'abdominals',
    view: 'front',
    polygons: [
      [
        [46.5, 70.5],
        [69.5, 70.5],
        [67.5, 108],
        [58, 114.5],
        [48.5, 108],
      ],
      ...pair([
        [37.5, 68.5],
        [44.5, 70.5],
        [46, 106],
        [40, 109],
        [37.5, 93],
      ]),
    ],
  },
  {
    id: 'front-adductors',
    muscle: 'adductors',
    view: 'front',
    polygons: pair([
      [49.5, 120.5],
      [56, 122],
      [55, 155],
      [51, 163.5],
      [49.5, 145],
    ]),
  },
  {
    id: 'front-quadriceps',
    muscle: 'quadriceps',
    view: 'front',
    polygons: pair([
      [37.5, 114],
      [47.5, 118.5],
      [49, 152],
      [52.5, 173],
      [40.5, 173],
      [35.5, 143],
    ]),
  },
  {
    id: 'front-calves',
    muscle: 'calves',
    view: 'front',
    polygons: pair([
      [40.5, 177],
      [52.5, 177],
      [53.5, 193],
      [49.5, 215],
      [43.5, 215],
      [39.5, 193],
    ]),
  },
];

const BACK_REGIONS: RegionSpec[] = [
  {
    id: 'back-traps',
    muscle: 'traps',
    view: 'back',
    polygons: shift(
      [
        [
          [52, 32],
          [64, 32],
          [79.5, 45],
          [70, 52],
          [58, 68],
          [46, 52],
          [36.5, 45],
        ],
      ],
      BACK_OFFSET,
    ),
  },
  {
    id: 'back-shoulders',
    muscle: 'shoulders',
    view: 'back',
    polygons: shift(
      pair([
        [35, 46.5],
        [35.5, 59],
        [25.5, 64.5],
        [22.5, 56],
        [26, 48.5],
      ]),
      BACK_OFFSET,
    ),
  },
  {
    id: 'back-middle-back',
    muscle: 'middle back',
    view: 'back',
    polygons: shift(
      pair([
        [47.5, 56],
        [56.5, 69],
        [56.5, 80.5],
        [46.5, 79.5],
      ]),
      BACK_OFFSET,
    ),
  },
  {
    id: 'back-lats',
    muscle: 'lats',
    view: 'back',
    polygons: shift(
      pair([
        [36.5, 57],
        [45, 55],
        [44.5, 80.5],
        [43.5, 94.5],
        [39.5, 97],
        [36, 77],
      ]),
      BACK_OFFSET,
    ),
  },
  {
    id: 'back-triceps',
    muscle: 'triceps',
    view: 'back',
    polygons: shift(
      pair([
        [25, 66.5],
        [34, 62.5],
        [32, 87],
        [22.5, 89],
        [22, 77],
      ]),
      BACK_OFFSET,
    ),
  },
  {
    id: 'back-forearms',
    muscle: 'forearms',
    view: 'back',
    polygons: shift(
      pair([
        [21.5, 91.5],
        [31, 90],
        [27.5, 105],
        [22.5, 121],
        [16.5, 120.5],
        [18.5, 103],
      ]),
      BACK_OFFSET,
    ),
  },
  {
    id: 'back-lower-back',
    muscle: 'lower back',
    view: 'back',
    polygons: shift(
      pair([
        [46.5, 83],
        [56.5, 83],
        [56.5, 104],
        [44.5, 103.5],
        [46, 95],
      ]),
      BACK_OFFSET,
    ),
  },
  {
    id: 'back-glutes',
    muscle: 'glutes',
    view: 'back',
    polygons: shift(
      pair([
        [43, 106.5],
        [56.5, 106.5],
        [56.5, 132.5],
        [42.5, 134],
        [40.5, 121],
      ]),
      BACK_OFFSET,
    ),
  },
  {
    id: 'back-abductors',
    muscle: 'abductors',
    view: 'back',
    polygons: shift(
      pair([
        [39.5, 105],
        [41.5, 106.5],
        [39.5, 121],
        [40.5, 132.5],
        [36.5, 129],
        [35, 117],
        [37, 107.5],
      ]),
      BACK_OFFSET,
    ),
  },
  {
    id: 'back-hamstrings',
    muscle: 'hamstrings',
    view: 'back',
    polygons: shift(
      pair([
        [38.5, 136.5],
        [55.5, 135.5],
        [53.5, 173],
        [41, 173],
        [37.5, 154],
      ]),
      BACK_OFFSET,
    ),
  },
  {
    id: 'back-calves',
    muscle: 'calves',
    view: 'back',
    polygons: shift(
      pair([
        [41, 177],
        [53, 177],
        [54.5, 192],
        [50, 215],
        [44, 215],
        [39.5, 192],
      ]),
      BACK_OFFSET,
    ),
  },
];

type CompiledRegion = RegionSpec & {
  path: SkPath;
  boxes: { minX: number; minY: number; maxX: number; maxY: number }[];
};

let cachedRegions: CompiledRegion[] | null = null;
const getCompiledRegions = (): CompiledRegion[] => {
  if (!cachedRegions) {
    cachedRegions = [...FRONT_REGIONS, ...BACK_REGIONS].map((spec) => ({
      ...spec,
      path: combinePaths(spec.polygons),
      boxes: spec.polygons.map((poly) => {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const [x, y] of poly) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
        return { minX, minY, maxX, maxY };
      }),
    }));
  }
  return cachedRegions;
};

let cachedNeutralPath: SkPath | null = null;
const getNeutralPath = (): SkPath => {
  if (!cachedNeutralPath) {
    cachedNeutralPath = combinePaths(
      [...pair(HAND_LEFT), ...pair(FOOT_LEFT), ...shift(pair(HAND_LEFT), BACK_OFFSET), ...shift(pair(FOOT_LEFT), BACK_OFFSET)],
      2.8,
    );
  }
  return cachedNeutralPath;
};

const pointInPolygon = (x: number, y: number, poly: Polygon) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
};

const distanceToBox = (x: number, y: number, b: { minX: number; minY: number; maxX: number; maxY: number }) => {
  const dx = x < b.minX ? b.minX - x : x > b.maxX ? x - b.maxX : 0;
  const dy = y < b.minY ? b.minY - y : y > b.maxY ? y - b.maxY : 0;
  return Math.hypot(dx, dy);
};

const hitTestRegion = (sx: number, sy: number): CompiledRegion | null => {
  const regions = getCompiledRegions();
  for (const region of regions) {
    for (let i = 0; i < region.polygons.length; i++) {
      const box = region.boxes[i];
      if (sx >= box.minX && sx <= box.maxX && sy >= box.minY && sy <= box.maxY && pointInPolygon(sx, sy, region.polygons[i])) {
        return region;
      }
    }
  }
  let closest: CompiledRegion | null = null;
  let best = HIT_PADDING;
  for (const region of regions) {
    for (const box of region.boxes) {
      const d = distanceToBox(sx, sy, box);
      if (d < best) {
        best = d;
        closest = region;
      }
    }
  }
  return closest;
};

const canonicalTargets = (raw: string): string[] => {
  const key = raw.trim().toLowerCase();
  if (key === 'quads' || key === 'quadriceps') return ['quadriceps'];
  if (key === 'abs' || key === 'core' || key === 'abdominals') return ['abdominals'];
  if (key === 'back') return ['middle back', 'lats'];
  return [key];
};

const matchesSelected = (regionMuscle: string, selected?: string | null): boolean => {
  if (!selected) return false;
  const key = selected.trim().toLowerCase();
  if (key === regionMuscle) return true;
  if (key === 'quads' && regionMuscle === 'quadriceps') return true;
  if (key === 'quadriceps' && regionMuscle === 'quads') return true;
  if (key === 'back' && (regionMuscle === 'middle back' || regionMuscle === 'lats')) return true;
  if ((key === 'abs' || key === 'core') && regionMuscle === 'abdominals') return true;
  return false;
};

const heatLevel = (sets: number, maxSets: number): 0 | 1 | 2 | 3 | 4 => {
  if (sets <= 0) return 0;
  if (maxSets < 12) {
    if (sets < 3) return 1;
    if (sets < 7) return 2;
    if (sets < 12) return 3;
    return 4;
  }
  const ratio = sets / maxSets;
  if (ratio < 0.25) return 1;
  if (ratio < 0.55) return 2;
  if (ratio < 0.8) return 3;
  return 4;
};

export function MuscleMap({
  muscles,
  selected,
  onSelect,
  compact,
}: {
  muscles: MuscleVolume[];
  selected?: string | null;
  onSelect?: (muscle: string | null) => void;
  compact?: boolean;
}) {
  const c = useColors();
  const [layoutWidth, setLayoutWidth] = useState(0);

  const { volumeByMuscle, maxSets, summaryLabel, a11yActions } = useMemo(() => {
    const map = new Map<string, { sets: number; originalName: string }>();
    for (const item of muscles) {
      if (item.sets <= 0) continue;
      for (const target of canonicalTargets(item.muscle)) {
        const prev = map.get(target);
        map.set(target, {
          sets: (prev?.sets ?? 0) + item.sets,
          originalName: prev?.originalName ?? item.muscle,
        });
      }
    }
    let peak = 0;
    for (const entry of map.values()) {
      if (entry.sets > peak) peak = entry.sets;
    }
    const sorted = [...muscles].filter((m) => m.sets > 0).sort((a, b) => b.sets - a.sets);
    const worked = sorted.map((m) => `${m.muscle} ${m.sets} ${m.sets === 1 ? 'set' : 'sets'}`);
    const base = worked.length ? `Muscle heatmap: ${worked.join(', ')}` : 'Muscle heatmap: no worked muscles yet';
    const summary = selected ? `${base}. Selected: ${selected}` : base;
    const actions: { name: string; label: string }[] = [];
    if (onSelect) {
      const seen = new Set<string>();
      for (const item of sorted) {
        const key = item.muscle.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const isSel = matchesSelected(item.muscle, selected);
        actions.push({
          name: `select:${item.muscle}`,
          label: isSel
            ? `Clear ${item.muscle} selection`
            : `Select ${item.muscle}, ${item.sets} ${item.sets === 1 ? 'set' : 'sets'}`,
        });
      }
      if (selected && !seen.has(selected.toLowerCase())) {
        actions.unshift({ name: `select:${selected}`, label: `Clear ${selected} selection` });
      }
    }
    return { volumeByMuscle: map, maxSets: peak, summaryLabel: summary, a11yActions: actions };
  }, [muscles, selected, onSelect]);

  const maxH = compact ? 172 : 244;
  const scale = layoutWidth > 0 ? Math.min(layoutWidth / SCENE_W, maxH / SCENE_H) : 0;
  const canvasW = scale > 0 ? Math.round(SCENE_W * scale) : 0;
  const canvasH = scale > 0 ? Math.round(SCENE_H * scale) : maxH;

  const handleCanvasTap = useCallback(
    (x: number, y: number) => {
      if (!onSelect || scale <= 0) return;
      const hit = hitTestRegion(x / scale, y / scale);
      if (!hit) return;
      if (alerts().haptics) void Haptics.selectionAsync();
      if (matchesSelected(hit.muscle, selected)) {
        onSelect(null);
      } else {
        onSelect(volumeByMuscle.get(hit.muscle)?.originalName ?? hit.muscle);
      }
    },
    [onSelect, scale, selected, volumeByMuscle],
  );

  const tap = useMemo(
    () =>
      Gesture.Tap()
        .enabled(!!onSelect)
        .maxDistance(10)
        .onEnd((event, success) => {
          if (success) scheduleOnRN(handleCanvasTap, event.x, event.y);
        }),
    [onSelect, handleCanvasTap],
  );

  const canvasElement = (
    <View style={styles.canvasWrap} onLayout={(e) => setLayoutWidth(e.nativeEvent.layout.width)}>
      {canvasW > 0 ? (
        <GestureDetector gesture={tap}>
          <View
            style={{ width: canvasW, height: canvasH }}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Canvas style={{ width: canvasW, height: canvasH }}>
              <Group transform={[{ scale }]}>
                <Oval x={FIGURE_CX - 10.5} y={4.5} width={21} height={25} color={c.line} opacity={0.65} />
                <Oval x={BACK_OFFSET + FIGURE_CX - 10.5} y={4.5} width={21} height={25} color={c.line} opacity={0.65} />
                <Path path={getNeutralPath()} color={c.line} opacity={0.65} />
                {getCompiledRegions().map((region) => {
                  const sets = volumeByMuscle.get(region.muscle)?.sets ?? 0;
                  const level = heatLevel(sets, maxSets);
                  return <Path key={region.id} path={region.path} color={c.heat[level]} />;
                })}
                {getCompiledRegions().filter((region) => matchesSelected(region.muscle, selected)).map((region) => (
                  <Group key={`${region.id}-selected`}>
                    <Path
                      path={region.path}
                      style="stroke"
                      strokeWidth={3.6}
                      strokeJoin="round"
                      strokeCap="round"
                      color={c.surface}
                    />
                    <Path
                      path={region.path}
                      style="stroke"
                      strokeWidth={1.8}
                      strokeJoin="round"
                      strokeCap="round"
                      color={c.text}
                    />
                  </Group>
                ))}
              </Group>
            </Canvas>
          </View>
        </GestureDetector>
      ) : (
        <View style={{ height: canvasH }} />
      )}
    </View>
  );

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={summaryLabel}
      accessibilityHint={onSelect && a11yActions.length ? 'Use actions to select a muscle group' : undefined}
      accessibilityActions={onSelect && a11yActions.length ? a11yActions : undefined}
      onAccessibilityAction={
        onSelect
          ? ({ nativeEvent }) => {
              if (!nativeEvent.actionName.startsWith('select:')) return;
              const muscle = nativeEvent.actionName.slice('select:'.length);
              if (alerts().haptics) void Haptics.selectionAsync();
              onSelect(matchesSelected(muscle, selected) ? null : muscle);
            }
          : undefined
      }
      style={[styles.container, compact && styles.compact]}
    >
      {canvasElement}
      <View
        style={[styles.viewLabels, canvasW > 0 && { width: canvasW, gap: Math.round(FIGURE_GAP * scale) }]}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        <View style={styles.viewLabelSlot}>
          <Txt variant="caps" tone="muted">Front</Txt>
        </View>
        <View style={styles.viewLabelSlot}>
          <Txt variant="caps" tone="muted">Back</Txt>
        </View>
      </View>
      <View style={styles.legend} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        <Txt variant="small" tone="muted">0</Txt>
        {c.heat.map((color, i) => (
          <View key={i} style={[styles.swatch, { backgroundColor: color }]} />
        ))}
        <Txt variant="small" tone="muted">High</Txt>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: 'center', paddingTop: space.s },
  compact: { paddingTop: space.xs },
  canvasWrap: { width: '100%', alignItems: 'center' },
  viewLabels: { flexDirection: 'row', width: '100%', marginTop: space.s },
  viewLabelSlot: { flex: 1, alignItems: 'center' },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: space.s },
  swatch: { width: 10, height: 10, borderRadius: 3 },
});
