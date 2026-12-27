import { router, useFocusEffect } from 'expo-router';
import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import { AccessibilityInfo, Image, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { CaretRightIcon } from 'phosphor-react-native/src/icons/CaretRight';
import { MagnifyingGlassIcon } from 'phosphor-react-native/src/icons/MagnifyingGlass';
import { PlusIcon } from 'phosphor-react-native/src/icons/Plus';
import { XIcon } from 'phosphor-react-native/src/icons/X';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';

import {
  canDeleteExercise,
  deleteCustomExercise,
  equipmentGroups,
  libraryFacets,
  searchLibrary,
  type EquipmentGroup,
  type LibraryItem,
} from '@/domain/library';
import { db } from '@/platform/db';

import { catalog } from '../../assets/catalog/exercises';
import { images } from '../../assets/catalog/images';
import { Row, Section } from './home';
import { Page } from './measurements';
import { clock, Icon, radius, space, Tap, touch, Txt, type, useColors } from './theme';
import { Chip, modeNames, NewExercise } from './workout';

const PAGE_SIZE = 50;

type Scope = 'all' | 'recent' | 'custom';
type Filter = {
  query: string;
  scope: Scope;
  equipment: EquipmentGroup | null;
  muscle: string | null;
  limit: number;
};

const scopeOptions: [Scope, string][] = [
  ['all', 'All'],
  ['recent', 'Recent'],
  ['custom', 'Custom'],
];

const equipmentLabels: Record<EquipmentGroup, string> = {
  barbell: 'Barbell',
  dumbbell: 'Dumbbell',
  cable: 'Cable',
  machine: 'Machine',
  bodyweight: 'Bodyweight',
  kettlebell: 'Kettlebell',
  bands: 'Bands',
  other: 'Other',
};

const cap = (value: string) => (value ? value[0].toUpperCase() + value.slice(1) : value);

const loadPage = (f: Filter) => {
  const raw = searchLibrary(db, {
    query: f.query,
    muscle: f.muscle,
    equipment: f.equipment,
    scope: f.scope,
    limit: f.limit + 1,
  });
  return { items: raw.slice(0, f.limit), hasMore: raw.length > f.limit };
};

const initialFilter: Filter = {
  query: '',
  scope: 'all',
  equipment: null,
  muscle: null,
  limit: PAGE_SIZE,
};

export function ExerciseLibrary() {
  const c = useColors();
  const reduce = useReducedMotion();
  const [filter, setFilter] = useState<Filter>(initialFilter);
  const [rev, setRev] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const deferredQuery = useDeferredValue(filter.query);

  const updateFilter = (patch: Partial<Filter>, resetLimit = true) => {
    setFilter((prev) => ({ ...prev, ...patch, ...(resetLimit ? { limit: PAGE_SIZE } : {}) }));
  };

  useFocusEffect(
    useCallback(() => {
      setRev((n) => n + 1);
    }, []),
  );

  const facets = useMemo(() => {
    void rev;
    return libraryFacets(db);
  }, [rev]);

  const page = useMemo(() => {
    void rev;
    return loadPage({
      query: deferredQuery,
      scope: filter.scope,
      equipment: filter.equipment,
      muscle: filter.muscle,
      limit: filter.limit,
    });
  }, [rev, deferredQuery, filter.scope, filter.equipment, filter.muscle, filter.limit]);

  const hasFilters = !!(filter.query.trim() || filter.equipment || filter.muscle || filter.scope !== 'all');

  const clearFilters = () => {
    setFilter(initialFilter);
    setExpandedId(null);
  };

  const emptyMessage =
    filter.scope === 'recent' && !filter.query.trim() && !filter.equipment && !filter.muscle
      ? 'Exercises appear here once you log them in a workout.'
      : filter.scope === 'custom' && !filter.query.trim() && !filter.equipment && !filter.muscle
        ? 'No custom exercises yet. Tap New custom exercise above to create one.'
        : 'No exercises match those filters.';

  return (
    <Page title="Exercises">
      <Tap
        accessibilityState={{ expanded: creating }}
        onPress={() => {
          setCreating((open) => !open);
          setNotice(null);
        }}
        style={[styles.createBar, { backgroundColor: c.surface }]}
      >
        <Icon of={PlusIcon} size="s" />
        <Txt variant="label">New custom exercise</Txt>
      </Tap>
      {creating && (
        <Animated.View entering={reduce ? undefined : FadeIn.duration(160)} style={[styles.createCard, { backgroundColor: c.surface }]}>
          <NewExercise
            onCreate={(exerciseId) => {
              setCreating(false);
              setFilter(initialFilter);
              setRev((n) => n + 1);
              setExpandedId(exerciseId);
              setNotice('Custom exercise added.');
              AccessibilityInfo.announceForAccessibility('Custom exercise added.');
            }}
          />
        </Animated.View>
      )}
      {notice && (
        <Txt variant="meta" tone="muted" accessibilityLiveRegion="polite" style={{ marginTop: space.s }}>
          {notice}
        </Txt>
      )}
      <Section title="Browse">
        <View style={[styles.searchBox, { backgroundColor: c.raised }]}>
          <Icon of={MagnifyingGlassIcon} size="s" tone="muted" />
          <TextInput
            value={filter.query}
            onChangeText={(query) => updateFilter({ query })}
            placeholder="Search 880+ exercises"
            placeholderTextColor={c.faint}
            accessibilityLabel="Search exercises"
            autoCorrect={false}
            returnKeyType="search"
            style={[styles.searchInput, { color: c.text }]}
          />
          {!!filter.query && (
            <Tap
              accessibilityLabel="Clear search"
              onPress={() => updateFilter({ query: '' })}
              style={styles.clearBtn}
            >
              <Icon of={XIcon} size="s" tone="muted" />
            </Tap>
          )}
        </View>

        <View accessibilityRole="radiogroup" accessibilityLabel="Exercise scope" style={styles.scopeRow}>
          {scopeOptions.map(([value, label]) => (
            <Chip
              key={value}
              label={label}
              selected={filter.scope === value}
              onPress={() => updateFilter({ scope: value })}
            />
          ))}
        </View>

        <Txt variant="caps" tone="muted" style={styles.filterLabel}>Equipment</Txt>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          accessibilityLabel="Equipment filter"
          style={styles.scroller}
          contentContainerStyle={styles.hChips}
        >
          <Chip
            label="All"
            selected={filter.equipment === null}
            onPress={() => updateFilter({ equipment: null })}
          />
          {equipmentGroups.map((group) => (
            <Chip
              key={group}
              label={equipmentLabels[group]}
              selected={filter.equipment === group}
              onPress={() => updateFilter({ equipment: filter.equipment === group ? null : group })}
            />
          ))}
        </ScrollView>

        {facets.muscles.length > 0 && (
          <>
            <Txt variant="caps" tone="muted" style={styles.filterLabel}>Muscle</Txt>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              accessibilityLabel="Muscle filter"
              style={styles.scroller}
              contentContainerStyle={styles.hChips}
            >
              <Chip
                label="All"
                selected={filter.muscle === null}
                onPress={() => updateFilter({ muscle: null })}
              />
              {facets.muscles.map((muscle) => (
                <Chip
                  key={muscle}
                  label={cap(muscle)}
                  selected={filter.muscle === muscle}
                  onPress={() => updateFilter({ muscle: filter.muscle === muscle ? null : muscle })}
                />
              ))}
            </ScrollView>
          </>
        )}
      </Section>

      <Section
        title={hasFilters ? 'Matching exercises' : 'All exercises'}
        aside={page.hasMore ? `${page.items.length}+` : `${page.items.length}`}
      >
        {!page.items.length && (
          <View>
            <Txt variant="meta" tone="muted">{emptyMessage}</Txt>
            {hasFilters && (
              <Tap onPress={clearFilters} style={[styles.ghost, { borderColor: c.line }]}>
                <Txt variant="label">Clear filters</Txt>
              </Tap>
            )}
          </View>
        )}
        {page.items.map((item) => {
          const meta = [
            modeNames[item.mode],
            item.equipment ? cap(item.equipment) : null,
            item.primary.length ? item.primary.map(cap).join(', ') : null,
            !item.source ? 'custom' : null,
            item.uses > 0 ? `used ${item.uses}×` : null,
          ]
            .filter(Boolean)
            .join(' · ');
          const expanded = expandedId === item.id;
          return (
            <View key={item.id}>
              <Row
                title={item.name}
                meta={meta}
                expanded={expanded}
                onPress={() => setExpandedId(expanded ? null : item.id)}
              />
              {expanded && (
                <ExercisePreview
                  item={item}
                  onDelete={() => {
                    deleteCustomExercise(db, item.id);
                    setExpandedId(null);
                    setRev((n) => n + 1);
                    const msg = `Deleted ${item.name}.`;
                    setNotice(msg);
                    AccessibilityInfo.announceForAccessibility(msg);
                  }}
                />
              )}
            </View>
          );
        })}
        {page.hasMore && (
          <Tap
            onPress={() => updateFilter({ limit: filter.limit + PAGE_SIZE }, false)}
            style={[styles.more, { borderColor: c.line }]}
          >
            <Txt variant="label" tone="muted">Show more</Txt>
          </Tap>
        )}
      </Section>
    </Page>
  );
}

function ExercisePreview({ item, onDelete }: { item: LibraryItem; onDelete: () => void }) {
  const c = useColors();
  const reduce = useReducedMotion();
  const [deleting, setDeleting] = useState(false);
  const guide = item.source ? catalog[item.source] : undefined;
  const photos = item.source ? (images[item.source] ?? []) : [];
  const deletable = !item.source && canDeleteExercise(db, item.id).allowed;

  return (
    <Animated.View entering={reduce ? undefined : FadeIn.duration(160)} style={[styles.preview, { backgroundColor: c.raised }]}>
      {photos.length > 0 && (
        <View style={styles.photos}>
          {photos.map((image, i, all) => (
            <Image
              key={i}
              source={image}
              accessibilityLabel={`${item.name}, picture ${i + 1} of ${all.length}`}
              style={[styles.picture, { backgroundColor: c.surface }]}
            />
          ))}
        </View>
      )}

      <View style={styles.metaGroup}>
        {item.primary.length > 0 && (
          <Txt variant="meta" tone="muted">
            <Txt variant="label">Primary</Txt> · {item.primary.map(cap).join(', ')}
          </Txt>
        )}
        {item.secondary.length > 0 && (
          <Txt variant="meta" tone="muted">
            <Txt variant="label">Secondary</Txt> · {item.secondary.map(cap).join(', ')}
          </Txt>
        )}
        {!item.primary.length && !item.secondary.length && (
          <Txt variant="meta" tone="muted">No muscles mapped.</Txt>
        )}
        <Txt variant="meta" tone="muted">
          <Txt variant="label">Default rest</Txt> · {clock(item.rest)}
          {item.equipment ? ` · ${cap(item.equipment)}` : ''}
        </Txt>
      </View>

      {item.note && (
        <View style={[styles.noteBox, { backgroundColor: c.surface, borderColor: c.line }]}>
          <Txt variant="caps" tone="muted">Setup note</Txt>
          <Txt variant="meta" style={{ marginTop: space.xs }}>{item.note}</Txt>
        </View>
      )}

      {guide && guide.instructions.length > 0 && (
        <View style={styles.steps}>
          <Txt variant="caps" tone="muted">How to</Txt>
          {guide.instructions.map((step, i) => (
            <Txt key={i} variant="meta">{i + 1}. {step}</Txt>
          ))}
        </View>
      )}

      <View style={styles.actions}>
        <Tap
          accessibilityLabel={`Open ${item.name} lift and records`}
          onPress={() => router.push({ pathname: '/lift/[id]', params: { id: item.id } })}
          style={[styles.primaryAction, { backgroundColor: c.accent }]}
        >
          <Txt variant="label" tone="onAccent">Open lift & records</Txt>
          <Icon of={CaretRightIcon} size="s" tone="onAccent" />
        </Tap>
        {deletable && (
          <Tap
            accessibilityLabel={deleting ? `Tap again to delete ${item.name}` : `Delete ${item.name}`}
            onPress={() => (deleting ? onDelete() : setDeleting(true))}
            style={[styles.secondaryAction, { borderColor: c.line }]}
          >
            <Txt variant="label" tone="muted">{deleting ? 'Confirm' : 'Delete'}</Txt>
          </Tap>
        )}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  createBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    borderRadius: radius.l,
    paddingHorizontal: 18,
    paddingVertical: space.m,
    marginTop: space.m,
  },
  createCard: {
    borderRadius: radius.l,
    padding: 18,
    marginTop: space.s,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.s,
    borderRadius: radius.s,
    paddingLeft: space.m,
    minHeight: touch.min,
  },
  searchInput: {
    flex: 1,
    minHeight: touch.min,
    paddingRight: space.m,
    ...type.input,
  },
  clearBtn: {
    width: touch.min,
    alignItems: 'center',
  },
  scopeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.s,
    marginTop: space.m,
  },
  filterLabel: {
    marginTop: space.m,
    marginBottom: space.xs,
  },
  scroller: {
    marginHorizontal: -18,
  },
  hChips: {
    flexDirection: 'row',
    gap: space.s,
    paddingHorizontal: 18,
  },
  preview: {
    borderRadius: radius.m,
    padding: space.m,
    marginBottom: space.m,
    gap: space.m,
  },
  photos: {
    flexDirection: 'row',
    gap: space.s,
  },
  picture: {
    flex: 1,
    aspectRatio: 3 / 2,
    borderRadius: radius.s,
  },
  metaGroup: {
    gap: space.xs,
  },
  noteBox: {
    borderRadius: radius.s,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.m,
  },
  steps: {
    gap: space.xs,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.s,
  },
  primaryAction: {
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    borderRadius: radius.s,
    paddingHorizontal: space.m,
  },
  secondaryAction: {
    minWidth: touch.min,
    alignItems: 'center',
    borderRadius: radius.s,
    borderWidth: 1,
    paddingHorizontal: space.m,
  },
  ghost: {
    alignSelf: 'flex-start',
    marginTop: space.m,
    paddingHorizontal: space.l,
    borderWidth: 1,
    borderRadius: radius.pill,
  },
  more: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: touch.min,
    borderWidth: 1,
    borderRadius: radius.pill,
    marginTop: space.m,
  },
});
