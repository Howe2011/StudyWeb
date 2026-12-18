import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Laptop,
  LayoutTemplate,
  Moon,
  Palette,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sun,
  Trash2,
  Type,
  Wand2,
  X,
} from 'lucide-react';
import {
  AppearanceSettings,
  ColorPalette,
  SavedCustomTheme,
  ThemeColorSet,
  UiStyleId,
} from '../types';

interface CustomizeModalProps {
  open: boolean;
  onClose: () => void;
  look: AppearanceSettings;
  onChangeLook: (next: AppearanceSettings) => void;
  onResetLook: () => void;
}

type CustomizeTab = 'themes' | 'styles' | 'custom' | 'typography';

const UI_STYLES: ReadonlyArray<{
  id: UiStyleId;
  previewKey: string;
  label: string;
  traits: string;
  desc: string;
}> = [
  {
    id: '',
    previewKey: 'simple',
    label: 'Simple',
    traits: 'Clean hairline · Default',
    desc: 'Calm, balanced layout and crisp flat buttons for everyday revision.',
  },
  {
    id: 'big-study',
    previewKey: 'big-study',
    label: 'Large Study',
    traits: 'Bigger text · Roomy buttons',
    desc: 'Extra-large readable type, relaxed spacing, and wider controls for long sessions.',
  },
  {
    id: 'tactile',
    previewKey: 'tactile',
    label: 'Tactile 3D',
    traits: 'Push buttons · Rounded',
    desc: 'Chunky pressable 3D buttons and soft cards made for active drills and quizzes.',
  },
  {
    id: 'floating',
    previewKey: 'floating',
    label: 'Floating',
    traits: 'Detached panels · Pill buttons',
    desc: 'Airy rounded sidebar and top bar with pill-shaped controls and soft depth.',
  },
  {
    id: 'editorial',
    previewKey: 'editorial',
    label: 'Editorial',
    traits: 'Serif type · Ruled paper',
    desc: 'Flat textbook-inspired format with underline tabs for focused essay reading.',
  },
  {
    id: 'brutalist',
    previewKey: 'brutalist',
    label: 'Crisp Ink',
    traits: 'Bold outlines · Dot grid',
    desc: 'Sharp studio ink borders and hard offset shadows so every control stands out.',
  },
];

