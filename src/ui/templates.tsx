import { createId } from '@paralleldrive/cuid2';
import { useFocusEffect } from 'expo-router';
import { use, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, BackHandler, StyleSheet, TextInput, View } from 'react-native';
import { ArrowDownIcon } from 'phosphor-react-native/src/icons/ArrowDown';
import { ArrowUpIcon } from 'phosphor-react-native/src/icons/ArrowUp';
import { CaretDownIcon } from 'phosphor-react-native/src/icons/CaretDown';
import { CaretRightIcon } from 'phosphor-react-native/src/icons/CaretRight';
import { DotsThreeVerticalIcon } from 'phosphor-react-native/src/icons/DotsThreeVertical';
import { FolderIcon } from 'phosphor-react-native/src/icons/Folder';
import { FolderOpenIcon } from 'phosphor-react-native/src/icons/FolderOpen';
import { PackageIcon } from 'phosphor-react-native/src/icons/Package';
import { PlusIcon } from 'phosphor-react-native/src/icons/Plus';
import { XIcon } from 'phosphor-react-native/src/icons/X';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';

import type { Mode, SetType } from '@/data/queries';
import { parseIntensity, rpeToRir } from '@/domain/calculators';
import { digitClock, supersetBlocks, timeDigits } from '@/domain/rules';
import { installStarterPack, starterPacks, type StarterPack } from '@/domain/starters';
import * as ops from '@/domain/workouts';
import { db } from '@/platform/db';

import { parse, type Draft } from './draft';
import { Row, Section } from './home';
import { Keypad } from './keypad';
import { ENTER_EXPAND } from './motion';
import { BottomSheet, Reveal, SheetHost } from './sheet';
import { describeSet, Icon, inUnit, radius, space, Tap, touch, Txt, type, useColors, usePrototype, type Units } from './theme';
import { Chip, decimals, entered, ExerciseNote, ExercisePicker, fieldText, modeFields, modeNames, NewExercise, nextType, setLabel, timeFields, typed, type Field } from './workout';

type Plan = ReturnType<typeof ops.getTemplate>;
type TemplateItem = ReturnType<typeof ops.listTemplates>[number];
type PlanSet = Plan['exercises'][number]['sets'][number];
type Start = (from: { templateId: string }) => void;
type TemplateField = Field | 'targetRepsMax';
type Edit = Draft & { exercise: number; set: number; field: TemplateField; title: string };

const templateSetLabel = (sets: { type: string }[], j: number) =>
  sets[j].type === 'failure' ? 'F' : setLabel(sets, j);

const setTypeTag: Record<SetType, string> = {
  normal: '',
  'warm-up': 'W ',
  drop: 'D ',
  failure: 'F ',
};

const repRangeText = (reps: number, max?: number | null) =>
  max != null && max > reps ? `${reps}–${max}` : String(reps);

const describeTemplateSet = (s: PlanSet, mode: Mode, units: Units) => {
  const base =
    mode === 'reps'
      ? `${inUnit(s, units).weight} × ${repRangeText(s.reps, s.targetRepsMax)}`
      : describeSet({ ...s, completed: false }, mode, units);
  return `${setTypeTag[s.type]}${base}`;
};

const groupTemplates = (templates: TemplateItem[]) => {
  const ungrouped: TemplateItem[] = [];
  const byKey = new Map<string, { name: string; items: TemplateItem[] }>();
  for (const t of templates) {
    const folder = t.folder?.trim() || null;
    if (!folder) {
      ungrouped.push(t);
      continue;
    }
    const key = folder.toLowerCase();
    const bucket = byKey.get(key);
    if (bucket) bucket.items.push(t);
    else byKey.set(key, { name: folder, items: [t] });
  }
  return { ungrouped, folders: [...byKey.values()] };
};