const PALETTES: ReadonlyArray<{
  id: Exclude<ColorPalette, 'custom'>;
  label: string;
  desc: string;
  lightBg: string;
  lightCard: string;
  lightInk: string;
  lightAccent: string;
  darkBg: string;
  darkCard: string;
  darkInk: string;
  darkAccent: string;
}> = [
  {
    id: '',
    label: 'Classic Slate',
    desc: 'Cool neutral & crisp white',
    lightBg: '#F2F4F7',
    lightCard: '#FFFFFF',
    lightInk: '#17202E',
    lightAccent: '#2F5F8A',
    darkBg: '#10151D',
    darkCard: '#1A212C',
    darkInk: '#EDF0F4',
    darkAccent: '#6FA4D6',
  },
  {
    id: 'paper',
    label: 'Warm Paper',
    desc: 'Soft cream & charcoal ink',
    lightBg: '#F6F1E7',
    lightCard: '#FFFDF8',
    lightInk: '#29251F',
    lightAccent: '#2F5F8A',
    darkBg: '#171411',
    darkCard: '#221E19',
    darkInk: '#F2ECE1',
    darkAccent: '#D49B54',
  },
  {
    id: 'sage',
    label: 'Soft Sage',
    desc: 'Calm green study surface',
    lightBg: '#EFF4F0',
    lightCard: '#FAFCFA',
    lightInk: '#19241E',
    lightAccent: '#1F7A4D',
    darkBg: '#101713',
    darkCard: '#18221D',
    darkInk: '#E7F0EA',
    darkAccent: '#52C58A',
  },
  {
    id: 'contrast',
    label: 'Crisp Contrast',
    desc: 'Maximum legibility ink',
    lightBg: '#FFFFFF',
    lightCard: '#F5F6F8',
    lightInk: '#0B0E14',
    lightAccent: '#1D4ED8',
    darkBg: '#05070A',
    darkCard: '#10141B',
    darkInk: '#FFFFFF',
    darkAccent: '#7CB8FF',
  },
  {
    id: 'ocean',
    label: 'Nordic Ocean',
    desc: 'Coastal sky & deep navy',
    lightBg: '#EEF4FA',
    lightCard: '#FBFDFF',
    lightInk: '#132238',
    lightAccent: '#0369A1',
    darkBg: '#0B1522',
    darkCard: '#122033',
    darkInk: '#EAF3FC',
    darkAccent: '#56B4FF',
  },
  {
    id: 'lavender',
    label: 'Dusk Lavender',
    desc: 'Gentle violet & midnight',
    lightBg: '#F3F1FA',
    lightCard: '#FCFBFD',
    lightInk: '#1F1B2E',
    lightAccent: '#6D28D9',
    darkBg: '#13101F',
    darkCard: '#1D1830',
    darkInk: '#EFEBFB',
    darkAccent: '#A78BFA',
  },
  {
    id: 'rose',
    label: 'Blush Clay',
    desc: 'Warm clay & espresso',
    lightBg: '#FAF2F0',
    lightCard: '#FFFBFB',
    lightInk: '#2A1A17',
    lightAccent: '#C2412D',
    darkBg: '#1B1211',
    darkCard: '#271B19',
    darkInk: '#F8ECE9',
    darkAccent: '#F0806D',
  },
  {
    id: 'sand',
    label: 'Golden Sand',
    desc: 'Amber parchment & slate',
    lightBg: '#F9F5EB',
    lightCard: '#FFFDF7',
    lightInk: '#292114',
    lightAccent: '#B45309',
    darkBg: '#18140D',
    darkCard: '#241E14',
    darkInk: '#F5EFE2',
    darkAccent: '#F5B041',
  },
  {
    id: 'nord',
    label: 'Arctic Nord',
    desc: 'Frost slate & glacier',
    lightBg: '#ECEFF4',
    lightCard: '#F8FAFC',
    lightInk: '#2E3440',
    lightAccent: '#5E81AC',
    darkBg: '#242933',
    darkCard: '#2E3440',
    darkInk: '#ECEFF4',
    darkAccent: '#88C0D0',
  },
  {
    id: 'emerald',
    label: 'Deep Emerald',
    desc: 'Fresh jade & deep pine',
    lightBg: '#ECF6F2',
    lightCard: '#F9FCFA',
    lightInk: '#112921',
    lightAccent: '#0F766E',
    darkBg: '#0B1914',
    darkCard: '#12261F',
    darkInk: '#E6F4EE',
    darkAccent: '#34D399',
  },
];

const DEFAULT_LIGHT_SET: ThemeColorSet = {
  bg: '#F4F6FB',
  card: '#FFFFFF',
  ink: '#151E2E',
  accent: '#2563EB',
  line: '#D4DCE8',
};

const DEFAULT_DARK_SET: ThemeColorSet = {
  bg: '#0E141F',
  card: '#161F2E',
  ink: '#EEF2F8',
  accent: '#60A5FA',
  line: '#2B3A52',
};

const CUSTOM_STARTER_PRESETS: Array<{
  label: string;
  light: ThemeColorSet;
  dark: ThemeColorSet;
}> = [
  {
    label: 'Cobalt',
    light: DEFAULT_LIGHT_SET,
    dark: DEFAULT_DARK_SET,
  },
  {
    label: 'Sepia',
    light: {
      bg: '#F4ECD8',
      card: '#FCF8EE',
      ink: '#2D2418',
      accent: '#9A4A1C',
      line: '#DDD0B5',
    },
    dark: {
      bg: '#1A1510',
      card: '#262019',
      ink: '#F5ECE1',
      accent: '#E09F5A',
      line: '#3B3228',
    },
  },
  {
    label: 'Forest',
    light: {
      bg: '#EDF5F0',
      card: '#F8FCF9',
      ink: '#13281E',
      accent: '#15803D',
      line: '#C6DDD0',
    },
    dark: {
      bg: '#0B1612',
      card: '#12221C',
      ink: '#E8F5EE',
      accent: '#34D399',
      line: '#233C31',
    },
  },
  {
    label: 'Violet',
    light: {
      bg: '#F4F1FB',
      card: '#FAF8FD',
      ink: '#201636',
      accent: '#6D28D9',
      line: '#DCD4EE',
    },
    dark: {
      bg: '#120F20',
      card: '#1A162D',
      ink: '#F0ECFA',
      accent: '#A78BFA',
      line: '#2E2749',
    },
  },
];