export function Templates({ templates, onStart, onChange }: { templates: TemplateItem[]; onStart?: Start; onChange: () => void }) {
  const c = useColors();
  const reduce = useReducedMotion();
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [folderOpen, setFolderOpen] = useState<Record<string, boolean>>({});
  const [showPacks, setShowPacks] = useState(false);
  const [packStatus, setPackStatus] = useState<string | null>(null);

  const { ungrouped, folders } = groupTemplates(templates);

  const isFolderOpen = (folderName: string) => {
    const key = folderName.toLowerCase();
    return folderOpen[key] ?? folders.length <= 3;
  };

  const openFolder = (folderName: string | null) => {
    const trimmed = folderName?.trim();
    if (!trimmed) return;
    setFolderOpen((prev) => ({ ...prev, [trimmed.toLowerCase()]: true }));
  };

  const toggleFolder = (folderName: string, items: TemplateItem[]) => {
    const key = folderName.toLowerCase();
    const nextOpen = !isFolderOpen(folderName);
    setFolderOpen((prev) => ({ ...prev, [key]: nextOpen }));
    if (!nextOpen && items.some((t) => t.id === open)) {
      setOpen(null);
      setEditing(null);
    }
  };

  const create = () => {
    let name = 'New template';
    for (let i = 2; templates.some((t) => t.name === name); i++) name = `New template ${i}`;
    const id = ops.createTemplate(db, name, []);
    setOpen(id);
    setEditing(id);
    setPackStatus(null);
    onChange();
  };

  const addPack = (pack: StarterPack) => {
    try {
      const { names } = installStarterPack(db, pack.id);
      const msg = `Added ${names.join(', ')}`;
      setPackStatus(msg);
      openFolder(pack.folder);
      AccessibilityInfo.announceForAccessibility(msg);
      onChange();
    } catch (e) {
      const msg = (e as Error).message;
      setPackStatus(msg);
      AccessibilityInfo.announceForAccessibility(msg);
    }
  };

  const renderTemplate = (t: TemplateItem) => (
    <View key={t.id}>
      <Row
        title={t.name}
        meta={`${t.count} exercise${t.count === 1 ? '' : 's'}`}
        expanded={open === t.id}
        onPress={() => {
          setOpen(open === t.id ? null : t.id);
          setEditing(null);
          onChange();
        }}
      />
      {open === t.id &&
        (editing === t.id ? (
          <TemplateEditor
            id={t.id}
            onChange={onChange}
            onFolderChange={openFolder}
            onDone={() => {
              setEditing(null);
              onChange();
            }}
          />
        ) : (
          <TemplateSummary
            id={t.id}
            onStart={onStart}
            onEdit={() => setEditing(t.id)}
            onDuplicate={() => {
              const copyId = ops.duplicateTemplate(db, t.id);
              setOpen(copyId);
              setEditing(null);
              openFolder(t.folder);
              AccessibilityInfo.announceForAccessibility(`Duplicated ${t.name}`);
              onChange();
            }}
            onDelete={() => {
              ops.deleteTemplate(db, t.id);
              setOpen(null);
              onChange();
            }}
          />
        ))}
    </View>
  );

  return (
    <Section title="Templates">
      {!templates.length && (
        <Txt variant="meta" tone="muted">
          Plan a workout once and start it in one tap, or add an offline starter program below. Finished workouts can also be saved as templates from Recent.
        </Txt>
      )}
      {ungrouped.map(renderTemplate)}
      {folders.map((group) => {
        const expanded = isFolderOpen(group.name);
        return (
          <View key={group.name}>
            <Tap
              accessibilityRole="button"
              accessibilityLabel={`${group.name} folder, ${group.items.length} template${group.items.length === 1 ? '' : 's'}`}
              accessibilityState={{ expanded }}
              onPress={() => toggleFolder(group.name, group.items)}
              style={[styles.folderRow, { borderColor: c.line }]}
            >
              <Icon of={expanded ? FolderOpenIcon : FolderIcon} size="m" tone="muted" />
              <View style={{ flex: 1 }}>
                <Txt>{group.name}</Txt>
                <Txt variant="meta" tone="muted">
                  {group.items.length} template{group.items.length === 1 ? '' : 's'}
                </Txt>
              </View>
              <Icon of={expanded ? CaretDownIcon : CaretRightIcon} tone="faint" />
            </Tap>
            {expanded && (
              <Animated.View entering={reduce ? undefined : FadeIn.duration(160)} style={[styles.folderBody, { borderLeftColor: c.line }]}>
                {group.items.map(renderTemplate)}
              </Animated.View>
            )}
          </View>
        );
      })}
      <View style={styles.footerRow}>
        <Tap onPress={create} style={[styles.ghost, { borderColor: c.line }]}>
          <Txt variant="label">New template</Txt>
        </Tap>
        <Tap
          accessibilityState={{ expanded: showPacks }}
          onPress={() => setShowPacks((s) => !s)}
          style={[
            styles.ghost,
            styles.iconAction,
            !templates.length ? { backgroundColor: c.accent, borderColor: c.accent } : { borderColor: c.line },
          ]}
        >
          <Icon of={PackageIcon} size="s" tone={!templates.length ? 'onAccent' : 'text'} />
          <Txt variant="label" tone={!templates.length ? 'onAccent' : 'text'}>Starter packs</Txt>
        </Tap>
      </View>
      {packStatus && (
        <Txt variant="meta" tone="muted" accessibilityLiveRegion="polite" style={{ marginTop: space.s }}>
          {packStatus}
        </Txt>
      )}
      {showPacks && (
        <Animated.View entering={reduce ? undefined : FadeIn.duration(160)} style={styles.packs}>
          <Txt variant="small" tone="muted">
            Built-in offline programs. Adding a pack creates editable templates in its folder.
          </Txt>
          {starterPacks.map((p) => (
            <View key={p.id} style={[styles.packCard, { backgroundColor: c.raised }]}>
              <View style={styles.packHead}>
                <View style={{ flex: 1 }}>
                  <Txt variant="heading">{p.name}</Txt>
                  <Txt variant="meta" tone="muted">
                    {p.daysPerWeek} days/wk · {p.templates.length} {p.templates.length === 1 ? 'template' : 'templates'}
                  </Txt>
                </View>
                <Tap
                  accessibilityLabel={`Add ${p.name} pack`}
                  onPress={() => addPack(p)}
                  style={[styles.packAdd, { backgroundColor: c.accent }]}
                >
                  <Txt variant="label" tone="onAccent">Add pack</Txt>
                </Tap>
              </View>
              <Txt variant="meta" tone="muted">{p.summary}</Txt>
              <Txt variant="small" tone="muted">
                Includes {p.templates.map((t) => t.name).join(' · ')}
              </Txt>
            </View>
          ))}
        </Animated.View>
      )}
    </Section>
  );
}