const FONT_OPTIONS: Array<{ value: string; label: string; tag: string }> = [
  { value: '', label: 'Editorial Default', tag: 'Bitter & Source Sans' },
  { value: "'Plus Jakarta Sans', system-ui, sans-serif", label: 'Plus Jakarta Sans', tag: 'Clean modern' },
  { value: "'Inter', system-ui, sans-serif", label: 'Inter', tag: 'Neutral UI' },
  { value: "'Lexend', system-ui, sans-serif", label: 'Lexend', tag: 'Easy reading' },
  { value: "'Source Sans 3', system-ui, sans-serif", label: 'Source Sans 3', tag: 'Crisp notes' },
  { value: "'Poppins', system-ui, sans-serif", label: 'Poppins', tag: 'Friendly geometric' },
  { value: "'Roboto', system-ui, sans-serif", label: 'Roboto', tag: 'Classic sans' },
  { value: 'Bitter, Georgia, serif', label: 'Bitter Serif', tag: 'Textbook serif' },
  { value: "'Lora', Georgia, serif", label: 'Lora Serif', tag: 'Warm academic' },
  { value: "'Merriweather', Georgia, serif", label: 'Merriweather', tag: 'Classic print' },
  { value: "'Playfair Display', Georgia, serif", label: 'Playfair Display', tag: 'Editorial serif' },
  { value: "'JetBrains Mono', ui-monospace, monospace", label: 'JetBrains Mono', tag: 'Monospace' },
  { value: 'system-ui, -apple-system, sans-serif', label: 'System UI', tag: 'Native OS' },
];

const SIZE_PRESETS = [
  { label: 'Compact', val: 90 },
  { label: 'Default', val: 100 },
  { label: 'Large', val: 115 },
  { label: 'XL', val: 130 },
];

const LINE_PRESETS = [
  { label: 'Tight', val: 13 },
  { label: 'Balanced', val: 15 },
  { label: 'Relaxed', val: 18 },
];

const WIDTH_PRESETS = [
  { label: 'Focused', val: '820px' },
  { label: 'Balanced', val: '1040px' },
  { label: 'Default', val: '' },
  { label: 'Full', val: '100%' },
];

function hexRelativeLuminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  const chan = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * chan[0] + 0.7152 * chan[1] + 0.0722 * chan[2];
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = hexRelativeLuminance(hexA);
  const l2 = hexRelativeLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function normalizeHex(input: string): string | null {
  let val = input.trim();
  if (!val.startsWith('#')) val = '#' + val;
  return /^#[0-9a-fA-F]{6}$/.test(val) ? val.toUpperCase() : null;
}

export function CustomizeModal({
  open,
  onClose,
  look,
  onChangeLook,
  onResetLook,
}: CustomizeModalProps) {
  const [activeTab, setActiveTab] = useState<CustomizeTab>(() =>
    look.pal === 'custom' ? 'custom' : 'themes'
  );
  const [activeCustomModeTab, setActiveCustomModeTab] = useState<'light' | 'dark'>(
    look.th === 'dark' ? 'dark' : 'light'
  );
  const [themeSaveName, setThemeSaveName] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const customTheme = look.customTheme;
  const currentLight: ThemeColorSet = useMemo(() => {
    if (customTheme?.light) return customTheme.light;
    if (customTheme && hexRelativeLuminance(customTheme.bg) > 0.4) {
      return {
        bg: customTheme.bg,
        card: customTheme.card,
        ink: customTheme.ink,
        accent: customTheme.accent,
        line: customTheme.line,
      };
    }
    return DEFAULT_LIGHT_SET;
  }, [customTheme]);

  const currentDark: ThemeColorSet = useMemo(() => {
    if (customTheme?.dark) return customTheme.dark;
    if (customTheme && hexRelativeLuminance(customTheme.bg) <= 0.4) {
      return {
        bg: customTheme.bg,
        card: customTheme.card,
        ink: customTheme.ink,
        accent: customTheme.accent,
        line: customTheme.line,
      };
    }
    return DEFAULT_DARK_SET;
  }, [customTheme]);

  const currentActiveSet: ThemeColorSet =
    activeCustomModeTab === 'light' ? currentLight : currentDark;

  const ratio = useMemo(
    () => contrastRatio(currentActiveSet.ink, currentActiveSet.card),
    [currentActiveSet.ink, currentActiveSet.card]
  );

  const savedThemes: SavedCustomTheme[] = look.savedThemes || [];
  const activePal = look.pal || '';
  const activeStyle: UiStyleId = look.uiStyle || '';

  const previewIsDark =
    look.th === 'dark' ||
    (look.th === '' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);

  if (!open) return null;

  const updateLook = (patch: Partial<AppearanceSettings>) => {
    onChangeLook({ ...look, ...patch });
  };

  const handleUpdateToken = (key: keyof ThemeColorSet, value: string) => {
    const cleanHex = normalizeHex(value) || value;
    if (activeCustomModeTab === 'light') {
      const nextLight: ThemeColorSet = { ...currentLight, [key]: cleanHex };
      updateLook({
        pal: 'custom',
        customTheme: {
          ...(customTheme || DEFAULT_LIGHT_SET),
          light: nextLight,
          dark: currentDark,
          ...(look.th !== 'dark' ? nextLight : {}),
        },
      });
    } else {
      const nextDark: ThemeColorSet = { ...currentDark, [key]: cleanHex };
      updateLook({
        pal: 'custom',
        customTheme: {
          ...(customTheme || DEFAULT_LIGHT_SET),
          light: currentLight,
          dark: nextDark,
          ...(look.th === 'dark' ? nextDark : {}),
        },
      });
    }
  };

  const handleFixContrast = () => {
    const cardLum = hexRelativeLuminance(currentActiveSet.card);
    handleUpdateToken('ink', cardLum > 0.35 ? '#141B29' : '#F3F6FA');
  };

  const handleAutoGenerateMode = (fromMode: 'light' | 'dark') => {
    if (fromMode === 'light') {
      const newDark: ThemeColorSet = {
        ...DEFAULT_DARK_SET,
        accent: currentLight.accent,
      };
      updateLook({
        pal: 'custom',
        customTheme: {
          ...(customTheme || DEFAULT_LIGHT_SET),
          light: currentLight,
          dark: newDark,
          ...(look.th === 'dark' ? newDark : currentLight),
        },
      });
      setActiveCustomModeTab('dark');
    } else {
      const newLight: ThemeColorSet = {
        ...DEFAULT_LIGHT_SET,
        accent: currentDark.accent,
      };
      updateLook({
        pal: 'custom',
        customTheme: {
          ...(customTheme || DEFAULT_LIGHT_SET),
          light: newLight,
          dark: currentDark,
          ...(look.th === 'dark' ? currentDark : newLight),
        },
      });
      setActiveCustomModeTab('light');
    }
  };

  const applyCustomPreset = (preset: { light: ThemeColorSet; dark: ThemeColorSet }) => {
    const topLevel = look.th === 'dark' ? preset.dark : preset.light;
    updateLook({
      pal: 'custom',
      customTheme: {
        ...topLevel,
        light: preset.light,
        dark: preset.dark,
      },
    });
  };

  const handleSaveCustomTheme = () => {
    const cleanName = themeSaveName.trim() || `Custom ${savedThemes.length + 1}`;
    const newEntry: SavedCustomTheme = {
      id: `thm_${Date.now().toString(36)}`,
      name: cleanName,
      tokens: {
        ...(look.th === 'dark' ? currentDark : currentLight),
        light: currentLight,
        dark: currentDark,
      },
    };
    updateLook({
      pal: 'custom',
      customTheme: newEntry.tokens,
      savedThemes: [newEntry, ...savedThemes].slice(0, 12),
    });
    setThemeSaveName('');
  };

  const handleDeleteSavedTheme = (id: string) => {
    updateLook({
      savedThemes: savedThemes.filter((t) => t.id !== id),
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 backdrop-blur-xs sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="customize-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sd-card flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden">
        {/* Clean Header + 4-Tab Switcher */}
        <div className="border-b border-[var(--line)] px-5 pt-4 pb-3.5">
          <div className="flex items-center justify-between gap-3">
            <h2
              id="customize-modal-title"
              className="font-display text-lg font-bold tracking-tight text-[var(--ink)]"
            >
              Appearance
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close appearance settings"
              className="sd-btn-ghost h-8 w-8 rounded-lg p-0"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="sd-seg" role="tablist" aria-label="Appearance sections">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'styles'}
                aria-pressed={activeTab === 'styles'}
                onClick={() => setActiveTab('styles')}
                className="sd-seg-btn px-3 py-1.5 text-xs"
              >
                <LayoutTemplate className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Styles</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'themes'}
                aria-pressed={activeTab === 'themes'}
                onClick={() => setActiveTab('themes')}
                className="sd-seg-btn px-3 py-1.5 text-xs"
              >
                <Palette className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Themes</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'custom'}
                aria-pressed={activeTab === 'custom'}
                onClick={() => {
                  setActiveTab('custom');
                  if (activePal !== 'custom') {
                    applyCustomPreset({ light: currentLight, dark: currentDark });
                  }
                }}
                className="sd-seg-btn px-3 py-1.5 text-xs"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Custom Colors</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'typography'}
                aria-pressed={activeTab === 'typography'}
                onClick={() => setActiveTab('typography')}
                className="sd-seg-btn px-3 py-1.5 text-xs"
              >
                <Type className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Text &amp; Layout</span>
              </button>
            </div>

            {/* Always-handy Light / Dark / Auto switch */}
            <div className="sd-seg" role="group" aria-label="Color mode">
              {(
                [
                  { val: '', label: 'Auto', Icon: Laptop },
                  { val: 'light', label: 'Light', Icon: Sun },
                  { val: 'dark', label: 'Dark', Icon: Moon },
                ] as const
              ).map(({ val, label, Icon }) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={look.th === val}
                  onClick={() => {
                    updateLook({ th: val });
                    if (val === 'light') setActiveCustomModeTab('light');
                    if (val === 'dark') setActiveCustomModeTab('dark');
                  }}
                  title={`${label} mode`}
                  className="sd-seg-btn px-2.5 py-1 text-xs"
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">{label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {activeTab === 'styles' && (
            <div className="space-y-3.5">
              <p className="text-xs text-[var(--mute)]">
                Switch button style, layout structure, and reading format independently of your color theme.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {UI_STYLES.map((styleOpt) => {
                  const selected = activeStyle === styleOpt.id;
                  return (
                    <button
                      key={styleOpt.previewKey}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => updateLook({ uiStyle: styleOpt.id })}
                      className={`group flex cursor-pointer flex-col gap-2.5 rounded-xl border p-3 text-left transition-all duration-150 ${
                        selected
                          ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))] ring-1 ring-[var(--e3)]/35'
                          : 'border-[var(--line)] bg-[var(--bg)] hover:border-[var(--mute)]'
                      }`}
                    >
                      {/* Live miniature UI wireframe using active theme colors */}
                      <span
                        className="sd-sp"
                        data-sp={styleOpt.previewKey}
                        aria-hidden="true"
                      >
                        <span className="sd-sp-side">
                          <span className="sd-sp-nav sd-sp-nav-on" />
                          <span className="sd-sp-nav" />
                          <span className="sd-sp-nav" />
                        </span>
                        <span className="sd-sp-body">
                          <span className="sd-sp-top">
                            <span className="sd-sp-line" style={{ width: '36%' }} />
                            <span className="sd-sp-line" style={{ width: '16%' }} />
                          </span>
                          <span className="sd-sp-canvas">
                            <span className="sd-sp-card">
                              <span className="sd-sp-lines">
                                <span className="sd-sp-title">Notes</span>
                                <span className="sd-sp-line" />
                              </span>
                              <span className="sd-sp-btns">
                                <span className="sd-sp-btn">Edit</span>
                                <span className="sd-sp-btn sd-sp-btn-pri">Study</span>
                              </span>
                            </span>
                          </span>
                        </span>
                      </span>

                      <span className="flex items-start justify-between gap-2">
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                            <span className="text-sm font-bold text-[var(--ink)]">
                              {styleOpt.label}
                            </span>
                            <span aria-hidden="true" className="text-xs text-[var(--line)]">
                              ·
                            </span>
                            <span className="text-[11px] font-medium text-[var(--mute)]">
                              {styleOpt.traits}
                            </span>
                          </span>
                          <span className="mt-0.5 block text-xs leading-snug text-[var(--mute)]">
                            {styleOpt.desc}
                          </span>
                        </span>
                        {selected && (
                          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--e3)] text-[var(--pri-ink,#fff)]">
                            <Check className="h-3 w-3 stroke-[2.5]" aria-hidden="true" />
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {activeTab === 'themes' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {PALETTES.map((p) => {
                  const selected = activePal === p.id;
                  const swBg = previewIsDark ? p.darkBg : p.lightBg;
                  const swCard = previewIsDark ? p.darkCard : p.lightCard;
                  const swInk = previewIsDark ? p.darkInk : p.lightInk;
                  const swAcc = previewIsDark ? p.darkAccent : p.lightAccent;
                  return (
                    <button
                      key={p.label}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => updateLook({ pal: p.id })}
                      className={`group flex cursor-pointer items-center justify-between gap-3 rounded-xl border p-2.5 text-left transition-all duration-150 hover:-translate-y-px ${
                        selected
                          ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))] shadow-xs'
                          : 'border-[var(--line)] bg-[var(--bg)] hover:border-[var(--mute)]'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        {/* Visual Mini-UI Swatch Card */}
                        <span
                          aria-hidden="true"
                          className="flex h-10 w-12 shrink-0 flex-col justify-between rounded-lg border border-black/15 p-1.5"
                          style={{ backgroundColor: swBg }}
                        >
                          <span
                            className="flex items-center justify-between rounded px-1 py-0.5"
                            style={{ backgroundColor: swCard }}
                          >
                            <span
                              className="h-1 w-4 rounded-full"
                              style={{ backgroundColor: swInk, opacity: 0.7 }}
                            />
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: swAcc }}
                            />
                          </span>
                          <span
                            className="h-1.5 w-7 rounded-full"
                            style={{ backgroundColor: swAcc }}
                          />
                        </span>

                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold text-[var(--ink)]">
                            {p.label}
                          </span>
                          <span className="block truncate text-xs text-[var(--mute)]">
                            {p.desc}
                          </span>
                        </span>
                      </span>

                      {selected && (
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--e3)] text-[var(--pri-ink,#fff)]">
                          <Check className="h-3 w-3 stroke-[2.5]" aria-hidden="true" />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Saved Custom Themes quick strip if any exist */}
              {savedThemes.length > 0 && (
                <div className="space-y-2 border-t border-[var(--line)] pt-3.5">
                  <div className="text-xs font-semibold text-[var(--mute)]">
                    Saved Custom Themes
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {savedThemes.map((saved) => (
                      <button
                        key={saved.id}
                        type="button"
                        onClick={() =>
                          applyCustomPreset({
                            light: saved.tokens.light || saved.tokens,
                            dark: saved.tokens.dark || saved.tokens,
                          })
                        }
                        className="sd-btn px-3 py-1.5 text-xs"
                      >
                        <span
                          className="h-3 w-3 rounded-full border border-black/15"
                          style={{ backgroundColor: saved.tokens.accent }}
                          aria-hidden="true"
                        />
                        <span>{saved.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'custom' && (
            <div className="space-y-4">
              {/* Live Interactive Preview */}
              <div
                className="rounded-xl border p-3.5 transition-colors"
                style={{
                  backgroundColor: currentActiveSet.bg,
                  borderColor: currentActiveSet.line,
                  color: currentActiveSet.ink,
                }}
              >
                <div
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3.5"
                  style={{
                    backgroundColor: currentActiveSet.card,
                    borderColor: currentActiveSet.line,
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-display text-sm font-bold">
                      Study Notes &amp; Active Recall
                    </div>
                    <div className="mt-0.5 text-xs opacity-75">
                      Live preview for {activeCustomModeTab} mode
                    </div>
                  </div>
                  <span
                    className="rounded-lg px-3 py-1.5 text-xs font-semibold"
                    style={{
                      backgroundColor: currentActiveSet.accent,
                      color:
                        hexRelativeLuminance(currentActiveSet.accent) > 0.35
                          ? '#0B111A'
                          : '#FFFFFF',
                    }}
                  >
                    Button
                  </span>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span
                    className={`font-mono-num font-semibold ${
                      ratio >= 4.5 ? 'text-[var(--ok)]' : 'text-[var(--bad)]'
                    }`}
                  >
                    Contrast {ratio.toFixed(1)}:1 ·{' '}
                    {ratio >= 7 ? 'Crisp AAA' : ratio >= 4.5 ? 'Readable AA' : 'Low contrast'}
                  </span>
                  {ratio < 4.5 && (
                    <button
                      type="button"
                      onClick={handleFixContrast}
                      className="sd-btn px-2.5 py-1 text-[11px]"
                    >
                      Auto-fix text contrast
                    </button>
                  )}
                </div>
              </div>

              {/* Light / Dark Variant Switch + Starter Moods */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="sd-seg" role="group" aria-label="Edit custom mode variant">
                  <button
                    type="button"
                    aria-pressed={activeCustomModeTab === 'light'}
                    onClick={() => setActiveCustomModeTab('light')}
                    className="sd-seg-btn px-2.5 py-1 text-xs"
                  >
                    <Sun className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                    <span>Light colors</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={activeCustomModeTab === 'dark'}
                    onClick={() => setActiveCustomModeTab('dark')}
                    className="sd-seg-btn px-2.5 py-1 text-xs"
                  >
                    <Moon className="h-3.5 w-3.5 text-blue-400" aria-hidden="true" />
                    <span>Dark colors</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    handleAutoGenerateMode(activeCustomModeTab === 'dark' ? 'light' : 'dark')
                  }
                  className="sd-btn-soft px-2.5 py-1.5 text-xs"
                >
                  <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {activeCustomModeTab === 'dark' ? 'Match from Light' : 'Match from Dark'}
                  </span>
                </button>
              </div>

              {/* 5 Clean Color Pickers */}
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                {(
                  [
                    { key: 'bg' as const, label: 'Canvas' },
                    { key: 'card' as const, label: 'Cards' },
                    { key: 'ink' as const, label: 'Text' },
                    { key: 'accent' as const, label: 'Accent' },
                    { key: 'line' as const, label: 'Borders' },
                  ] as const
                ).map(({ key, label }) => {
                  const val = currentActiveSet[key] || '#000000';
                  return (
                    <div
                      key={key}
                      className="flex flex-col items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-2.5 text-center"
                    >
                      <div className="relative">
                        <span
                          className="block h-10 w-10 rounded-xl border border-black/15 shadow-xs transition-transform hover:scale-105"
                          style={{ backgroundColor: val }}
                          aria-hidden="true"
                        />
                        <input
                          type="color"
                          value={val}
                          onChange={(e) => handleUpdateToken(key, e.target.value)}
                          aria-label={`Choose ${label} color`}
                          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                        />
                      </div>
                      <div className="w-full space-y-1">
                        <div className="text-xs font-semibold text-[var(--ink)]">{label}</div>
                        <input
                          type="text"
                          value={val}
                          onChange={(e) => handleUpdateToken(key, e.target.value)}
                          aria-label={`${label} hex value`}
                          className="sd-input h-7 px-1 text-center font-mono-num text-[11px] uppercase"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Starter Moods */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs font-medium text-[var(--mute)]">Starters:</span>
                {CUSTOM_STARTER_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => applyCustomPreset(preset)}
                    className="sd-btn px-2.5 py-1 text-xs"
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full border border-black/15"
                      style={{
                        backgroundColor:
                          activeCustomModeTab === 'light'
                            ? preset.light.accent
                            : preset.dark.accent,
                      }}
                      aria-hidden="true"
                    />
                    <span>{preset.label}</span>
                  </button>
                ))}
              </div>

              {/* Save Preset */}
              <div className="flex flex-wrap items-center gap-2 border-t border-[var(--line)] pt-3">
                <input
                  type="text"
                  value={themeSaveName}
                  onChange={(e) => setThemeSaveName(e.target.value)}
                  placeholder="Save custom theme name…"
                  className="sd-input min-w-[180px] flex-1 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={handleSaveCustomTheme}
                  className="sd-btn-pri px-3.5 py-1.5 text-xs"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Save</span>
                </button>
              </div>

              {savedThemes.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {savedThemes.map((saved) => (
                    <div
                      key={saved.id}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--line)] bg-[var(--bg)] py-1 pr-1.5 pl-2.5 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          applyCustomPreset({
                            light: saved.tokens.light || saved.tokens,
                            dark: saved.tokens.dark || saved.tokens,
                          })
                        }
                        className="inline-flex cursor-pointer items-center gap-1.5 font-semibold text-[var(--ink)] hover:text-[var(--e3)]"
                      >
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: saved.tokens.accent }}
                          aria-hidden="true"
                        />
                        <span>{saved.name}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteSavedTheme(saved.id)}
                        aria-label={`Delete ${saved.name}`}
                        className="cursor-pointer rounded p-0.5 text-[var(--mute)] hover:text-[var(--bad)]"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'typography' && (
            <div className="space-y-5">
              {/* Text Size */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ink)]">
                    Text Size
                    {activeStyle === 'big-study' && (
                      <span className="ml-1.5 font-normal text-[var(--mute)]">
                        · +18% from Large Study
                      </span>
                    )}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {SIZE_PRESETS.map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => updateLook({ zm: p.val })}
                        className={`${look.zm === p.val ? 'sd-btn-soft' : 'sd-btn'} px-2 py-0.5 text-[11px]`}
                      >
                        {p.label}
                      </button>
                    ))}
                    <span className="font-mono-num ml-1 text-xs font-bold text-[var(--e3)]">
                      {look.zm}%
                    </span>
                  </div>
                </div>
                <input
                  type="range"
                  min={85}
                  max={150}
                  step={5}
                  value={look.zm}
                  onChange={(e) => updateLook({ zm: Number(e.target.value) })}
                  aria-label="Text size percentage"
                  className="sd-range"
                />
              </div>

              {/* Line Spacing */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ink)]">Line Spacing</span>
                  <div className="flex items-center gap-1.5">
                    {LINE_PRESETS.map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => updateLook({ lh: p.val })}
                        className={`${look.lh === p.val ? 'sd-btn-soft' : 'sd-btn'} px-2 py-0.5 text-[11px]`}
                      >
                        {p.label}
                      </button>
                    ))}
                    <span className="font-mono-num ml-1 text-xs font-bold text-[var(--e3)]">
                      {(look.lh / 10).toFixed(1)}
                    </span>
                  </div>
                </div>
                <input
                  type="range"
                  min={12}
                  max={24}
                  step={1}
                  value={look.lh}
                  onChange={(e) => updateLook({ lh: Number(e.target.value) })}
                  aria-label="Line spacing"
                  className="sd-range"
                />
              </div>

              {/* Reading Width */}
              <div className="space-y-2">
                <span className="block text-xs font-semibold text-[var(--ink)]">
                  Note &amp; Page Width
                </span>
                <div className="sd-seg w-full justify-between" role="group" aria-label="Reading width">
                  {WIDTH_PRESETS.map((w) => (
                    <button
                      key={w.label}
                      type="button"
                      aria-pressed={look.mw === w.val}
                      onClick={() => updateLook({ mw: w.val })}
                      className="sd-seg-btn flex-1 px-2.5 py-1.5 text-xs"
                    >
                      {w.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Font Visual Picker */}
              <div className="space-y-2">
                <span className="block text-xs font-semibold text-[var(--ink)]">
                  Reading Font
                </span>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {FONT_OPTIONS.map((f) => {
                    const selected = look.ff === f.value;
                    return (
                      <button
                        key={f.label}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => updateLook({ ff: f.value })}
                        className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition-all duration-150 ${
                          selected
                            ? 'border-[var(--e3)] bg-[color-mix(in_srgb,var(--e3)_8%,var(--card))]'
                            : 'border-[var(--line)] bg-[var(--bg)] hover:border-[var(--mute)]'
                        }`}
                        style={f.value ? { fontFamily: f.value } : undefined}
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold text-[var(--ink)]">
                            {f.label}
                          </span>
                          <span className="block truncate text-[11px] text-[var(--mute)]">
                            {f.tag}
                          </span>
                        </span>
                        {selected && (
                          <Check className="h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Clean Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-[var(--line)] px-5 py-3.5">
          <button
            type="button"
            onClick={onResetLook}
            className="sd-btn-ghost px-3 py-1.5 text-xs"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Reset defaults</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="sd-btn-pri px-5 py-2 text-xs sm:text-sm"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