function TemplateSummary({
  id,
  onStart,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  id: string;
  onStart?: Start;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const c = useColors();
  const { units } = usePrototype();
  const plan = ops.getTemplate(db, id);
  const [deleting, setDeleting] = useState(false);
  return (
    <Animated.View entering={ENTER_EXPAND} style={{ paddingBottom: space.m }}>
      {plan.exercises.map((e, i) => (
        <Txt key={i} variant="meta" tone="muted">
          {e.name} · {e.sets.map((s) => describeTemplateSet(s, e.mode, units)).join(', ') || 'no sets'}
        </Txt>
      ))}
      {!plan.exercises.length && <Txt variant="meta" tone="muted">No exercises yet.</Txt>}
      <View style={styles.actions}>
        {onStart && (
          <Tap onPress={() => onStart({ templateId: id })} style={[styles.action, { backgroundColor: c.accent, borderColor: c.accent }]}>
            <Txt variant="label" tone="onAccent">Start</Txt>
          </Tap>
        )}
        <Tap onPress={onEdit} style={[styles.action, { borderColor: c.line }]}>
          <Txt variant="label">Edit</Txt>
        </Tap>
        <Tap accessibilityLabel={`Duplicate ${plan.name}`} onPress={onDuplicate} style={[styles.action, { borderColor: c.line }]}>
          <Txt variant="label">Duplicate</Txt>
        </Tap>
        <Tap
          accessibilityLabel={deleting ? `Tap again to delete ${plan.name}` : `Delete ${plan.name}`}
          onPress={() => (deleting ? onDelete() : setDeleting(true))}
          style={[styles.action, { borderColor: c.line }]}
        >
          <Txt variant="label" tone="muted">{deleting ? 'Confirm' : 'Delete'}</Txt>
        </Tap>
      </View>
      {deleting && <Txt variant="meta" tone="muted" style={{ marginTop: space.s }}>Workouts started from it are kept. Its planned days are cleared.</Txt>}
    </Animated.View>
  );
}

const emptySet = (): PlanSet => ({
  type: 'normal',
  weight: 0,
  reps: 0,
  targetRepsMax: null,
  duration: null,
  distance: null,
  rounds: null,
  recovery: null,
  rest: null,
  targetRpe: null,
  options: null,
});

const planned = (exerciseId: string): Plan['exercises'][number] => ({
  exerciseId,
  name: '',
  mode: 'reps',
  exerciseNote: null,
  superset: null,
  sets: [emptySet()],
});

const isTimeField = (f: TemplateField): f is Field => f !== 'targetRepsMax' && timeFields.includes(f);
const isDecimalField = (f: TemplateField): f is Field => f !== 'targetRepsMax' && decimals.includes(f);

function TemplateEditor({
  id,
  onChange,
  onFolderChange,
  onDone,
}: {
  id: string;
  onChange: () => void;
  onFolderChange?: (folder: string | null) => void;
  onDone: () => void;
}) {
  const c = useColors();
  const { units, intensityScale } = usePrototype();
  const [plan, setPlan] = useState(() => ops.getTemplate(db, id));
  const [visit, setVisit] = useState(0);
  const [name, setName] = useState(plan.name);
  const [folder, setFolder] = useState(plan.folder ?? '');
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [copying, setCopying] = useState<string | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [shown, setShown] = useState(edit);
  if (edit && edit !== shown) setShown(edit);
  const host = use(SheetHost);
  const reveal = use(Reveal);
  const activeField = useRef<View>(null);
  const [sheetHeight, setSheetHeight] = useState(0);
  const editing = !!edit;
  const existingFolders = ops.listTemplateFolders(db);
  const intensityLabel = intensityScale === 'rir' ? 'Target RIR' : 'Target RPE';

  useEffect(() => {
    if (!edit || !sheetHeight) return;
    const frame = requestAnimationFrame(() => activeField.current?.measureInWindow((_x, y, _w, h) => reveal({ bottom: y + h, sheet: sheetHeight })));
    return () => cancelAnimationFrame(frame);
  }, [edit, sheetHeight, reveal]);
  useEffect(() => {
    if (editing) return () => reveal(null);
  }, [editing, reveal]);

  const save = (next: Pick<Plan, 'name' | 'exercises' | 'folder'>, refresh = true) => {
    try {
      ops.updateTemplate(db, id, next.name, next.exercises, next.folder);
      setPlan(ops.getTemplate(db, id));
      setError(null);
      if (refresh) {
        onFolderChange?.(next.folder);
        onChange();
      }
      return true;
    } catch (e) {
      setError((e as Error).message);
      AccessibilityInfo.announceForAccessibility((e as Error).message);
      return false;
    }
  };
  const change = (fn: (exercises: Plan['exercises']) => void) => {
    const exercises = structuredClone(plan.exercises);
    fn(exercises);
    save({ name, exercises: supersetBlocks(exercises).flat(), folder: folder.trim() || null });
  };
  const close = () => {
    setEdit(null);
    setError(null);
  };
  const move = (i: number, step: -1 | 1) =>
    change((exercises) => {
      const blocks = supersetBlocks(exercises);
      const from = blocks.findIndex((b) => b.includes(exercises[i]));
      if (blocks[from + step]) [blocks[from], blocks[from + step]] = [blocks[from + step], blocks[from]];
      exercises.splice(0, exercises.length, ...blocks.flat());
    });

  const body = (
    <Animated.View entering={ENTER_EXPAND} style={{ paddingBottom: space.m }}>
      <TextInput
        value={name}
        onChangeText={(text) => {
          setName(text);
          save({ name: text, exercises: plan.exercises, folder: folder.trim() || null }, false);
        }}
        onBlur={() => {
          if (name.trim() !== plan.name) setName(plan.name);
          onChange();
        }}
        onFocus={() => setEdit(null)}
        placeholder="Template name"
        placeholderTextColor={c.faint}
        accessibilityLabel="Template name"
        style={[styles.input, { backgroundColor: c.raised, color: c.text }]}
      />
      <TextInput
        value={folder}
        onChangeText={(text) => {
          setFolder(text);
          save({ name, exercises: plan.exercises, folder: text.trim() || null }, false);
        }}
        onBlur={() => {
          const trimmed = folder.trim();
          if (trimmed !== folder) setFolder(trimmed);
          onFolderChange?.(trimmed || null);
        }}
        onFocus={() => setEdit(null)}
        placeholder="Folder (optional), e.g. PPL"
        placeholderTextColor={c.faint}
        accessibilityLabel="Template folder"
        style={[styles.input, { backgroundColor: c.raised, color: c.text, marginTop: space.s }]}
      />
      {existingFolders.length > 0 && (
        <View style={styles.folderChips}>
          {existingFolders.map((f) => {
            const selected = folder.trim().toLowerCase() === f.toLowerCase();
            return (
              <Chip
                key={f}
                label={f}
                role="button"
                selected={selected}
                onPress={() => {
                  setEdit(null);
                  const nextFolder = selected ? '' : f;
                  if (save({ name: name.trim() ? name : plan.name, exercises: plan.exercises, folder: nextFolder || null }, false)) {
                    setFolder(nextFolder);
                    onFolderChange?.(nextFolder || null);
                  }
                }}
              />
            );
          })}
        </View>
      )}
      {error && <Txt variant="meta" style={{ marginTop: space.xs }}>{error}</Txt>}
      {plan.exercises.map((e, i) => {
        const blocks = supersetBlocks(plan.exercises);
        const at = blocks.findIndex((b) => b.includes(e));
        const next = plan.exercises.findIndex((x, k) => k > i && (!x.superset || x.superset !== e.superset));
        return (
          <View key={i} style={[styles.card, { backgroundColor: c.raised }, e.superset && { borderLeftWidth: 3, borderLeftColor: c.faint }]}>
            <Txt variant="heading">{e.name}</Txt>
            <Txt variant="meta" tone="muted">{e.mode === 'reps' ? 'Weight × target reps' : modeNames[e.mode]}</Txt>
            <ExerciseNote key={`${e.exerciseId}:${visit}`} exerciseId={e.exerciseId} name={e.name} note={e.exerciseNote} onFocus={() => setEdit(null)} />
            {e.sets.map((s, j) => {
              const label = templateSetLabel(e.sets, j);
              const expanded = s.options ?? (s.targetRpe != null || s.rest != null);
              const field = (f: TemplateField) => {
                const active = edit?.exercise === i && edit.set === j && edit.field === f;
                if (f === 'targetRepsMax') {
                  const saved = s.targetRepsMax ?? null;
                  const text = saved != null ? String(saved) : '';
                  return { active, text, value: active ? edit.text : text };
                }
                if (f === 'targetRpe') {
                  const saved = s.targetRpe;
                  const text = saved == null ? '' : intensityScale === 'rir' ? String(rpeToRir(saved)) : String(saved);
                  return { active, text, value: active ? edit.text : text };
                }
                const saved = inUnit(s, units)[f as keyof typeof s] as number | null;
                const text = isTimeField(f) ? timeDigits(saved) : String(saved ?? '');
                const display =
                  f === 'reps' && !active && s.targetRepsMax != null && s.targetRepsMax > s.reps
                    ? `${s.reps}–${s.targetRepsMax}`
                    : active
                      ? typed(f, edit.text)
                      : fieldText(f, saved);
                return { active, text, value: display };
              };
              const optionFields: [TemplateField, string][] = [
                ...(e.mode === 'reps' ? ([['targetRepsMax', 'Max reps']] as [TemplateField, string][]) : []),
                ['targetRpe', intensityLabel],
                ['rest', 'Rest'],
              ];
              return (
                <View key={j}>
                  <View style={styles.set}>
                    <Tap
                      accessibilityLabel={`Set ${j + 1}, ${s.type}, change type`}
                      onPress={() => change((x) => (x[i].sets[j].type = nextType[s.type]))}
                      style={styles.label}
                    >
                      <Txt numberOfLines={1} adjustsFontSizeToFit variant="label" tone={s.type === 'failure' ? 'text' : 'muted'}>{label}</Txt>
                    </Tap>
                    {modeFields[e.mode].map(([f, fieldUnit]) => {
                      const { active, text, value } = field(f);
                      const unit = f === 'weight' ? units.weight : f === 'distance' ? units.distance : fieldUnit;
                      return (
                        <Tap
                          key={f}
                          ref={active ? activeField : undefined}
                          accessibilityLabel={`Set ${j + 1} ${f === 'reps' ? 'target reps' : f}, ${value || 'empty'} ${unit}`}
                          onPress={() => {
                            setError(null);
                            setEdit({ exercise: i, set: j, field: f, title: `${e.name} · set ${j + 1}`, text, fresh: true });
                          }}
                          style={[styles.field, { backgroundColor: c.surface }, active && { borderWidth: 2, borderColor: c.text }]}
                        >
                          <Txt numberOfLines={1} adjustsFontSizeToFit style={[type.value, { flexShrink: 1 }]}>{value || '–'}</Txt>
                          <Txt variant="meta" tone="muted"> {unit}</Txt>
                        </Tap>
                      );
                    })}
                    {!modeFields[e.mode].length && <Txt variant="meta" tone="muted" style={{ flex: 1 }}>Mark complete</Txt>}
                    <Tap
                      accessibilityLabel={`Set ${j + 1} options`}
                      accessibilityState={{ expanded }}
                      onPress={() => {
                        if (expanded && edit?.exercise === i && edit.set === j) setEdit(null);
                        change((x) => (x[i].sets[j].options = !expanded));
                      }}
                      style={styles.icon}
                    >
                      <Icon of={DotsThreeVerticalIcon} tone="muted" />
                    </Tap>
                    <Tap
                      accessibilityLabel={`Remove set ${j + 1}`}
                      onPress={() => {
                        setEdit(null);
                        change((x) => x[i].sets.splice(j, 1));
                      }}
                      style={styles.label}
                    >
                      <Icon of={XIcon} tone="muted" />
                    </Tap>
                  </View>
                  {expanded && (
                    <View style={styles.optionRow}>
                      {optionFields.map(([f, title]) => {
                        const { active, text, value } = field(f);
                        return (
                          <Tap
                            key={f}
                            ref={active ? activeField : undefined}
                            accessibilityLabel={`Set ${j + 1} ${title}, ${value || 'empty'}`}
                            onPress={() => {
                              setError(null);
                              setEdit({ exercise: i, set: j, field: f, title: `${e.name} · set ${j + 1} · ${title}`, text, fresh: true });
                            }}
                            style={[styles.optionField, { backgroundColor: c.surface }, active && { borderWidth: 2, borderColor: c.text }]}
                          >
                            <Txt variant="meta" tone="muted">{title}</Txt>
                            <Txt numberOfLines={1} adjustsFontSizeToFit style={[type.value, { flexShrink: 1 }]}>{value || '–'}</Txt>
                          </Tap>
                        );
                      })}
                    </View>
                  )}
                </View>
              );
            })}
            <View style={styles.actions}>
              <Tap
                onPress={() => change((x) => x[i].sets.push({ ...(e.sets.at(-1) ?? emptySet()) }))}
                accessibilityLabel="Add set"
                style={[styles.action, styles.dashed, styles.iconAction, { borderColor: c.line }]}
              >
                <Icon of={PlusIcon} size="s" tone="muted" />
                <Txt variant="label" tone="muted">Set</Txt>
              </Tap>
              {next > 0 && (
                <Tap
                  accessibilityLabel={`Superset with ${plan.exercises[next].name}`}
                  onPress={() =>
                    change((x) => {
                      const group = x[i].superset ?? createId();
                      const old = x[next].superset;
                      x.forEach((y, k) => {
                        if (k === i || k === next || (old && y.superset === old)) y.superset = group;
                      });
                    })
                  }
                  style={[styles.action, styles.dashed, { borderColor: c.line }]}
                >
                  <Txt variant="label" tone="muted">Superset</Txt>
                </Tap>
              )}
              {e.superset && (
                <Tap accessibilityLabel={`Unlink ${e.name}`} onPress={() => change((x) => (x[i].superset = null))} style={[styles.action, styles.dashed, { borderColor: c.line }]}>
                  <Txt variant="label" tone="muted">Unlink</Txt>
                </Tap>
              )}
              {blocks[at - 1] && (
                <Tap accessibilityLabel={`Move ${e.name} up`} onPress={() => move(i, -1)} style={[styles.action, styles.dashed, { borderColor: c.line }]}>
                  <Icon of={ArrowUpIcon} size="s" tone="muted" />
                </Tap>
              )}
              {blocks[at + 1] && (
                <Tap accessibilityLabel={`Move ${e.name} down`} onPress={() => move(i, 1)} style={[styles.action, styles.dashed, { borderColor: c.line }]}>
                  <Icon of={ArrowDownIcon} size="s" tone="muted" />
                </Tap>
              )}
              <Tap
                accessibilityLabel={`Remove ${e.name}`}
                onPress={() => {
                  setEdit(null);
                  change((x) => x.splice(i, 1));
                }}
                style={[styles.action, styles.dashed, { borderColor: c.line }]}
              >
                <Txt variant="label" tone="muted">Remove</Txt>
              </Tap>
              <Tap
                accessibilityLabel={`Copy ${e.name} as a custom exercise`}
                accessibilityState={{ expanded: copying === e.exerciseId }}
                onPress={() => setCopying(copying === e.exerciseId ? null : e.exerciseId)}
                style={[styles.action, styles.dashed, { borderColor: c.line }]}
              >
                <Txt variant="label" tone="muted">Copy as custom</Txt>
              </Tap>
            </View>
            {copying === e.exerciseId && (
              <Animated.View entering={ENTER_EXPAND}>
                <NewExercise
                  key={e.exerciseId}
                  from={e.exerciseId}
                  onFocus={() => setEdit(null)}
                  onCreate={(exerciseId) => {
                    setCopying(null);
                    change((x) => x.splice(next > 0 ? next : x.length, 0, planned(exerciseId)));
                  }}
                />
              </Animated.View>
            )}
          </View>
        );
      })}
      <Tap onPress={() => setAdding(!adding)} accessibilityState={{ expanded: adding }} style={[styles.card, styles.iconAction, { backgroundColor: c.raised, justifyContent: 'flex-start', gap: space.s }]}>
        <Icon of={PlusIcon} size="s" />
        <Txt variant="label">Add exercise</Txt>
      </Tap>
      {adding && (
        <ExercisePicker
          exclude={plan.exercises.map((e) => e.exerciseId)}
          onFocus={() => setEdit(null)}
          onPick={(exerciseId) => {
            change((x) => x.push(planned(exerciseId)));
            setAdding(false);
          }}
        />
      )}
      <Tap
        onPress={() => {
          onFolderChange?.(folder.trim() || null);
          onDone();
        }}
        style={[styles.ghost, { borderColor: c.line, marginTop: space.m }]}
      >
        <Txt variant="label">Done</Txt>
      </Tap>
    </Animated.View>
  );

  const sheet = (
    <BottomSheet open={!!edit} onClose={close} onHeight={setSheetHeight}>
      {shown && (
        <Keypad
          title={edit && error ? error : shown.title}
          decimal={isDecimalField(shown.field)}
          display={isTimeField(shown.field) ? digitClock(shown.text) : undefined}
          draft={shown}
          onChange={(draft) => {
            if (!edit) return false;
            const currentSet = plan.exercises[edit.exercise]?.sets[edit.set];
            if (!currentSet) return false;
            let patch: Partial<PlanSet>;

            if (edit.field === 'targetRepsMax') {
              const v = parse(draft.text);
              if (v == null || v === 0) {
                patch = { targetRepsMax: null };
              } else if (v < currentSet.reps) {
                // Allow typing the leading digit of a multi-digit max (e.g. '1' before '12' when reps = 8).
                setEdit({ ...edit, ...draft });
                setError(`At least ${currentSet.reps} reps`);
                return true;
              } else {
                patch = { targetRepsMax: v };
              }
            } else if (edit.field === 'targetRpe') {
              const raw = parse(draft.text);
              if (raw == null) {
                patch = { targetRpe: null };
              } else {
                try {
                  patch = { targetRpe: parseIntensity(raw, intensityScale) };
                } catch (e) {
                  const msg = (e as Error).message;
                  setError(msg);
                  AccessibilityInfo.announceForAccessibility(msg);
                  return false;
                }
              }
            } else {
              const v = entered(edit.field, draft.text);
              patch = {
                [edit.field]: edit.field === 'weight' || edit.field === 'reps' ? (v ?? 0) : (v ?? null),
                ...(edit.field === 'reps' && currentSet.targetRepsMax != null && (v ?? 0) > currentSet.targetRepsMax ? { targetRepsMax: null } : {}),
                ...(edit.field === 'weight' ? { unit: units.weight } : {}),
                ...(edit.field === 'distance' ? { distanceUnit: units.distance } : {}),
              };
            }

            const ok = save({
              name: plan.name,
              folder: plan.folder,
              exercises: plan.exercises.map((e, i) =>
                i !== edit.exercise ? e : { ...e, sets: e.sets.map((s, j) => (j !== edit.set ? s : { ...s, ...patch })) },
              ),
            });
            if (ok) setEdit({ ...edit, ...draft });
            return ok;
          }}
          onDone={close}
        />
      )}
    </BottomSheet>
  );
  useLayoutEffect(() => {
    host(sheet);
  });
  useFocusEffect(
    useCallback(() => {
      const loaded = ops.getTemplate(db, id);
      setPlan(loaded);
      setName(loaded.name);
      setFolder(loaded.folder ?? '');
      setVisit((v) => v + 1);
      return () => setEdit(null);
    }, [id]),
  );
  useEffect(() => {
    if (!editing) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setEdit(null);
      setError(null);
      return true;
    });
    return () => sub.remove();
  }, [editing]);
  useEffect(() => () => host(null), [host]);
  return body;
}

const styles = StyleSheet.create({
  footerRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.m },
  ghost: { alignSelf: 'flex-start', paddingHorizontal: space.l, borderWidth: 1, borderRadius: radius.pill },
  folderRow: { flexDirection: 'row', alignItems: 'center', gap: space.m, paddingVertical: space.m, borderTopWidth: StyleSheet.hairlineWidth },
  folderBody: { paddingLeft: space.m, marginLeft: space.xs, borderLeftWidth: 2 },
  folderChips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.s },
  packs: { marginTop: space.m, gap: space.s },
  packCard: { borderRadius: radius.m, padding: space.m, gap: space.xs },
  packHead: { flexDirection: 'row', alignItems: 'center', gap: space.m },
  packAdd: { paddingHorizontal: space.l, borderRadius: radius.pill },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.s },
  action: { flexGrow: 1, minWidth: touch.min, paddingHorizontal: space.m, alignItems: 'center', borderRadius: radius.s, borderWidth: 1 },
  iconAction: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xs },
  dashed: { borderStyle: 'dashed' },
  card: { borderRadius: radius.m, padding: space.m, marginTop: space.s },
  input: { borderRadius: radius.s, paddingHorizontal: space.m, minHeight: touch.min, ...type.input },
  set: { flexDirection: 'row', alignItems: 'center', gap: space.s, marginTop: space.s },
  label: { width: touch.min, alignItems: 'center' },
  icon: { width: touch.min, alignItems: 'center' },
  field: { flex: 1, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', borderRadius: radius.s, paddingTop: 10 },
  optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.s },
  optionField: { flexGrow: 1, flexBasis: 108, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', gap: space.xs, borderRadius: radius.s, paddingHorizontal: space.s, paddingVertical: space.xs },
});
