import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Crown,
  Eye,
  Flame,
  Heart,
  LogOut,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Shield,
  Skull,
  Sparkles,
  Swords,
  Trophy,
  Users,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import {
  AdaptiveOutcomeDelta,
  AdaptiveStage,
  extractKeyPhraseChallenge,
  getAdaptiveStageLabel,
  KeyPhraseChallenge,
  normalizeAdaptiveQuestion,
  QuizAnswerMode,
  rankCardsByAdaptivePriority,
  resolveCardGlobalStage,
} from '../lib/adaptivePractice';
import {
  BRAWL_DIFFICULTIES,
  computeBrawlScale,
  normalizeBrawlDifficulty,
} from '../lib/brawlDifficulty';
import { renderRichInline } from '../lib/inlineRichText';
import { cryptoShuffle, shuffleMcqChoices } from '../lib/quizMcq';
import {
  getLoadedMonsterAssetPack,
  LoadedMonsterAssetPack,
  loadMonsterAssetPack,
  MONSTER_ARCHETYPES,
  MonsterArchetypeId,
} from '../lib/monsterAssets';
import {
  BrawlCoopActionPacket,
  BrawlDamageEvent,
  BrawlDifficulty,
  BrawlHeroPacket,
  BrawlPlayMode,
  BrawlWorldSnapshot,
  QuizBrawlQuestion,
  QuizBrawlStats,
  QuizQuestionFormat,
  QuizRoomState,
  StudyFlashcard,
} from '../types';

export interface BrawlAnswerFeedback {
  correct: boolean;
  officialAnswer: string;
  pointsAwarded: number;
  streak: number;
  masteryDelta?: AdaptiveOutcomeDelta;
}

export interface BrawlCoopChannel {
  isRealtimeServer: boolean;
  sendWorld: (world: BrawlWorldSnapshot) => void;
  sendHero: (hero: BrawlHeroPacket) => void;
  sendAction: (action: BrawlCoopActionPacket) => void;
  subscribe: (handlers: {
    onWorld?: (world: BrawlWorldSnapshot) => void;
    onHero?: (hero: BrawlHeroPacket) => void;
    onAction?: (action: BrawlCoopActionPacket) => void;
  }) => () => void;
}

interface MonsterBrawlArenaProps {
  isActiveTab?: boolean;
  room: QuizRoomState;
  playerId: string | null;
  isHost: boolean;
  muted: boolean;
  coopChannel?: BrawlCoopChannel;
  subjectName?: string;
  flashcards?: StudyFlashcard[];
  onToggleMute: () => void;
  onReportProgress: (stats: QuizBrawlStats) => void;
  onSubmitBrawlAnswer: (
    question: QuizBrawlQuestion,
    answer: string,
    opts?: {
      answerMode?: QuizAnswerMode;
      blankParts?: string[];
      stageTested?: AdaptiveStage;
      elapsedMs?: number;
    }
  ) => Promise<BrawlAnswerFeedback>;
  onFinishMatch: () => void;
  onLeaveRoom: () => void;
}

type BrawlOverlayState =
  | 'STARTER_PICK'
  | 'PLAYING'
  | 'LEVEL_UP_QUIZ'
  | 'LEVEL_UP'
  | 'TEAM_WAIT'
  | 'REVIVE_QUIZ'
  | 'VICTORY'
  | 'GAME_OVER';

export const DASH_COOLDOWN_SEC = 2.4;

export type AbilityId =
  | 'slash'
  | 'bolt'
  | 'orbit'
  | 'lightning'
  | 'nova'
  | 'shuriken'
  | 'poison'
  | 'laser'
  | 'hammer'
  | 'drones'
  | 'magnet'
  | 'harpoon'
  | 'chrono'
  | 'decoy'
  | 'prism'
  | 'sawblade'
  | 'pyrojet';

export type AbilityRole = 'single' | 'aoe' | 'utility';
export type AbilityAimType = 'cursor' | 'movement' | 'auto' | 'utility';

export interface AbilityPerk {
  title: string;
  desc: string;
  isEvolution?: boolean;
}

export interface AbilityDef {
  id: AbilityId;
  name: string;
  role: AbilityRole;
  aimType: AbilityAimType;
  tagline: string;
  color: string;
  accentBg: string;
  icon:
    | 'sword'
    | 'bolt'
    | 'orbit'
    | 'lightning'
    | 'nova'
    | 'shuriken'
    | 'poison'
    | 'laser'
    | 'hammer'
    | 'drones'
    | 'magnet'
    | 'harpoon'
    | 'chrono'
    | 'decoy'
    | 'prism'
    | 'sawblade'
    | 'pyrojet';
  maxLevel: number;
  perks: Record<number, AbilityPerk>;
}

export const ABILITY_CATALOG: Record<AbilityId, AbilityDef> = {
  slash: {
    id: 'slash',
    name: 'Emerald Crescent',
    role: 'aoe',
    aimType: 'movement',
    tagline: 'Wide, fast blade arc that cleaves swarms in the direction you move.',
    color: '#10b981',
    accentBg: 'rgba(16, 185, 129, 0.16)',
    icon: 'sword',
    maxLevel: 6,
    perks: {
      1: {
        title: 'Crescent Edge',
        desc: 'Wide frontal blade arc cleaves all monsters in your movement direction.',
      },
      2: {
        title: 'Blade Parry & Backswing',
        desc: '240° whirlwind sweep that also parries & destroys incoming enemy projectiles in arc!',
      },
      3: {
        title: 'Bleed Laceration',
        desc: 'Slashed monsters suffer Deep Bleed, taking rapid damage over 2.5s.',
      },
      4: {
        title: 'Gale Wave',
        desc: 'Each slash releases a flying wind blade that tears forward through lines of monsters!',
      },
      5: {
        title: 'Executioner Blade',
        desc: '+45% critical strike chance; instantly executes non-boss monsters below 25% HP!',
      },
      6: {
        title: 'Blade Storm Cataclysm',
        desc: '★ MAX EVOLUTION: Dual spinning crescent cyclones with vacuum pull & bullet-reflecting counter-bolts!',
        isEvolution: true,
      },
    },
  },
  bolt: {
    id: 'bolt',
    name: 'Arcane Barrage',
    role: 'single',
    aimType: 'auto',
    tagline: 'Auto-homing astral bolts with reliable damage for effortless tracking.',
    color: '#38bdf8',
    accentBg: 'rgba(56, 189, 248, 0.16)',
    icon: 'bolt',
    maxLevel: 6,
    perks: {
      1: {
        title: 'Astral Missile',
        desc: 'Fires homing astral bolts that track the nearest monster.',
      },
      2: {
        title: 'Twin Volley',
        desc: 'Fires 2 simultaneous homing missiles per barrage.',
      },
      3: {
        title: 'Arcane Detonation',
        desc: 'Bolts detonate in a 60px magic splash on impact, damaging clusters.',
      },
      4: {
        title: 'Seeking Swarm',
        desc: 'Fires 3 hyper-maneuverable bolts with +60% tracking agility and velocity.',
      },
      5: {
        title: 'Arcane Siphon',
        desc: 'Bolt kills trigger +12% haste rush (and restore 1 HP outside Impossible mode).',
      },
      6: {
        title: 'Astral Supercluster',
        desc: '★ MAX EVOLUTION: Fires 4 starbolts that burst into ricocheting cluster shards!',
        isEvolution: true,
      },
    },
  },
  orbit: {
    id: 'orbit',
    name: 'Frost Orbitals',
    role: 'aoe',
    aimType: 'auto',
    tagline: 'Spinning ice crystals that chill crowds, repel rushers & shatter bullets.',
    color: '#818cf8',
    accentBg: 'rgba(129, 140, 248, 0.16)',
    icon: 'orbit',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Ice Shards',
        desc: '2 spinning ice crystals continuously rotate and knock back encroaching foes.',
      },
      2: {
        title: 'Frostbite Brittle',
        desc: 'Chills monsters (-45% speed for 3s) and makes chilled foes take +18% shatter damage!',
      },
      3: {
        title: 'Glacial Bullet-Shield',
        desc: 'Adds a 3rd crystal (+20% orbit) and crystals shatter incoming enemy bullets on contact!',
      },
      4: {
        title: 'Blizzard Pulse',
        desc: 'Every 4 seconds, crystals emit an icy pulse freezing adjacent hordes.',
      },
      5: {
        title: 'Glacial Fortress',
        desc: '★ MAX EVOLUTION: 5 spiked glacier shields that launch piercing icicles upon contact!',
        isEvolution: true,
      },
    },
  },
  lightning: {
    id: 'lightning',
    name: 'Storm Chain',
    role: 'aoe',
    aimType: 'auto',
    tagline: 'Auto-arcing chain lightning that shocks and stuns nearby packs.',
    color: '#facc15',
    accentBg: 'rgba(250, 204, 21, 0.16)',
    icon: 'lightning',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Static Arc',
        desc: 'Calls down lightning that chains between 2 nearby monsters.',
      },
      2: {
        title: 'Conductive Overload',
        desc: 'Chains jump to 3 targets, paralyze 0.4s, and deal +25% overload damage to chilled/poisoned foes!',
      },
      3: {
        title: 'Electrified Ground',
        desc: 'Strikes leave crackling static pools that continuously shock walking monsters.',
      },
      4: {
        title: 'Thunderclap Smite',
        desc: 'Calls down an overhead thunderbolt that stuns surrounding foes in an 85px radius.',
      },
      5: {
        title: 'Wrath of the Tempest',
        desc: '★ MAX EVOLUTION: Chains up to 6 targets with conductive electricity leaping non-stop!',
        isEvolution: true,
      },
    },
  },
  nova: {
    id: 'nova',
    name: 'Meteor Nova',
    role: 'aoe',
    aimType: 'auto',
    tagline: 'Radial shockwave blast around you that clears space and ignites crowds.',
    color: '#fb7185',
    accentBg: 'rgba(251, 113, 133, 0.16)',
    icon: 'nova',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Flame Shockwave',
        desc: 'Emits a fiery blast around you that ignites monsters with Burn damage.',
      },
      2: {
        title: 'Scorched Earth',
        desc: 'Leaves a burning pool of molten ground that ignites monsters walking through.',
      },
      3: {
        title: 'Combustion Chain',
        desc: '2x knockback impulse; ignited monsters erupt in a 55px ember blast upon death!',
      },
      4: {
        title: 'Echo Aftershock',
        desc: 'Unleashes a rapid secondary aftershock ring 0.3s after the main blast.',
      },
      5: {
        title: 'Supernova Inferno',
        desc: '★ MAX EVOLUTION: Giant thermonuclear blast that vaporizes enemy bullets and scorches the screen!',
        isEvolution: true,
      },
    },
  },
  shuriken: {
    id: 'shuriken',
    name: 'Shadow Shuriken',
    role: 'aoe',
    aimType: 'cursor',
    tagline: 'High-damage piercing boomerang ninja stars thrown toward your cursor.',
    color: '#c084fc',
    accentBg: 'rgba(192, 132, 252, 0.16)',
    icon: 'shuriken',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Phantom Star',
        desc: 'Rapidly hurls high-velocity piercing steel shurikens toward your cursor.',
      },
      2: {
        title: 'Boomerang Twin',
        desc: 'Hurls 2 shurikens that curve back like boomerangs, slicing foes a second time!',
      },
      3: {
        title: 'Wall Ricochet',
        desc: 'Shurikens bounce off arena walls and pillars with +35% velocity!',
      },
      4: {
        title: 'Shadow Mark',
        desc: 'Pierced monsters are marked, causing all attacks against them to critical hit.',
      },
      5: {
        title: 'Eclipse Storm',
        desc: '★ MAX EVOLUTION: Rapidly unleashes a 360° ring of 8 bouncing boomerang blades!',
        isEvolution: true,
      },
    },
  },
  poison: {
    id: 'poison',
    name: 'Venom Spore',
    role: 'aoe',
    aimType: 'auto',
    tagline: 'Lobs toxic spore pods toward nearby monster clusters that burst into corrosive acid.',
    color: '#22c55e',
    accentBg: 'rgba(34, 197, 94, 0.16)',
    icon: 'poison',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Spore Pods',
        desc: 'Auto-targets toxic spore pods toward nearby enemies that burst into lingering acid pools.',
      },
      2: {
        title: 'Corrosive Acid',
        desc: 'Enemies inside poison clouds take +22% increased damage from ALL your weapons.',
      },
      3: {
        title: 'Plague Spreader',
        desc: 'Monsters that die while inside poison explode into fresh poisonous clouds!',
      },
      4: {
        title: 'Paralyzing Neurotoxin',
        desc: 'Poison clouds cripple enemy movement speed by 55%.',
      },
      5: {
        title: 'Biohazard Pandemic',
        desc: '★ MAX EVOLUTION: Giant toxic vortexes that pull surrounding monsters inward into acid!',
        isEvolution: true,
      },
    },
  },
  laser: {
    id: 'laser',
    name: 'Solar Beam',
    role: 'single',
    aimType: 'cursor',
    tagline: 'High-penetration thermal ray aimed at your cursor to melt Tanks & Bosses.',
    color: '#f97316',
    accentBg: 'rgba(249, 115, 22, 0.16)',
    icon: 'laser',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Radiant Beam',
        desc: 'Focused thermal laser beam sweeps across enemies toward your cursor.',
      },
      2: {
        title: 'Pillar Refraction',
        desc: 'Doubles beam width and splits into 2 angled bounce rays when hitting stone pillars!',
      },
      3: {
        title: 'Solar Burn',
        desc: 'Laser ignites targets, burning them for continuous fire damage.',
      },
      4: {
        title: 'Twin Prism',
        desc: 'Fires twin sweeping radiant beams in a scissors pattern.',
      },
      5: {
        title: 'Orbital Death Ray',
        desc: '★ MAX EVOLUTION: Rotating quad cross-laser incinerates waves in every direction!',
        isEvolution: true,
      },
    },
  },
  hammer: {
    id: 'hammer',
    name: 'Thunder Hammer',
    role: 'aoe',
    aimType: 'movement',
    tagline: 'Directional ground slam unleashed forward in the direction you move.',
    color: '#eab308',
    accentBg: 'rgba(234, 179, 8, 0.16)',
    icon: 'hammer',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Earth Tremor',
        desc: 'Slams the ground ahead in your movement direction creating a heavy shockwave crater.',
      },
      2: {
        title: 'Seismic Fissures',
        desc: 'Cracks shoot forward from the crater, damaging enemies in straight lines.',
      },
      3: {
        title: 'Concussive Quake',
        desc: 'Center crater stuns all monsters hit for 1.2 seconds.',
      },
      4: {
        title: 'Titan Shrapnel',
        desc: 'Crater erupts rock debris that shoot outward as piercing projectiles.',
      },
      5: {
        title: 'Cataclysmic Earthquake',
        desc: '★ MAX EVOLUTION: Massive 540px tectonic slam stuns swarms and clears nearby enemy bullets!',
        isEvolution: true,
      },
    },
  },
  drones: {
    id: 'drones',
    name: 'Sentinel Drones',
    role: 'single',
    aimType: 'auto',
    tagline: 'Auto-targeting support drones that chip Elites & intercept bullets.',
    color: '#06b6d4',
    accentBg: 'rgba(6, 182, 212, 0.16)',
    icon: 'drones',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Guardian Wisp',
        desc: 'A floating combat drone circles you and fires pulse lasers at nearest foes.',
      },
      2: {
        title: 'Hunter Protocol',
        desc: 'Summons a 2nd drone that specifically hunts ranged Drakes and Elites!',
      },
      3: {
        title: 'Plasma Rapid-Fire',
        desc: 'Drones fire rapid plasma bursts with increased velocity.',
      },
      4: {
        title: 'Interceptor Shield',
        desc: 'Drones intercept and disintegrate incoming monster projectiles!',
      },
      5: {
        title: 'Overclocked Armada',
        desc: '★ MAX EVOLUTION: 3 battle drones with laser gatlings and homing micro-rockets!',
        isEvolution: true,
      },
    },
  },
  magnet: {
    id: 'magnet',
    name: 'Crystal Haste',
    role: 'utility',
    aimType: 'utility',
    tagline: '+15% move speed, wider XP magnet & +20 Max HP (heals outside Impossible).',
    color: '#a855f7',
    accentBg: 'rgba(168, 85, 247, 0.16)',
    icon: 'magnet',
    maxLevel: 6,
    perks: {
      1: {
        title: 'Magnetism & Vitality',
        desc: '+15% move speed, +42 XP pickup radius, +20 Max HP (heals now).',
      },
      2: {
        title: 'Magnetic Surge',
        desc: 'Every 14s, automatically pulls all crystals across the entire arena directly to you!',
      },
      3: {
        title: 'Adrenaline Burst',
        desc: 'Taking damage grants +40% speed and 1.5s invulnerability.',
      },
      4: {
        title: 'Life Harvest',
        desc: 'Collecting XP crystals restores 1 HP (or +20% XP Surge in Impossible mode)!',
      },
      5: {
        title: 'Aegis Barrier',
        desc: 'Passive holy barrier completely absorbs 1 hit every 10 seconds.',
      },
      6: {
        title: 'Transcendent Dynamo',
        desc: '★ MAX EVOLUTION: +35% move speed; crystal pickups trigger electric shockwaves damaging nearby monsters!',
        isEvolution: true,
      },
    },
  },
  harpoon: {
    id: 'harpoon',
    name: 'Kinetic Harpoon',
    role: 'single',
    aimType: 'cursor',
    tagline: 'Skill-shot armor-piercing spear aimed at your cursor to stun & burst Bosses.',
    color: '#f59e0b',
    accentBg: 'rgba(245, 158, 11, 0.16)',
    icon: 'sword',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Steel Shock-Pike',
        desc: 'Fires a heavy spear toward your cursor that pierces, stuns & crushes armored foes.',
      },
      2: {
        title: 'Gravity Tether Slam',
        desc: 'Slams and pulls nearby monsters into the impaled target like bowling pins—never pulling foes toward you!',
      },
      3: {
        title: 'Dual Harpoons',
        desc: 'Fires two spread harpoon tethers with +1 pierce.',
      },
      4: {
        title: 'Executioner Clamp',
        desc: 'Instantly executes any impaled non-boss monster below 25% HP with a crushing smash!',
      },
      5: {
        title: 'Colossus Winch',
        desc: '★ MAX EVOLUTION: Quad hydraulic harpoons stun & slam foes away with a massive sonic boom!',
        isEvolution: true,
      },
    },
  },
  chrono: {
    id: 'chrono',
    name: 'Chrono Needle',
    role: 'single',
    aimType: 'cursor',
    tagline: 'Cursor-aimed high-burst lancets that detonate 3-stack Time Dilation on Elites.',
    color: '#818cf8',
    accentBg: 'rgba(129, 140, 248, 0.16)',
    icon: 'bolt',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Temporal Lancet',
        desc: 'Fires piercing needles toward your cursor; 3 hits trigger a Temporal Delay burst!',
      },
      2: {
        title: 'Twin Stasis Salvo',
        desc: 'Fires 2 needles per volley; hits slow enemy movement by 32%.',
      },
      3: {
        title: 'Time Dilation',
        desc: '3-stack Temporal Detonation freezes the target in stasis (0.55s stun)!',
      },
      4: {
        title: 'Paradox Burst',
        desc: 'Temporal Detonations deal +45% bonus critical damage and pierce 3 foes.',
      },
      5: {
        title: 'Continuum Singularity',
        desc: '★ MAX EVOLUTION: 3 tachyon needles trigger AoE time-rewind shockwaves knocking back foes!',
        isEvolution: true,
      },
    },
  },
  decoy: {
    id: 'decoy',
    name: 'Mirage Decoy',
    role: 'utility',
    aimType: 'utility',
    tagline: 'Holographic decoy that draws aggro away and reflects enemy bullets.',
    color: '#ec4899',
    accentBg: 'rgba(236, 72, 153, 0.16)',
    icon: 'drones',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Holo-Decoy',
        desc: 'Leaves a holographic clone that taunts nearby monsters away and zaps attackers on expire.',
      },
      2: {
        title: 'Reflective Holo-Shield',
        desc: 'Decoy fires spectral darts AND reflects incoming enemy projectiles back at foes!',
      },
      3: {
        title: 'Dynamic Evasion',
        desc: 'Dashing instantly summons an emergency decoy at your takeoff position.',
      },
      4: {
        title: 'Flashbang Matrix',
        desc: 'When the decoy expires or is destroyed, it emits a blinding flash stunning monsters for 1.8s.',
      },
      5: {
        title: 'Quantum Twin',
        desc: '★ MAX EVOLUTION: Armed doppelganger fires triple-volleys before exploding into a supernova!',
        isEvolution: true,
      },
    },
  },
  prism: {
    id: 'prism',
    name: 'Prism Refractor',
    role: 'aoe',
    aimType: 'auto',
    tagline: 'Orbiting prism lattice sweeping crowds with Ruby, Sapphire & Emerald rays.',
    color: '#14b8a6',
    accentBg: 'rgba(20, 184, 166, 0.16)',
    icon: 'laser',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Prismatic Spectrum',
        desc: '2 orbiting prisms shoot cycling Ruby (Burn), Sapphire (Chill), and Emerald (XP) beams!',
      },
      2: {
        title: 'Tri-Prism Lattice',
        desc: 'Adds a 3rd prism forming a lethal geometric laser triangle.',
      },
      3: {
        title: 'Refraction Splinter',
        desc: 'Each vertex splits beams into 2 outward refracted rays slicing across crowds.',
      },
      4: {
        title: 'Resonant Heat',
        desc: 'Beams deal +35% resonant crit damage and mark foes for bonus crystal drops.',
      },
      5: {
        title: 'Kaleido-Cataclysm',
        desc: '★ MAX EVOLUTION: 5 high-speed prisms weaving a full star laser web!',
        isEvolution: true,
      },
    },
  },
  sawblade: {
    id: 'sawblade',
    name: 'Drift Ripper',
    role: 'aoe',
    aimType: 'movement',
    tagline: 'Heavy rebounding buzzsaws launched along your stride—shreds front & rear while kiting.',
    color: '#06b6d4',
    accentBg: 'rgba(6, 182, 212, 0.16)',
    icon: 'sawblade',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Drift Blades',
        desc: 'Launches a heavy spinning buzzsaw along your move direction that rebounds off walls and grinds through swarms repeatedly.',
      },
      2: {
        title: 'Slipstream Twin',
        desc: 'Fires 1 surging saw forward and 1 back-drifting saw behind you to shred pursuers while kiting.',
      },
      3: {
        title: 'Serrated Shredder',
        desc: 'Sawblades slice & destroy incoming enemy bullets and inflict Deep Bleed (+45% DMG over 3s).',
      },
      4: {
        title: 'Tri-Turbine Rush',
        desc: 'Launches 3 high-velocity forward saws (+35% speed, +25% size) plus 1 rear sweeper.',
      },
      5: {
        title: 'Apex Maelstrom',
        desc: '★ MAX EVOLUTION: 5 rebounding turbine saws (3 forward + 2 angled rear) that shred bullets and rapidly saw through bosses!',
        isEvolution: true,
      },
    },
  },
  pyrojet: {
    id: 'pyrojet',
    name: 'Blaze Surge',
    role: 'single',
    aimType: 'movement',
    tagline: 'Smart-snapping dragonfire lances along your stride with scorch wakes and combustion bursts.',
    color: '#f97316',
    accentBg: 'rgba(249, 115, 22, 0.16)',
    icon: 'pyrojet',
    maxLevel: 5,
    perks: {
      1: {
        title: 'Dragonfire Lance',
        desc: 'Blasts a searing single-target lance along your move path (auto-snaps ±28° to foes), crushing elites & bosses with heavy Ignite.',
      },
      2: {
        title: 'Thermal Wake',
        desc: 'Leaves burning scorch pools along the lance path that slow and roast enemies crossing your trail.',
      },
      3: {
        title: 'Twin Surge & Exhaust',
        desc: 'Fires dual parallel forward lances (+30% DMG) plus a fiery rear exhaust jet behind you when moving.',
      },
      4: {
        title: 'Combustion Burst',
        desc: 'Striking an already-burning enemy detonates them in a fiery blast dealing heavy AoE damage and brief stagger.',
      },
      5: {
        title: 'Infernal Overdrive',
        desc: '★ MAX EVOLUTION: 4 roaring meteor-lances (twin forward + twin rear wake) that shatter enemy armor (+35% DMG taken)!',
        isEvolution: true,
      },
    },
  },
};

export interface WeaponSynergyDef {
  id: string;
  name: string;
  pair: [AbilityId, AbilityId];
  desc: string;
  color: string;
}

export const WEAPON_SYNERGIES: WeaponSynergyDef[] = [
  {
    id: 'superconductor',
    name: 'Superconductor',
    pair: ['orbit', 'lightning'],
    desc: 'Storm Chain deals +45% shock damage to chilled foes, arcs +2 extra targets & freezes!',
    color: '#38bdf8',
  },
  {
    id: 'biothermic',
    name: 'Bio-Thermic Detonation',
    pair: ['poison', 'nova'],
    desc: 'Meteor Nova detonates overlapping Venom pools into massive emerald plasma blasts!',
    color: '#34d399',
  },
  {
    id: 'phantom_whirlwind',
    name: 'Phantom Whirlwind',
    pair: ['slash', 'shuriken'],
    desc: 'Every Emerald Crescent slash fires 3 Shadow Shurikens that mark foes for crits!',
    color: '#c084fc',
  },
  {
    id: 'tachyon_lattice',
    name: 'Tachyon Singularity',
    pair: ['chrono', 'prism'],
    desc: 'Prism beams apply Temporal stacks and accelerate Chrono Needle fire rate by +30%!',
    color: '#818cf8',
  },
  {
    id: 'iron_fortress',
    name: 'Colossus Breaker',
    pair: ['hammer', 'harpoon'],
    desc: 'Kinetic Harpoon shatters enemy armor (+35% damage taken) & triggers Thunder Hammer stun slams!',
    color: '#fbbf24',
  },
  {
    id: 'orbital_armada',
    name: 'Solar Armada',
    pair: ['drones', 'laser'],
    desc: 'Sentinel Drones fire piercing Solar Beams at Elites/Bosses & ignite targets for +35% burn!',
    color: '#fb923c',
  },
  {
    id: 'railgun_storm',
    name: 'Astral Rail-Storm',
    pair: ['bolt', 'lightning'],
    desc: 'Arcane Barrage impacts unleash chain lightning arcs across 2 nearby monsters!',
    color: '#fde047',
  },
  {
    id: 'executioner_tether',
    name: "Executioner's Grasp",
    pair: ['harpoon', 'slash'],
    desc: 'Harpooned foes take +50% crit damage from Emerald Crescent & trigger Gale shockwaves!',
    color: '#10b981',
  },
  {
    id: 'phantom_overload',
    name: 'Mirage Arsenal',
    pair: ['decoy', 'drones'],
    desc: 'Mirage Decoys fire twin Sentinel Drone plasma bursts targeting nearby Elites & Drakes!',
    color: '#f472b6',
  },
];

export function getActiveSynergies(abilities: Record<AbilityId, number>): WeaponSynergyDef[] {
  return WEAPON_SYNERGIES.filter(
    (syn) => (abilities[syn.pair[0]] || 0) >= 2 && (abilities[syn.pair[1]] || 0) >= 2
  );
}

export function getMoveWeaponDashMult(difficulty: BrawlDifficulty): number {
  return difficulty === 'easy' || difficulty === 'medium' ? 3 : 2;
}

export type TradeoffUpgradeId =
  | 'heavy_ordnance'
  | 'scatter_volley'
  | 'boss_assassin'
  | 'kinetic_momentum'
  | 'overclock_core'
  | 'glass_berserker';

export type WildcardUpgradeId =
  | 'chaos_roulette'
  | 'kinetic_aftershock'
  | 'arcane_echo'
  | 'entropy_storm'
  | 'quantum_flux'
  | 'temporal_dilation'
  | 'gravity_singularity'
  | 'spectral_mirror'
  | 'hyper_drive'
  | 'prismatic_chain'
  | 'loot_goblin_frenzy'
  | 'supernova_resonance'
  | 'orbital_satellite_swarm'
  | 'vampiric_blood_ritual';

export interface TradeoffUpgradeDef {
  id: TradeoffUpgradeId;
  name: string;
  roleTag: 'Single-Target' | 'Crowd Control' | 'Hybrid';
  upside: string;
  drawback: string;
  color: string;
}

export interface WildcardUpgradeDef {
  id: WildcardUpgradeId;
  name: string;
  chaosDesc: string;
  flair: string;
  color: string;
}

export const TRADEOFF_UPGRADES: Record<TradeoffUpgradeId, TradeoffUpgradeDef> = {
  heavy_ordnance: {
    id: 'heavy_ordnance',
    name: 'Heavy Ordnance',
    roleTag: 'Hybrid',
    upside: '+45% All Weapon Damage',
    drawback: '-13% Move Speed',
    color: '#f59e0b',
  },
  scatter_volley: {
    id: 'scatter_volley',
    name: 'Scatter Volley',
    roleTag: 'Crowd Control',
    upside: '+2 Extra Projectiles & +10% Fire Rate',
    drawback: '-18% Weapon Damage & +24% Spread',
    color: '#38bdf8',
  },
  boss_assassin: {
    id: 'boss_assassin',
    name: 'Titan Hunter Lens',
    roleTag: 'Single-Target',
    upside: '+65% Damage vs Bosses/Elites/Tanks & +14% Crit',
    drawback: '-28% AoE & Splash Radius',
    color: '#f43f5e',
  },
  kinetic_momentum: {
    id: 'kinetic_momentum',
    name: 'Kinetic Momentum',
    roleTag: 'Hybrid',
    upside: 'Moving charges up to +42% Attack Speed & +18% Crit',
    drawback: 'Standing still deals -30% Damage & -15% Fire Rate',
    color: '#22c55e',
  },
  overclock_core: {
    id: 'overclock_core',
    name: 'Overclocked Reactor',
    roleTag: 'Hybrid',
    upside: '+34% Attack Speed & +10% Move Speed',
    drawback: '-30 Max HP',
    color: '#eab308',
  },
  glass_berserker: {
    id: 'glass_berserker',
    name: 'Bloodlust Edge',
    roleTag: 'Single-Target',
    upside: '+38% Damage & +14% Move Speed',
    drawback: '+25% Damage Taken',
    color: '#fb7185',
  },
};

export const WILDCARD_UPGRADES: Record<WildcardUpgradeId, WildcardUpgradeDef> = {
  chaos_roulette: {
    id: 'chaos_roulette',
    name: 'Chaos Roulette',
    chaosDesc: 'Every 10s rotates a surging Lv.4 bonus weapon you haven’t maxed (+14% Attack Speed)!',
    flair: 'PURE UNPREDICTABILITY',
    color: '#c084fc',
  },
  kinetic_aftershock: {
    id: 'kinetic_aftershock',
    name: 'Kinetic Aftershock',
    chaosDesc:
      '-30% Dash Cooldown & +15% Move Speed! Dashing drops 3 Cryo-Shock Mines that freeze and detonate pursuers!',
    flair: 'CRYOSPRINT MINES',
    color: '#38bdf8',
  },
  arcane_echo: {
    id: 'arcane_echo',
    name: 'Arcane Shockburst',
    chaosDesc:
      '+16% Crit Chance & +12% Attack Speed! Critical hits erupt in a 105px Arcane Shockburst (32 + 4.5/Lv AoE DMG)!',
    flair: 'CRIT CHAIN NOVA',
    color: '#a855f7',
  },
  entropy_storm: {
    id: 'entropy_storm',
    name: 'Entropy Storm',
    chaosDesc:
      'Grants +15% Crit Chance and fires a burst of 3 seeking Entropy Bolts every 1.0s without disrupting your aim!',
    flair: 'SEEKING VOLLEYS',
    color: '#f472b6',
  },
  quantum_flux: {
    id: 'quantum_flux',
    name: 'Quantum Flux',
    chaosDesc: 'Cycles every 8s: Colossus (+45% AoE, +38% DMG, -12% Spd) ↔ Micro (+28% Spd & Fire Rate, +15% Crit, -12% AoE)!',
    flair: 'UNSTABLE REALITY',
    color: '#a78bfa',
  },
  temporal_dilation: {
    id: 'temporal_dilation',
    name: 'Temporal Dilation Field',
    chaosDesc: 'Slows nearby enemies & bullets by 30% (225px), while granting +12% attack & move speed!',
    flair: 'CHRONO FIELD',
    color: '#38bdf8',
  },
  gravity_singularity: {
    id: 'gravity_singularity',
    name: 'Gravity Singularity',
    chaosDesc:
      'Every 11s, deploys a remote black hole onto distant monster packs (safe from pulling foes onto you) that implodes for AoE stun damage!',
    flair: 'REMOTE BLACK HOLE',
    color: '#818cf8',
  },
  spectral_mirror: {
    id: 'spectral_mirror',
    name: 'Spectral Doppelganger',
    chaosDesc: 'Summons 2 translucent clones that mimic every other shot at 40% DMG and fire faster homing darts!',
    flair: 'PHANTOM CLONES',
    color: '#f472b6',
  },
  hyper_drive: {
    id: 'hyper_drive',
    name: 'Hyper-Drive Surge',
    chaosDesc: 'Every 15s, gain 3.5s of Hyper-Drive: infinite dash, 1.65x fire rate, +40% move speed & +20% Crit!',
    flair: 'HYPER-DRIVE SURGE',
    color: '#22c55e',
  },
  prismatic_chain: {
    id: 'prismatic_chain',
    name: 'Prismatic Chain Reaction',
    chaosDesc: 'Every kill forks shocking lightning to 3 nearby foes (30+ DMG) and briefly slows them!',
    flair: 'CHAIN LIGHTNING',
    color: '#facc15',
  },
  loot_goblin_frenzy: {
    id: 'loot_goblin_frenzy',
    name: 'Loot Goblin Frenzy',
    chaosDesc: 'Passively +15% XP & +8% DMG. Every 16s spawns a Golden Goblin whose plunder grants 5s +25% DMG Frenzy!',
    flair: 'GOLDEN PLUNDER',
    color: '#fbbf24',
  },
  supernova_resonance: {
    id: 'supernova_resonance',
    name: 'Supernova Resonance',
    chaosDesc: 'Every 7th kill (or every 6s off a nearby Boss/Elite) triggers a 220px Solar Nova (95 + 9/Lv DMG)!',
    flair: 'SOLAR PULSE',
    color: '#f97316',
  },
  orbital_satellite_swarm: {
    id: 'orbital_satellite_swarm',
    name: 'Orbital Plasma Satellites',
    chaosDesc: '4 armored plasma satellites (22 + 2.6/Lv DMG) slice nearby foes and vaporize enemy bullets!',
    flair: 'DEFENSIVE ORBITALS',
    color: '#3b82f6',
  },
  vampiric_blood_ritual: {
    id: 'vampiric_blood_ritual',
    name: 'Vampiric Blood Surge',
    chaosDesc: 'Slain foes have a 14% chance (35% Elites) to drop Blood Orbs (+3 HP, +6 XP & 2.0s +30% Crit Surge)!',
    flair: 'BLOOD FRENZY',
    color: '#dc2626',
  },
};

export type UpgradeDraftOption =
  | { kind: 'ability'; abilityId: AbilityId }
  | { kind: 'tradeoff'; modId: TradeoffUpgradeId }
  | { kind: 'wildcard'; wildId: WildcardUpgradeId };

const TEAMMATE_PALETTE = [
  { top: '#38bdf8', bottom: '#0284c7', border: '#e0f2fe', shell: '#075985' },
  { top: '#a78bfa', bottom: '#7c3aed', border: '#ede9fe', shell: '#4c1d95' },
  { top: '#fbbf24', bottom: '#d97706', border: '#fef3c7', shell: '#78350f' },
  { top: '#fb7185', bottom: '#e11d48', border: '#ffe4e6', shell: '#881337' },
  { top: '#2dd4bf', bottom: '#0d9488', border: '#ccfbf1', shell: '#134e4a' },
  { top: '#f472b6', bottom: '#db2777', border: '#fce7f3', shell: '#831843' },
];

// Bigger arena map (2240 x 1400, ~2x playable area) with 6 strategic stone pillars
const WORLD_W = 2240;
const WORLD_H = 1400;
const ARENA_MARGIN = 110;
const PILLARS = [
  { x: 560, y: 390, r: 38 },
  { x: 1120, y: 300, r: 36 },
  { x: 1680, y: 390, r: 38 },
  { x: 560, y: 1010, r: 38 },
  { x: 1120, y: 1100, r: 36 },
  { x: 1680, y: 1010, r: 38 },
];

type FinalBossPower =
  | 'meteor_barrage'
  | 'void_vortex'
  | 'bullet_nova'
  | 'blink_dash'
  | 'minion_summon';

interface MonsterEntity {
  uid: number;
  kind: MonsterArchetypeId;
  x: number;
  y: number;
  vx: number;
  vy: number;
  targetX?: number;
  targetY?: number;
  lastSyncAt?: number;
  hp: number;
  maxHp: number;
  speed: number;
  radius: number;
  damage: number;
  xpValue: number;
  flashTimer: number;
  spawnTimer: number;
  facing: 1 | -1;
  phaseOffset: number;
  shootCooldown: number;
  isBoss: boolean;
  isFinalBoss?: boolean;
  isMegaBoss?: boolean;
  finalBossPowers?: FinalBossPower[];
  bossPowerCooldown?: number;
  bossDashTimer?: number;
  bossDashVx?: number;
  bossDashVy?: number;
  isElite?: boolean;
  eliteTrait?: 'berserk' | 'shield' | 'volatile' | 'vortex';
  eliteShield?: number;
  maxEliteShield?: number;
  vortexTimer?: number;
  bleedTimer?: number;
  bleedDmg?: number;
  burnTimer?: number;
  burnDmg?: number;
  inPoisonZone?: boolean;
  poisonDmg?: number;
  slowTimer?: number;
  slowFactor?: number;
  stunTimer?: number;
  marked?: boolean;
  prismHeated?: boolean;
  chronoNeedles?: number;
  yankTimer?: number;
  kbImmunity?: number;
  impDashCooldown?: number;
  flankSign?: number;
  armorBroken?: boolean;
  isLootGoblin?: boolean;
  goblinDropTimer?: number;
  satHitCooldown?: number;
  isOmegaBoss?: boolean;
  lastHitByPlayerId?: string;
}

interface ProjectileEntity {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  damage: number;
  life: number;
  maxLife?: number;
  fromEnemy: boolean;
  color: string;
  homing: boolean;
  kind?:
    | 'bolt'
    | 'shuriken'
    | 'wind_blade'
    | 'drone_laser'
    | 'micro_rocket'
    | 'cluster_shard'
    | 'debris'
    | 'icicle'
    | 'chrono_needle'
    | 'decoy_dart'
    | 'harpoon_spear'
    | 'sawblade'
    | 'pyrojet_lance';
  pierce?: number;
  ricochet?: number;
  hitSource?: 'single' | 'aoe' | 'neutral';
  boomerang?: boolean;
  boomerangTurned?: boolean;
  hitUids?: number[];
  splashRadius?: number;
  bleedOnHit?: boolean;
  spinAngle?: number;
  fromClone?: boolean;
  destroyEnemyBullets?: boolean;
  grindTimer?: number;
  baseDamage?: number;
  bleedDps?: number;
}

interface GroundZoneEntity {
  id: number;
  x: number;
  y: number;
  radius: number;
  life: number;
  maxLife: number;
  color: string;
  kind: 'poison' | 'scorch' | 'static' | 'fissure';
  dps: number;
  tickTimer: number;
  pullsInward?: boolean;
  slowMult?: number;
  implodeDmg?: number;
  detonateOnTouch?: boolean;
}

interface LaserBeamEffect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  life: number;
  maxLife: number;
  width: number;
  color: string;
}

interface HammerSlamEffect {
  x: number;
  y: number;
  radius: number;
  life: number;
  maxLife: number;
}

interface BattlefieldRuneEntity {
  id: number;
  x: number;
  y: number;
  kind: 'overdrive' | 'freeze' | 'magnet' | 'nuke';
  life: number;
  maxLife: number;
}

interface HazardMeteorEntity {
  id: number;
  x: number;
  y: number;
  radius: number;
  timer: number;
  maxTimer: number;
  impacted: boolean;
}

interface HarpoonTetherEffect {
  id: number;
  heroX: number;
  heroY: number;
  targetUid: number;
  targetX: number;
  targetY: number;
  life: number;
  maxLife: number;
  color: string;
}

interface DecoyEntity {
  id: number;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  life: number;
  maxLife: number;
  shootTimer: number;
  isSuper?: boolean;
}

interface PrismEntity {
  id: number;
  orbitAngle: number;
  orbitDist: number;
}

interface ArcaneBarrelEntity {
  id: number;
  x: number;
  y: number;
  hp: number;
  radius: number;
  pulsePhase: number;
}

interface TreasureChestEntity {
  id: number;
  x: number;
  y: number;
  kind: 'boss' | 'field';
  life: number;
  maxLife: number;
}

export function getQuizHealAmount(diff: string): number {
  if (diff === 'impossible') return 0;
  if (diff === 'hard') return 2;
  if (diff === 'medium') return 4;
  return 6; // easy
}

export function getUpgradeHealAmount(_diff: string): number {
  // Health replenish happens specifically when answering a question (+5/+3/+1/0)
  return 0;
}

function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const l2 = (x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1);
  if (l2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * (x2 - x1)), py - (y1 + t * (y2 - y1)));
}

interface SlashArcEffect {
  x: number;
  y: number;
  angle: number;
  radius: number;
  life: number;
  maxLife: number;
  color: string;
}

interface LightningBoltEffect {
  points: Array<{ x: number; y: number }>;
  life: number;
  maxLife: number;
}

interface NovaRingEffect {
  x: number;
  y: number;
  maxRadius: number;
  life: number;
  maxLife: number;
  color: string;
}

interface XpCrystalEntity {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  value: number;
  kind: 'emerald' | 'cyan' | 'gold' | 'heart' | 'blood';
  life: number;
}

interface FloatingDamageText {
  x: number;
  y: number;
  vy: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
  big?: boolean;
}

interface ParticleEffect {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
}

interface AfterImage {
  x: number;
  y: number;
  life: number;
  color?: string;
}

interface RemoteHeroState extends BrawlHeroPacket {
  targetX: number;
  targetY: number;
  targetAimAngle?: number;
  lastSeenAt: number;
  lastPacketAt: number;
  walkPhase: number;
  levelUpFxTimer?: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerpAngle(from: number, to: number, t: number): number {
  let diff = to - from;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return from + diff * t;
}

function xpRequiredForLevel(level: number): number {
  const n = Math.max(0, level - 1);
  return Math.round(75 + n * 62 + Math.pow(n, 2.05) * 26);
}

function teamXpRequiredForLevel(level: number, playerCount: number): number {
  const base = xpRequiredForLevel(level);
  if (playerCount <= 1) return base;
  return Math.round(base * (1 + (playerCount - 1) * 0.42));
}

function colorIndexForId(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return hash % TEAMMATE_PALETTE.length;
}

// Shared reusable SFX engine
class BrawlAudioEngine {
  private ctx: AudioContext | null = null;
  private lastPlayed = new Map<string, number>();

  private ensureContext(): AudioContext | null {
    try {
      if (!this.ctx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  play(
    kind:
      | 'slash'
      | 'hit'
      | 'gem'
      | 'levelup'
      | 'dash'
      | 'hurt'
      | 'boss'
      | 'correct'
      | 'wrong'
      | 'gameover'
      | 'shuriken'
      | 'laser'
      | 'hammer'
      | 'poison'
      | 'evolution'
      | 'harpoon'
      | 'chrono'
      | 'decoy'
      | 'prism'
      | 'sawblade'
      | 'pyrojet'
      | 'rune'
      | 'hazard'
      | 'chest'
      | 'combo'
      | 'victory',
    muted: boolean
  ) {
    if (muted) return;
    const nowMs = performance.now();
    const minGap =
      kind === 'hit' || kind === 'gem'
        ? 55
        : kind === 'slash' || kind === 'shuriken' || kind === 'laser' || kind === 'chrono'
        ? 110
        : 60;
    if (nowMs - (this.lastPlayed.get(kind) || 0) < minGap) return;
    this.lastPlayed.set(kind, nowMs);

    const ctx = this.ensureContext();
    if (!ctx) return;

    const t = ctx.currentTime;
    const tone = (
      freq: number,
      endFreq: number,
      dur: number,
      offset = 0,
      type: OscillatorType = 'sine',
      vol = 0.05
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t + offset);
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), t + offset + dur);
      gain.gain.setValueAtTime(vol, t + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, t + offset + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t + offset);
      osc.stop(t + offset + dur);
    };

    if (kind === 'slash') {
      tone(340, 150, 0.11, 0, 'triangle', 0.045);
    } else if (kind === 'shuriken') {
      tone(820, 480, 0.08, 0, 'triangle', 0.038);
    } else if (kind === 'laser') {
      tone(640, 320, 0.16, 0, 'sawtooth', 0.04);
    } else if (kind === 'hammer') {
      tone(130, 45, 0.22, 0, 'triangle', 0.07);
      tone(85, 35, 0.28, 0.04, 'square', 0.05);
    } else if (kind === 'poison') {
      tone(230, 390, 0.14, 0, 'sine', 0.04);
    } else if (kind === 'harpoon') {
      tone(480, 180, 0.14, 0, 'sawtooth', 0.055);
      tone(140, 60, 0.18, 0.04, 'triangle', 0.05);
    } else if (kind === 'chrono') {
      tone(980, 1420, 0.09, 0, 'sine', 0.042);
    } else if (kind === 'decoy') {
      tone(380, 720, 0.16, 0, 'triangle', 0.045);
    } else if (kind === 'prism') {
      tone(1040, 880, 0.12, 0, 'sine', 0.045);
    } else if (kind === 'sawblade') {
      tone(340, 680, 0.12, 0, 'sawtooth', 0.045);
    } else if (kind === 'pyrojet') {
      tone(220, 110, 0.18, 0, 'sawtooth', 0.055);
      tone(440, 220, 0.12, 0.04, 'triangle', 0.04);
    } else if (kind === 'rune') {
      tone(523.25, 783.99, 0.16, 0, 'triangle', 0.06);
      tone(1046.5, 1318.5, 0.28, 0.08, 'sine', 0.07);
    } else if (kind === 'hazard') {
      tone(180, 70, 0.35, 0, 'sawtooth', 0.07);
    } else if (kind === 'evolution') {
      tone(523.25, 783.99, 0.18, 0, 'triangle', 0.07);
      tone(783.99, 1046.5, 0.26, 0.12, 'sine', 0.08);
      tone(1046.5, 1318.5, 0.35, 0.24, 'sine', 0.08);
    } else if (kind === 'hit') {
      tone(190, 95, 0.08, 0, 'square', 0.032);
    } else if (kind === 'gem') {
      tone(740, 980, 0.09, 0, 'sine', 0.04);
    } else if (kind === 'dash') {
      tone(460, 860, 0.13, 0, 'sine', 0.04);
    } else if (kind === 'hurt') {
      tone(160, 75, 0.16, 0, 'sawtooth', 0.05);
    } else if (kind === 'boss') {
      tone(140, 220, 0.28, 0, 'sawtooth', 0.06);
      tone(180, 320, 0.32, 0.16, 'triangle', 0.06);
    } else if (kind === 'levelup') {
      tone(523.25, 523.25, 0.12, 0, 'triangle', 0.06);
      tone(659.25, 659.25, 0.12, 0.09, 'triangle', 0.06);
      tone(783.99, 783.99, 0.14, 0.18, 'triangle', 0.06);
      tone(1046.5, 1046.5, 0.24, 0.27, 'sine', 0.07);
    } else if (kind === 'correct') {
      tone(587.33, 587.33, 0.11, 0, 'sine', 0.06);
      tone(880, 880, 0.2, 0.09, 'sine', 0.06);
    } else if (kind === 'wrong') {
      tone(230, 170, 0.18, 0, 'triangle', 0.055);
    } else if (kind === 'gameover') {
      tone(320, 240, 0.18, 0, 'sawtooth', 0.065);
      tone(240, 170, 0.2, 0.16, 'sawtooth', 0.065);
      tone(170, 82, 0.42, 0.34, 'triangle', 0.075);
    } else if (kind === 'chest') {
      tone(587.33, 880, 0.14, 0, 'triangle', 0.06);
      tone(880, 1174.66, 0.22, 0.09, 'sine', 0.07);
    } else if (kind === 'combo') {
      tone(660, 990, 0.12, 0, 'triangle', 0.048);
    } else if (kind === 'victory') {
      tone(523.25, 523.25, 0.14, 0, 'triangle', 0.07);
      tone(659.25, 659.25, 0.14, 0.12, 'triangle', 0.07);
      tone(783.99, 783.99, 0.16, 0.24, 'triangle', 0.075);
      tone(1046.5, 1046.5, 0.45, 0.36, 'sine', 0.085);
    }
  }

  dispose() {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

const WORLD_BG_SCALE = 0.5;

function buildWorldBackdropCanvas(
  mapSource?: HTMLCanvasElement | HTMLImageElement | null
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const w = Math.round(WORLD_W * WORLD_BG_SCALE);
  const h = Math.round(WORLD_H * WORLD_BG_SCALE);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return null;

  ctx.save();
  ctx.scale(WORLD_BG_SCALE, WORLD_BG_SCALE);

  if (mapSource) {
    ctx.drawImage(mapSource, 0, 0, WORLD_W, WORLD_H);
  } else {
    const grad = ctx.createRadialGradient(
      WORLD_W / 2,
      WORLD_H / 2,
      100,
      WORLD_W / 2,
      WORLD_H / 2,
      1150
    );
    grad.addColorStop(0, '#1e3a2f');
    grad.addColorStop(1, '#0b1d17');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);
  }

  // Static arena boundary ring
  ctx.strokeStyle = 'rgba(16, 185, 129, 0.28)';
  ctx.lineWidth = 3;
  ctx.strokeRect(
    ARENA_MARGIN,
    ARENA_MARGIN,
    WORLD_W - ARENA_MARGIN * 2,
    WORLD_H - ARENA_MARGIN * 2
  );

  // Pre-bake 6 static stone pillars + shadows so 60fps loop creates 0 radial gradients
  for (const pil of PILLARS) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.beginPath();
    ctx.ellipse(pil.x + 4, pil.y + 10, pil.r + 6, pil.r * 0.72, 0, 0, Math.PI * 2);
    ctx.fill();

    const pGrad = ctx.createRadialGradient(pil.x - 8, pil.y - 10, 4, pil.x, pil.y, pil.r);
    pGrad.addColorStop(0, '#94a3b8');
    pGrad.addColorStop(0.7, '#475569');
    pGrad.addColorStop(1, '#1e293b');
    ctx.fillStyle = pGrad;
    ctx.beginPath();
    ctx.arc(pil.x, pil.y, pil.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.35)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.restore();
  return canvas;
}

type CrystalSpriteKind = 'emerald' | 'cyan' | 'gold' | 'blood' | 'heart';
let cachedCrystalSprites: Record<CrystalSpriteKind, HTMLCanvasElement> | null = null;

function getCrystalSprites(): Record<CrystalSpriteKind, HTMLCanvasElement> | null {
  if (cachedCrystalSprites) return cachedCrystalSprites;
  if (typeof document === 'undefined') return null;

  const kinds: CrystalSpriteKind[] = ['emerald', 'cyan', 'gold', 'blood', 'heart'];
  const map = {} as Record<CrystalSpriteKind, HTMLCanvasElement>;
  const glowColors: Record<CrystalSpriteKind, string> = {
    emerald: '#34d399',
    cyan: '#22d3ee',
    gold: '#facc15',
    blood: '#ef4444',
    heart: '#fb7185',
  };

  for (const kind of kinds) {
    const c = document.createElement('canvas');
    c.width = 32;
    c.height = 32;
    const g = c.getContext('2d');
    if (g) {
      g.translate(16, 16);
      // Soft halo
      g.globalAlpha = 0.28;
      g.fillStyle = glowColors[kind];
      g.beginPath();
      g.arc(0, 0, 14, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1;

      if (kind === 'blood') {
        g.fillStyle = '#dc2626';
        g.strokeStyle = '#fecaca';
        g.lineWidth = 2;
        g.beginPath();
        g.arc(0, 0, 9, 0, Math.PI * 2);
        g.fill();
        g.stroke();
        g.fillStyle = '#fee2e2';
        g.beginPath();
        g.arc(-2.5, -2.5, 3, 0, Math.PI * 2);
        g.fill();
      } else if (kind === 'heart') {
        g.fillStyle = '#fb7185';
        g.beginPath();
        g.arc(-4, -2, 6, 0, Math.PI * 2);
        g.arc(4, -2, 6, 0, Math.PI * 2);
        g.lineTo(0, 10);
        g.closePath();
        g.fill();
      } else {
        g.rotate(Math.PI / 4);
        g.fillStyle = glowColors[kind];
        g.fillRect(-7, -7, 14, 14);
        g.strokeStyle = '#ffffff';
        g.lineWidth = 1.8;
        g.strokeRect(-7, -7, 14, 14);
      }
    }
    map[kind] = c;
  }

  cachedCrystalSprites = map;
  return map;
}

let cachedSingularitySprite: HTMLCanvasElement | null = null;
function getSingularitySprite(): HTMLCanvasElement | null {
  if (cachedSingularitySprite) return cachedSingularitySprite;
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  if (g) {
    const grad = g.createRadialGradient(128, 128, 8, 128, 128, 128);
    grad.addColorStop(0, 'rgba(15, 23, 42, 0.9)');
    grad.addColorStop(0.25, 'rgba(79, 70, 229, 0.36)');
    grad.addColorStop(1, 'rgba(99, 102, 241, 0.02)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(128, 128, 128, 0, Math.PI * 2);
    g.fill();
  }
  cachedSingularitySprite = c;
  return c;
}

export function MonsterBrawlArena({
  isActiveTab = true,
  room,
  playerId,
  isHost,
  muted,
  coopChannel,
  subjectName,
  flashcards,
  onToggleMute,
  onReportProgress,
  onSubmitBrawlAnswer,
  onFinishMatch,
  onLeaveRoom,
}: MonsterBrawlArenaProps) {
  const subjectNameRef = useRef(subjectName);
  subjectNameRef.current = subjectName;
  const flashcardsRef = useRef(flashcards);
  flashcardsRef.current = flashcards;
  const arenaRootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const initialAssetPack = getLoadedMonsterAssetPack();
  const assetsRef = useRef<LoadedMonsterAssetPack | null>(initialAssetPack);
  const worldBgCanvasRef = useRef<HTMLCanvasElement | null>(
    buildWorldBackdropCanvas(initialAssetPack?.mapCanvas || initialAssetPack?.mapImage || null)
  );
  const audioRef = useRef<BrawlAudioEngine | null>(null);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const isActiveTabRef = useRef(isActiveTab);
  isActiveTabRef.current = isActiveTab;
  const [isTheaterMode, setIsTheaterMode] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else {
      setIsTheaterMode(true);
      void arenaRootRef.current?.requestFullscreen?.().catch(() => undefined);
    }
  }, []);

  const isHostRef = useRef(isHost);
  isHostRef.current = isHost;
  const playerIdRef = useRef(playerId);
  playerIdRef.current = playerId;

  const difficulty = normalizeBrawlDifficulty(room.brawlDifficulty);
  const difficultyRef = useRef(difficulty);
  difficultyRef.current = difficulty;

  const brawlMode: BrawlPlayMode = room.brawlMode === 'compete' ? 'compete' : 'collab';
  const brawlModeRef = useRef<BrawlPlayMode>(brawlMode);
  brawlModeRef.current = brawlMode;

  const connectedPlayersList = useMemo(
    () => room.players.filter((p) => p.connected),
    [room.players]
  );
  const connectedCount = Math.max(1, connectedPlayersList.length);
  const connectedCountRef = useRef(connectedCount);
  connectedCountRef.current = connectedCount;

  const roomPlayersRef = useRef(room.players);
  roomPlayersRef.current = room.players;

  const myNickname = useMemo(() => {
    const me = room.players.find((p) => p.id === playerId);
    return me?.nickname || 'Hero';
  }, [room.players, playerId]);
  const myNicknameRef = useRef(myNickname);
  myNicknameRef.current = myNickname;

  const coopScale = useMemo(
    () => computeBrawlScale(difficulty, connectedCount),
    [difficulty, connectedCount]
  );

  const [assetsReady, setAssetsReady] = useState(() => Boolean(initialAssetPack));
  const [overlay, setOverlay] = useState<BrawlOverlayState>('STARTER_PICK');
  const overlayRef = useRef<BrawlOverlayState>('STARTER_PICK');
  overlayRef.current = overlay;
  const [teamWaitKind, setTeamWaitKind] = useState<'starter' | 'quiz'>('quiz');
  const teamWaitKindRef = useRef<'starter' | 'quiz'>('quiz');
  teamWaitKindRef.current = teamWaitKind;

  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  pausedRef.current = paused;

  useEffect(() => {
    if (!isActiveTab) {
      keysRef.current.clear();
      pointerRef.current.pointerDown = false;
      pointerRef.current.joyDx = 0;
      pointerRef.current.joyDy = 0;
      if (connectedCountRef.current <= 1 && overlayRef.current === 'PLAYING' && !pausedRef.current) {
        setPaused(true);
      }
    }
  }, [isActiveTab]);

  useEffect(() => {
    if (overlay !== 'PLAYING') {
      keysRef.current.clear();
    }
  }, [overlay]);

  const [spectating, setSpectating] = useState(false);
  const [showLeaderboard, setShowLeaderboard] = useState(false);
  const OFFENSIVE_STARTERS: AbilityId[] = useMemo(
    () => [
      'slash',
      'bolt',
      'orbit',
      'lightning',
      'nova',
      'shuriken',
      'poison',
      'laser',
      'hammer',
      'drones',
      'harpoon',
      'chrono',
      'prism',
      'sawblade',
      'pyrojet',
    ],
    []
  );

  const [upgradeOptions, setUpgradeOptions] = useState<UpgradeDraftOption[]>(() => {
    const list = [
      'slash',
      'bolt',
      'orbit',
      'lightning',
      'nova',
      'shuriken',
      'poison',
      'laser',
      'hammer',
      'drones',
      'harpoon',
      'chrono',
      'prism',
      'sawblade',
      'pyrojet',
    ] as AbilityId[];
    return cryptoShuffle(list)
      .slice(0, 3)
      .map((abilityId) => ({ kind: 'ability', abilityId }));
  });
  const [abilitiesState, setAbilitiesState] = useState<Record<AbilityId, number>>({
    slash: 0,
    bolt: 0,
    orbit: 0,
    lightning: 0,
    nova: 0,
    shuriken: 0,
    poison: 0,
    laser: 0,
    hammer: 0,
    drones: 0,
    magnet: 0,
    harpoon: 0,
    chrono: 0,
    decoy: 0,
    prism: 0,
    sawblade: 0,
    pyrojet: 0,
  });
  const [activeTradeoffs, setActiveTradeoffs] = useState<TradeoffUpgradeId[]>([]);
  const [activeWildcards, setActiveWildcards] = useState<WildcardUpgradeId[]>([]);

  // HUD snapshot synced at ~11Hz
  const [hud, setHud] = useState({
    hp: 100,
    maxHp: 100,
    xp: 0,
    xpInLevel: 0,
    xpNextLevel: xpRequiredForLevel(1),
    level: 1,
    kills: 0,
    wave: 1,
    waveTimeLeft: 26,
    dashCooldownRatio: 0,
    bossName: '' as string,
    bossHp: 0,
    bossMaxHp: 0,
    bossCount: 0,
    overdrive: false,
    overdriveBanner: false,
    omegaOverdrive: false,
    omegaBanner: false,
    upgradesCompleted: false,
    finalBossPowers: [] as FinalBossPower[],
    shielded: true,
    teammateCount: Math.max(0, connectedCount - 1),
    aliveTeammateCount: Math.max(0, connectedCount - 1),
    comboCount: 0,
    maxCombo: 0,
    comboXpPct: 0,
    frenzyTimeLeft: 0,
    runTimeSec: 0,
    healthLost: 0,
    overdriveUpgradesTaken: 0,
    megaBossPhase: false,
    questionsAnswered: 0,
    deckLength: 0,
    chaosWeaponName: '' as string,
    quantumPhase: null as 'colossus' | 'micro' | null,
  });

  // Quiz modal state inside Monster Brawl
  const [activeQuestion, setActiveQuestion] = useState<QuizBrawlQuestion | null>(null);
  const [typedAnswer, setTypedAnswer] = useState('');
  const [blankInputs, setBlankInputs] = useState<string[]>([]);
  const [submittingAnswer, setSubmittingAnswer] = useState(false);
  const [answerFeedback, setAnswerFeedback] = useState<BrawlAnswerFeedback | null>(null);
  const [activePresentation, setActivePresentation] = useState<{
    mode: QuizAnswerMode;
    stage: AdaptiveStage;
    score: number;
    challenge: KeyPhraseChallenge | null;
  }>({ mode: 'mcq', stage: 1, score: 0, challenge: null });
  const [reviveCorrectCount, setReviveCorrectCount] = useState(0);
  const [reviveTargetCount, setReviveTargetCount] = useState(5);
  const [canReviveRun, setCanReviveRun] = useState(false);
  const questionCursorRef = useRef(0);
  const questionsAnsweredRef = useRef(0);
  const questionShownAtRef = useRef<number>(Date.now());
  const lastChoiceOrderRef = useRef<Map<string, string[]>>(new Map());

  const reducedMotionRef = useRef(false);
  const [cleanVfx, setCleanVfx] = useState(false);
  const cleanVfxRef = useRef(false);
  useEffect(() => {
    cleanVfxRef.current = cleanVfx;
  }, [cleanVfx]);
  useEffect(() => {
    reducedMotionRef.current =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  }, []);

  // Load high-quality generated arena map + transparent monster sprites (instant if preloaded)
  useEffect(() => {
    let alive = true;
    audioRef.current = new BrawlAudioEngine();
    const cached = getLoadedMonsterAssetPack();
    if (cached) {
      assetsRef.current = cached;
      worldBgCanvasRef.current = buildWorldBackdropCanvas(cached.mapCanvas || cached.mapImage);
      setAssetsReady(true);
    } else {
      void loadMonsterAssetPack().then((pack) => {
        if (!alive) return;
        assetsRef.current = pack;
        worldBgCanvasRef.current = buildWorldBackdropCanvas(pack.mapCanvas || pack.mapImage);
        setAssetsReady(true);
      });
    }
    return () => {
      alive = false;
      audioRef.current?.dispose();
    };
  }, []);

  const questionFormat: QuizQuestionFormat = room.questionFormat || 'mcq';
  const brawlDeck = useMemo<QuizBrawlQuestion[]>(() => {
    if (room.brawlDeck && room.brawlDeck.length > 0) {
      return room.brawlDeck;
    }
    if (room.currentQuestion) {
      return [
        {
          id: room.currentQuestion.id,
          question: room.currentQuestion.question,
          section: room.currentQuestion.section,
          choices: room.currentQuestion.choices,
          ...(room.currentQuestion.officialAnswer
            ? { answer: room.currentQuestion.officialAnswer }
            : {}),
        },
      ];
    }
    return [];
  }, [room.brawlDeck, room.currentQuestion]);
  const brawlDeckRef = useRef(brawlDeck);
  brawlDeckRef.current = brawlDeck;
  const shuffledBrawlDeckRef = useRef<QuizBrawlQuestion[]>([]);
  const lastBrawlDeckSigRef = useRef<string>('');
  const orderBrawlDeck = useCallback(
    (deck: QuizBrawlQuestion[]): QuizBrawlQuestion[] => {
      if (deck.length === 0) return [];
      const base =
        deck.length === 1
          ? [...deck]
          : questionFormat === 'adaptive'
          ? rankCardsByAdaptivePriority(deck, {
              subjectName: subjectNameRef.current,
              flashcards: flashcardsRef.current,
            })
          : cryptoShuffle(deck);
      return base.map((q) => {
        if (!q.choices || q.choices.length < 2) return q;
        const shuffledChoices = shuffleMcqChoices(q.choices, lastChoiceOrderRef.current.get(q.id) || q.choices);
        lastChoiceOrderRef.current.set(q.id, shuffledChoices);
        return { ...q, choices: shuffledChoices };
      });
    },
    [questionFormat]
  );

  const prepareBrawlQuestionPresentation = useCallback(
    (q: QuizBrawlQuestion) => {
      const fcs = flashcardsRef.current || [];
      const normQ = normalizeAdaptiveQuestion(q.question);
      const matchedFc =
        (q.cardId ? fcs.find((fc) => fc.id === q.cardId) : undefined) ||
        (normQ ? fcs.find((fc) => normalizeAdaptiveQuestion(fc.q) === normQ) : undefined);
      const { stage, score } = resolveCardGlobalStage({
        question: q.question,
        subjectName: subjectNameRef.current,
        section: q.section,
        flashcardBox: matchedFc?.box,
      });
      const hasChoices = Boolean(q.choices && q.choices.length >= 2);
      let mode: QuizAnswerMode;
      let challenge: KeyPhraseChallenge | null = null;
      const resolveBlankFallback = (): { mode: QuizAnswerMode; ch: KeyPhraseChallenge | null } => {
        if (q.answer) {
          const highlighted = extractKeyPhraseChallenge(q.answer, { highlightedOnly: true });
          if (highlighted.blanks.length > 0) return { mode: 'blank', ch: highlighted };
          const keyPhrase = extractKeyPhraseChallenge(q.answer, { highlightedOnly: false });
          if (keyPhrase.blanks.length > 0) return { mode: 'blank', ch: keyPhrase };
        }
        return { mode: hasChoices ? 'mcq' : 'typed', ch: null };
      };

      if (questionFormat === 'adaptive') {
        if (stage >= 2) {
          const ch = q.answer ? extractKeyPhraseChallenge(q.answer, { highlightedOnly: true }) : null;
          if (ch && ch.blanks.length > 0) {
            mode = 'blank';
            challenge = ch;
          } else if (hasChoices) {
            mode = 'mcq';
          } else {
            const fb = resolveBlankFallback();
            mode = fb.mode;
            challenge = fb.ch;
          }
        } else if (hasChoices) {
          mode = 'mcq';
        } else {
          const fb = resolveBlankFallback();
          mode = fb.mode;
          challenge = fb.ch;
        }
      } else if (questionFormat === 'mcq' && hasChoices) {
        mode = 'mcq';
      } else {
        const fb = resolveBlankFallback();
        mode = fb.mode;
        challenge = fb.ch;
      }
      setBlankInputs([]);
      questionShownAtRef.current = Date.now();
      setActivePresentation({ mode, stage, score, challenge });
    },
    [questionFormat]
  );

  useEffect(() => {
    const sig = `${questionFormat}::${brawlDeck.map((q) => q.id).join('|')}`;
    if (sig !== lastBrawlDeckSigRef.current) {
      lastBrawlDeckSigRef.current = sig;
      shuffledBrawlDeckRef.current = brawlDeck.length > 0 ? orderBrawlDeck(brawlDeck) : [];
      questionCursorRef.current = 0;
    }
  }, [brawlDeck, orderBrawlDeck, questionFormat]);
  const onReportProgressRef = useRef(onReportProgress);
  onReportProgressRef.current = onReportProgress;

  // Co-op networking refs
  const coopChannelRef = useRef(coopChannel);
  coopChannelRef.current = coopChannel;
  const remoteHeroesRef = useRef<Map<string, RemoteHeroState>>(new Map());
  const pendingGuestHitsRef = useRef<BrawlDamageEvent[]>([]);
  const pendingCrystalPickupsRef = useRef<number[]>([]);
  const locallyPickedCrystalIdsRef = useRef<Map<number, number>>(new Map());
  const pendingSlashRef = useRef<BrawlCoopActionPacket['slash'] | undefined>(undefined);
  const pendingBoltRef = useRef<BrawlCoopActionPacket['bolt'] | undefined>(undefined);
  const pendingNovaRef = useRef<BrawlCoopActionPacket['nova'] | undefined>(undefined);
  const pendingLaserRef = useRef<BrawlCoopActionPacket['laser'] | undefined>(undefined);
  const pendingHammerRef = useRef<BrawlCoopActionPacket['hammer'] | undefined>(undefined);
  const pendingHarpoonRef = useRef<BrawlCoopActionPacket['harpoon'] | undefined>(undefined);
  const pendingTeamReadyEpochRef = useRef<number | undefined>(undefined);
  const pendingStarterReadyRef = useRef<boolean | undefined>(undefined);
  const incomingGuestActionsRef = useRef<BrawlCoopActionPacket[]>([]);
  const latestWorldSnapshotRef = useRef<BrawlWorldSnapshot | null>(null);

  // Monotonic XP / heal / kill ledgers managed by Host & applied by Guests
  const hostXpGrantsRef = useRef<Record<string, number>>({});
  const hostHealGrantsRef = useRef<Record<string, number>>({});
  const hostKillGrantsRef = useRef<Record<string, number>>({});
  const appliedXpGrantRef = useRef(0);
  const appliedHealGrantRef = useRef(0);

  // Initial spread spawn offset in co-op so teammates don't overlap on start
  const initialHeroPos = useMemo(() => {
    const players = room.players;
    const idx = Math.max(0, players.findIndex((p) => p.id === playerId));
    const total = Math.max(1, players.length);
    if (total === 1) {
      return { x: WORLD_W / 2, y: WORLD_H / 2 + 45 };
    }
    const angle = (idx * Math.PI * 2) / total - Math.PI / 2;
    return {
      x: Math.round(WORLD_W / 2 + Math.cos(angle) * 95),
      y: Math.round(WORLD_H / 2 + Math.sin(angle) * 95),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mutable simulation engine state inside ref for zero-jank 60fps loop
  const simRef = useRef({
    hero: {
      x: initialHeroPos.x,
      y: initialHeroPos.y,
      vx: 0,
      vy: 0,
      radius: 22,
      hp: 100,
      maxHp: 100,
      xp: 0,
      xpInLevel: 0,
      level: 1,
      kills: 0,
      aimAngle: 0,
      moveAngle: 0,
      dashTimer: 0,
      dashCooldown: 0,
      dashVx: 0,
      dashVy: 0,
      invulnTimer: 0,
      walkPhase: 0,
      facing: 1 as 1 | -1,
    },
    abilities: {
      slash: 0,
      bolt: 0,
      orbit: 0,
      lightning: 0,
      nova: 0,
      shuriken: 0,
      poison: 0,
      laser: 0,
      hammer: 0,
      drones: 0,
      magnet: 0,
      harpoon: 0,
      chrono: 0,
      decoy: 0,
      prism: 0,
      sawblade: 0,
      pyrojet: 0,
    } as Record<AbilityId, number>,
    cooldowns: {
      slash: 0,
      bolt: 0,
      lightning: 0,
      nova: 0,
      shuriken: 0,
      poison: 0,
      laser: 0,
      hammer: 0,
      harpoon: 0,
      chrono: 0,
      decoy: 0,
      prism: 0,
      sawblade: 0,
      pyrojet: 0,
      dronesPulse: 0,
      droneRocketPulse: 1.4,
      orbitPulse: 3.5,
      magnetPulse: 14,
      aegisTimer: 0,
    },
    dashStrikeBuffTimer: 0,
    aegisReady: false,
    orbitAngle: 0,
    adrenalineTimer: 0,
    frenzyTimer: 0,
    boltHasteTimer: 0,
    boltHealCooldown: 0,
    prismCycleIndex: 0,
    laserSpinAngle: 0,
    comboCount: 0,
    comboTimer: 0,
    maxCombo: 0,
    runTimeSec: 0,
    totalHealthLost: 0,
    heroCurrentMoveSpeed: 242,
    buildMods: {
      dmgMult: 1,
      moveSpeedMult: 1,
      bonusProjectiles: 0,
      spreadRad: 0,
      aoeMult: 1,
      pierceBonus: 0,
      attackRateMult: 1,
      bossDmgMult: 1,
      damageTakenMult: 1,
      critBonus: 0,
      kineticMomentum: false,
      chaosRoulette: false,
      kineticAftershock: false,
      arcaneEcho: false,
      entropyStorm: false,
      quantumFlux: false,
      temporalDilation: false,
      gravitySingularity: false,
      spectralMirror: false,
      hyperDrive: false,
      prismaticChain: false,
      lootGoblinFrenzy: false,
      supernovaResonance: false,
      orbitalSatellites: false,
      vampiricBlood: false,
      takenTradeoffs: [] as TradeoffUpgradeId[],
      takenWildcards: [] as WildcardUpgradeId[],
    },
    momentumCharge: 0,
    arcaneEchoCooldown: 0,
    chaosWeapon: null as AbilityId | null,
    chaosTimer: 0,
    quantumPhase: 'colossus' as 'colossus' | 'micro',
    quantumTimer: 8,
    gravityTimer: 11,
    hyperDriveTimer: 15,
    hyperDriveActive: 0,
    entropyPulseTimer: 1.0,
    cloneAttackTimer: 0.78,
    spectralShotToggle: false,
    lootGoblinTimer: 16,
    goldenFrenzyTimer: 0,
    supernovaKills: 0,
    supernovaBossTimer: 6,
    vampiricCritTimer: 0,
    satelliteAngle: 0,
    quizCooldownTimer: 0,
    dashHitUids: [] as number[],
    dashTrailTimer: 0,
    victoryAchieved: false,
    endlessMode: false,
    upgradesCompleted: false,
    overdriveElapsed: 0,
    overdriveUpgradesTaken: 0,
    megaBossPhase: false,
    megaBossSpawned: false,
    omegaOverdrive: false,
    omegaElapsed: 0,
    omegaBossTimer: 0,
    omegaBannerTimer: 0,
    novaEchoTimer: 0,
    novaEchoRadius: 0,
    novaEchoDmg: 0,
    runeSpawnTimer: 22,
    barrelSpawnTimer: 10,
    chestSpawnTimer: 36,
    overdriveBannerTimer: 0,
    finalBossSpawned: false,
    decoys: [] as DecoyEntity[],
    prisms: [] as PrismEntity[],
    harpoons: [] as HarpoonTetherEffect[],
    hazards: [] as HazardMeteorEntity[],
    runes: [] as BattlefieldRuneEntity[],
    barrels: [] as ArcaneBarrelEntity[],
    chests: [] as TreasureChestEntity[],
    overdrive: false,
    wave: 1,
    waveTimer: 26,
    spawnAccum: 0,
    bossSpawnedForWave: 0,
    stillTimer: 0,
    nextUid: 1,
    nextCrystalId: 1,
    nextProjId: 1,
    cameraX: initialHeroPos.x,
    cameraY: initialHeroPos.y,
    shakeTimer: 0,
    shakePower: 0,
    monsters: [] as MonsterEntity[],
    projectiles: [] as ProjectileEntity[],
    slashes: [] as SlashArcEffect[],
    bolts: [] as LightningBoltEffect[],
    novas: [] as NovaRingEffect[],
    groundZones: [] as GroundZoneEntity[],
    lasers: [] as LaserBeamEffect[],
    hammers: [] as HammerSlamEffect[],
    crystals: [] as XpCrystalEntity[],
    dmgTexts: [] as FloatingDamageText[],
    particles: [] as ParticleEffect[],
    afterImages: [] as AfterImage[],
    ambientMotes: Array.from({ length: 42 }, (_, idx) => ({
      x: (idx * 271) % WORLD_W,
      y: (idx * 197) % WORLD_H,
      phase: idx * 0.65,
      speed: 12 + (idx % 5) * 4,
    })),
    pendingUpgrades: 0,
    teamQuizActive: false,
    teamQuizEpoch: 0,
    teamResumeEpoch: 0,
    localTeamQuizEpoch: 0,
    teamStarterHold: connectedCount > 1 && brawlMode !== 'compete',
    teamReadyPlayers: {} as Record<string, number>,
    teamStarterReadyPlayers: {} as Record<string, boolean>,
    forceWorldSync: false,
    forceHeroSync: false,
    lastReportedAt: 0,
    lastWorldSyncAt: 0,
    lastHeroSyncAt: 0,
    lastActionSyncAt: 0,
    heroSeq: 0,
    lastSentAbilitySig: '',
    lastAbilitySentAt: 0,
  });

  // Subscribe to Co-op WebSocket packets
  useEffect(() => {
    if (!coopChannel) return;
    return coopChannel.subscribe({
      onHero: (pkt) => {
        if (!pkt || !pkt.playerId || pkt.playerId === playerIdRef.current) return;
        const nowPerf = performance.now();
        const prev = remoteHeroesRef.current.get(pkt.playerId);
        if (pkt.seq && prev?.seq && pkt.seq < prev.seq) return;
        const sim = simRef.current;
        let levelUpFxTimer = prev?.levelUpFxTimer || 0;
        if (prev && pkt.level > prev.level && brawlModeRef.current === 'collab') {
          levelUpFxTimer = 1.6;
          sim.dmgTexts.push({
            x: pkt.x,
            y: pkt.y - 42,
            vy: -32,
            text: `${pkt.nickname} LV.${pkt.level}!`,
            color: '#38bdf8',
            life: 1.25,
            maxLife: 1.25,
            big: true,
          });
        }
        remoteHeroesRef.current.set(pkt.playerId, {
          ...pkt,
          abilities: pkt.abilities ?? prev?.abilities ?? {},
          x: prev ? prev.x : pkt.x,
          y: prev ? prev.y : pkt.y,
          aimAngle: prev ? prev.aimAngle : pkt.aimAngle,
          targetX: pkt.x,
          targetY: pkt.y,
          targetAimAngle: pkt.aimAngle,
          lastSeenAt: nowPerf,
          lastPacketAt: nowPerf,
          walkPhase: prev ? prev.walkPhase : 0,
          levelUpFxTimer,
        });
        if (pkt.starterReady) {
          sim.teamStarterReadyPlayers[pkt.playerId] = true;
        }
        if (typeof pkt.teamReadyEpoch === 'number' && pkt.teamReadyEpoch > 0) {
          sim.teamReadyPlayers[pkt.playerId] = Math.max(
            sim.teamReadyPlayers[pkt.playerId] || 0,
            pkt.teamReadyEpoch
          );
        }
      },
      onWorld: (world) => {
        if (isHostRef.current) return;
        latestWorldSnapshotRef.current = world;
      },
      onAction: (action) => {
        if (!action || action.playerId === playerIdRef.current) return;
        const sim = simRef.current;
        if (action.starterReady) {
          sim.teamStarterReadyPlayers[action.playerId] = true;
        }
        if (typeof action.teamReadyEpoch === 'number' && action.teamReadyEpoch > 0) {
          sim.teamReadyPlayers[action.playerId] = Math.max(
            sim.teamReadyPlayers[action.playerId] || 0,
            action.teamReadyEpoch
          );
        }
        incomingGuestActionsRef.current.push(action);
      },
    });
  }, [coopChannel]);

  // Also keep Cloud Fallback teammate markers updated smoothly if WebSocket isn't active
  useEffect(() => {
    if (coopChannel?.isRealtimeServer) return;
    const now = performance.now();
    const activeIds = new Set<string>();
    for (const p of room.players) {
      if (p.id === playerId || !p.connected) continue;
      activeIds.add(p.id);
      const st = p.brawlStats;
      if (st && typeof st.x === 'number' && typeof st.y === 'number') {
        const prev = remoteHeroesRef.current.get(p.id);
        const elapsedSec = prev
          ? Math.max(0.15, Math.min(2.0, (now - prev.lastPacketAt) / 1000))
          : 1;
        const estVx =
          typeof st.vx === 'number'
            ? st.vx
            : prev
            ? (st.x - prev.targetX) / elapsedSec
            : 0;
        const estVy =
          typeof st.vy === 'number'
            ? st.vy
            : prev
            ? (st.y - prev.targetY) / elapsedSec
            : 0;
        remoteHeroesRef.current.set(p.id, {
          playerId: p.id,
          nickname: p.nickname,
          x: prev ? prev.x : st.x,
          y: prev ? prev.y : st.y,
          targetX: st.x,
          targetY: st.y,
          vx: estVx,
          vy: estVy,
          hp: st.hp,
          maxHp: st.maxHp,
          level: st.level,
          xp: st.xp,
          kills: st.kills,
          facing: st.facing || 1,
          aimAngle: prev ? prev.aimAngle : 0,
          shielded: Boolean(st.shielded),
          dashing: false,
          abilities: prev?.abilities || {},
          lastSeenAt: now,
          lastPacketAt: now,
          walkPhase: prev ? prev.walkPhase : 0,
          levelUpFxTimer: prev?.levelUpFxTimer || 0,
        });
      }
    }
    for (const key of Array.from(remoteHeroesRef.current.keys())) {
      if (!activeIds.has(key)) {
        remoteHeroesRef.current.delete(key);
      }
    }
  }, [room.players, playerId, coopChannel?.isRealtimeServer]);

  // Keyboard & pointer input tracking
  const keysRef = useRef<Set<string>>(new Set());
  const pointerRef = useRef<{
    active: boolean;
    screenX: number;
    screenY: number;
    joyOriginX: number;
    joyOriginY: number;
    joyDx: number;
    joyDy: number;
    pointerDown: boolean;
    lastMovedAt: number;
  }>({
    active: false,
    screenX: 0,
    screenY: 0,
    joyOriginX: 0,
    joyOriginY: 0,
    joyDx: 0,
    joyDy: 0,
    pointerDown: false,
    lastMovedAt: 0,
  });

  const pickThreeUpgradeOptions = useCallback((): UpgradeDraftOption[] => {
    const sim = simRef.current;
    const ab = sim.abilities;
    const mods = sim.buildMods;
    const hasDamagingWeapon = (Object.keys(ABILITY_CATALOG) as AbilityId[]).some(
      (id) => id !== 'decoy' && id !== 'magnet' && ab[id] > 0
    );
    const abilityPool = (Object.keys(ABILITY_CATALOG) as AbilityId[]).filter((id) => {
      if (ab[id] >= ABILITY_CATALOG[id].maxLevel) return false;
      if (!hasDamagingWeapon && (id === 'decoy' || id === 'magnet')) return false;
      return true;
    });
    const shuffledAbilities = cryptoShuffle(abilityPool);

    const picks: UpgradeDraftOption[] = [];
    const usedAbilities = new Set<AbilityId>();
    const pushAbility = () => {
      const next = shuffledAbilities.find((id) => !usedAbilities.has(id));
      if (next) {
        usedAbilities.add(next);
        picks.push({ kind: 'ability', abilityId: next });
        return true;
      }
      return false;
    };

    const availTradeoffs = cryptoShuffle(
      (Object.keys(TRADEOFF_UPGRADES) as TradeoffUpgradeId[]).filter(
        (id) => !mods.takenTradeoffs.includes(id)
      )
    );
    const availWildcards = cryptoShuffle(
      (Object.keys(WILDCARD_UPGRADES) as WildcardUpgradeId[]).filter(
        (id) => !mods.takenWildcards.includes(id)
      )
    );

    let tradeoffCursor = 0;
    let wildcardCursor = 0;
    const pushTradeoff = () => {
      if (tradeoffCursor < availTradeoffs.length) {
        picks.push({ kind: 'tradeoff', modId: availTradeoffs[tradeoffCursor++] });
        return true;
      }
      return false;
    };
    const pushWildcard = () => {
      if (wildcardCursor < availWildcards.length) {
        picks.push({ kind: 'wildcard', wildId: availWildcards[wildcardCursor++] });
        return true;
      }
      return false;
    };

    // Slot 1: Ability upgrade (or Tradeoff/Wildcard once abilities maxed)
    if (!pushAbility()) {
      if (!pushWildcard()) pushTradeoff();
    }

    // Slot 2: Tradeoff upgrade (~48% chance once Lv.2+) or Ability upgrade
    let hasTradeoff = false;
    if (sim.hero.level >= 2 && availTradeoffs.length > tradeoffCursor && (abilityPool.length === 0 || Math.random() < 0.48)) {
      hasTradeoff = pushTradeoff();
    } else if (!pushAbility()) {
      if (!pushTradeoff()) pushWildcard();
    }

    // Slot 3: Occasional Wild Card (~32% chance once Lv.2+, guaranteed at Lv.3/6 if none picked yet)
    const forceWildcardMilestone =
      mods.takenWildcards.length === 0 && (sim.hero.level === 3 || sim.hero.level === 6);
    if (
      sim.hero.level >= 2 &&
      availWildcards.length > wildcardCursor &&
      (forceWildcardMilestone || abilityPool.length === 0 || Math.random() < 0.34)
    ) {
      pushWildcard();
    } else if (
      availTradeoffs.length > tradeoffCursor &&
      !hasTradeoff &&
      sim.hero.level >= 2 &&
      Math.random() < 0.45
    ) {
      pushTradeoff();
    } else if (!pushAbility()) {
      if (!pushWildcard()) pushTradeoff();
    }

    while (picks.length < 3) {
      if (!pushAbility() && !pushWildcard() && !pushTradeoff()) break;
    }
    return picks.slice(0, 3);
  }, []);

  const triggerUpgradeChoice = useCallback(() => {
    const sim = simRef.current;
    const picks = pickThreeUpgradeOptions();
    if (picks.length === 0) {
      sim.upgradesCompleted = true;
      sim.pendingUpgrades = 0;
      setOverlay('PLAYING');
      return;
    }
    setUpgradeOptions(picks);
    setOverlay('LEVEL_UP');
    audioRef.current?.play('levelup', mutedRef.current);
  }, [pickThreeUpgradeOptions]);

  const spawnResumeShockwave = useCallback((radius = 190, dmg = 26) => {
    const sim = simRef.current;
    sim.novas.push({
      x: sim.hero.x,
      y: sim.hero.y,
      maxRadius: radius,
      life: 0.4,
      maxLife: 0.4,
      color: '#10b981',
    });
    const isGuestCoop =
      !isHostRef.current &&
      brawlModeRef.current === 'collab' &&
      connectedCountRef.current > 1 &&
      Boolean(coopChannelRef.current?.isRealtimeServer);

    if (isGuestCoop) {
      pendingNovaRef.current = { x: sim.hero.x, y: sim.hero.y, maxRadius: radius, color: '#10b981' };
      for (const m of sim.monsters) {
        const dist = Math.hypot(m.x - sim.hero.x, m.y - sim.hero.y);
        if (dist < radius) {
          const ang = Math.atan2(m.y - sim.hero.y, m.x - sim.hero.x);
          pendingGuestHitsRef.current.push({
            uid: m.uid,
            dmg,
            kbX: Math.cos(ang) * 165,
            kbY: Math.sin(ang) * 165,
            crit: false,
          });
          m.flashTimer = 0.14;
        }
      }
    } else {
      for (const m of sim.monsters) {
        const dist = Math.hypot(m.x - sim.hero.x, m.y - sim.hero.y);
        if (dist < radius) {
          const ang = Math.atan2(m.y - sim.hero.y, m.x - sim.hero.x);
          const resist = m.isBoss || m.kind === 'juggernaut' ? 0.12 : m.kind === 'golem' ? 0.3 : 0.7;
          m.vx += Math.cos(ang) * 165 * resist;
          m.vy += Math.sin(ang) * 165 * resist;
          m.hp -= dmg;
          m.flashTimer = 0.14;
        }
      }
    }
  }, []);

  const applyUpgradeOption = useCallback(
    (opt: UpgradeDraftOption) => {
      const sim = simRef.current;
      const wasStarter = overlayRef.current === 'STARTER_PICK';

      if (opt.kind === 'ability') {
        const id = opt.abilityId;
        sim.abilities[id] = (sim.abilities[id] || 0) + 1;
        setAbilitiesState({ ...sim.abilities });

        const newLvl = sim.abilities[id];
        const isMax = newLvl >= ABILITY_CATALOG[id].maxLevel;
        if (isMax) {
          audioRef.current?.play('evolution', mutedRef.current);
        }

        if (id === 'magnet') {
          sim.hero.maxHp += 20;
          if (difficultyRef.current !== 'impossible') {
            sim.hero.hp = Math.min(sim.hero.maxHp, sim.hero.hp + 15);
          }
          if (newLvl >= 5) {
            sim.aegisReady = true;
          }
        }
      } else if (opt.kind === 'tradeoff') {
        const mods = sim.buildMods;
        if (!mods.takenTradeoffs.includes(opt.modId)) {
          mods.takenTradeoffs.push(opt.modId);
        }
        setActiveTradeoffs([...mods.takenTradeoffs]);
        if (opt.modId === 'heavy_ordnance') {
          mods.dmgMult *= 1.45;
          mods.moveSpeedMult *= 0.87;
        } else if (opt.modId === 'scatter_volley') {
          mods.bonusProjectiles += 2;
          mods.attackRateMult *= 1.1;
          mods.dmgMult *= 0.82;
          mods.spreadRad += 0.24;
        } else if (opt.modId === 'boss_assassin') {
          mods.bossDmgMult *= 1.65;
          mods.critBonus += 0.14;
          mods.aoeMult *= 0.72;
        } else if (opt.modId === 'kinetic_momentum') {
          mods.kineticMomentum = true;
          sim.momentumCharge = 0.6;
        } else if (opt.modId === 'overclock_core') {
          mods.attackRateMult *= 1.34;
          mods.moveSpeedMult *= 1.1;
          sim.hero.maxHp = Math.max(35, sim.hero.maxHp - 30);
          sim.hero.hp = Math.min(sim.hero.hp, sim.hero.maxHp);
        } else if (opt.modId === 'glass_berserker') {
          mods.dmgMult *= 1.38;
          mods.moveSpeedMult *= 1.14;
          mods.damageTakenMult *= 1.25;
        }
      } else if (opt.kind === 'wildcard') {
        const mods = sim.buildMods;
        if (!mods.takenWildcards.includes(opt.wildId)) {
          mods.takenWildcards.push(opt.wildId);
        }
        setActiveWildcards([...mods.takenWildcards]);
        audioRef.current?.play('evolution', mutedRef.current);
        if (opt.wildId === 'chaos_roulette') {
          mods.chaosRoulette = true;
          mods.attackRateMult *= 1.14;
          const unmaxed = OFFENSIVE_STARTERS.filter((id) => sim.abilities[id] < 4);
          const pool = unmaxed.length > 0 ? unmaxed : OFFENSIVE_STARTERS;
          const picked = pool[Math.floor(Math.random() * pool.length)];
          sim.chaosWeapon = picked;
          sim.chaosTimer = 10;
          sim.dmgTexts.push({
            x: sim.hero.x,
            y: sim.hero.y - 46,
            vy: -30,
            text: `CHAOS: ${ABILITY_CATALOG[picked].name}!`,
            color: '#c084fc',
            life: 1.5,
            maxLife: 1.5,
            big: true,
          });
        } else if (opt.wildId === 'kinetic_aftershock') {
          mods.kineticAftershock = true;
          mods.moveSpeedMult *= 1.15;
          sim.hero.dashCooldown = Math.min(sim.hero.dashCooldown, DASH_COOLDOWN_SEC * 0.7);
          sim.dmgTexts.push({
            x: sim.hero.x,
            y: sim.hero.y - 46,
            vy: -30,
            text: 'KINETIC AFTERSHOCK MINES ACTIVE!',
            color: '#38bdf8',
            life: 1.5,
            maxLife: 1.5,
            big: true,
          });
        } else if (opt.wildId === 'arcane_echo') {
          mods.arcaneEcho = true;
          mods.critBonus += 0.16;
          mods.attackRateMult *= 1.12;
          sim.arcaneEchoCooldown = 0;
          sim.dmgTexts.push({
            x: sim.hero.x,
            y: sim.hero.y - 46,
            vy: -30,
            text: 'ARCANE SHOCKBURST UNLEASHED!',
            color: '#a855f7',
            life: 1.5,
            maxLife: 1.5,
            big: true,
          });
        } else if (opt.wildId === 'entropy_storm') {
          mods.entropyStorm = true;
          sim.entropyPulseTimer = 0.28;
          sim.dmgTexts.push({
            x: sim.hero.x,
            y: sim.hero.y - 46,
            vy: -30,
            text: 'ENTROPY STORM UNLEASHED!',
            color: '#f472b6',
            life: 1.5,
            maxLife: 1.5,
            big: true,
          });
        } else if (opt.wildId === 'quantum_flux') {
          mods.quantumFlux = true;
          sim.quantumPhase = 'colossus';
          sim.quantumTimer = 8;
        } else if (opt.wildId === 'temporal_dilation') {
          mods.temporalDilation = true;
          sim.dmgTexts.push({
            x: sim.hero.x,
            y: sim.hero.y - 46,
            vy: -30,
            text: 'TEMPORAL DILATION FIELD!',
            color: '#38bdf8',
            life: 1.5,
            maxLife: 1.5,
            big: true,
          });
        } else if (opt.wildId === 'gravity_singularity') {
          mods.gravitySingularity = true;
          sim.gravityTimer = 0.4;
        } else if (opt.wildId === 'spectral_mirror') {
          mods.spectralMirror = true;
          sim.cloneAttackTimer = 0.35;
          sim.dmgTexts.push({
            x: sim.hero.x,
            y: sim.hero.y - 46,
            vy: -30,
            text: 'SPECTRAL CLONES SUMMONED!',
            color: '#f472b6',
            life: 1.5,
            maxLife: 1.5,
            big: true,
          });
        } else if (opt.wildId === 'hyper_drive') {
          mods.hyperDrive = true;
          sim.hyperDriveTimer = 0.4;
        } else if (opt.wildId === 'prismatic_chain') {
          mods.prismaticChain = true;
          sim.dmgTexts.push({
            x: sim.hero.x,
            y: sim.hero.y - 46,
            vy: -30,
            text: 'PRISMATIC CHAIN ACTIVE!',
            color: '#facc15',
            life: 1.5,
            maxLife: 1.5,
            big: true,
          });
        } else if (opt.wildId === 'loot_goblin_frenzy') {
          mods.lootGoblinFrenzy = true;
          mods.dmgMult *= 1.08;
          sim.lootGoblinTimer = 16;
          sim.monsters.push({
            uid: sim.nextUid++,
            kind: 'stalker',
            x: clamp(sim.hero.x + (Math.random() < 0.5 ? -180 : 180), ARENA_MARGIN + 80, WORLD_W - ARENA_MARGIN - 80),
            y: clamp(sim.hero.y + (Math.random() - 0.5) * 180, ARENA_MARGIN + 80, WORLD_H - ARENA_MARGIN - 80),
            vx: 0,
            vy: 0,
            radius: 20,
            hp: 150 + sim.hero.level * 18,
            maxHp: 150 + sim.hero.level * 18,
            speed: 195,
            damage: 0,
            xpValue: 75,
            facing: 1,
            phaseOffset: Math.random() * Math.PI * 2,
            shootCooldown: 999,
            flashTimer: 0,
            slowTimer: 0,
            stunTimer: 0,
            spawnTimer: 0,
            isBoss: false,
            isLootGoblin: true,
            goblinDropTimer: 1.1,
          });
          sim.dmgTexts.push({
            x: sim.hero.x,
            y: sim.hero.y - 48,
            vy: -32,
            text: 'GOLDEN LOOT GOBLIN SPAWNED!',
            color: '#fbbf24',
            life: 1.6,
            maxLife: 1.6,
            big: true,
          });
        } else if (opt.wildId === 'supernova_resonance') {
          mods.supernovaResonance = true;
          sim.supernovaKills = 0;
          sim.dmgTexts.push({
            x: sim.hero.x,
            y: sim.hero.y - 48,
            vy: -32,
            text: 'SUPERNOVA RESONANCE ACTIVE!',
            color: '#f97316',
            life: 1.5,
            maxLife: 1.5,
            big: true,
          });
        } else if (opt.wildId === 'orbital_satellite_swarm') {
          mods.orbitalSatellites = true;
          sim.satelliteAngle = 0;
          sim.dmgTexts.push({
            x: sim.hero.x,
            y: sim.hero.y - 48,
            vy: -32,
            text: '4 PLASMA SATELLITES DEPLOYED!',
            color: '#3b82f6',
            life: 1.5,
            maxLife: 1.5,
            big: true,
          });
        } else if (opt.wildId === 'vampiric_blood_ritual') {
          mods.vampiricBlood = true;
          sim.vampiricCritTimer = 0;
          sim.dmgTexts.push({
            x: sim.hero.x,
            y: sim.hero.y - 48,
            vy: -32,
            text: 'VAMPIRIC BLOOD SURGE ACTIVE!',
            color: '#dc2626',
            life: 1.5,
            maxLife: 1.5,
            big: true,
          });
        }
      }

      const myId = playerIdRef.current || 'hero';
      const isRealtimeTeam = Boolean(
        coopChannelRef.current?.isRealtimeServer &&
          connectedCountRef.current > 1 &&
          brawlModeRef.current === 'collab'
      );

      if (!wasStarter && sim.overdrive && !sim.megaBossPhase && !sim.endlessMode && !isRealtimeTeam) {
        sim.overdriveUpgradesTaken += 1;
      }

      const remainingAb = (Object.keys(ABILITY_CATALOG) as AbilityId[]).some(
        (id) => sim.abilities[id] < ABILITY_CATALOG[id].maxLevel
      );
      const remainingTr = (Object.keys(TRADEOFF_UPGRADES) as TradeoffUpgradeId[]).some(
        (id) => !sim.buildMods.takenTradeoffs.includes(id)
      );
      const remainingWi = (Object.keys(WILDCARD_UPGRADES) as WildcardUpgradeId[]).some(
        (id) => !sim.buildMods.takenWildcards.includes(id)
      );
      if (!remainingAb && !remainingTr && !remainingWi) {
        sim.upgradesCompleted = true;
        sim.pendingUpgrades = 0;
        sim.dmgTexts.push({
          x: sim.hero.x,
          y: sim.hero.y - 54,
          vy: -26,
          text: sim.endlessMode
            ? 'ALL UPGRADES MAXED — OMEGA OVERDRIVE INCOMING!'
            : 'ALL UPGRADES MAXED — MEGA BOSS APPROACHING!',
          color: '#f43f5e',
          life: 2.2,
          maxLife: 2.2,
          big: true,
        });
      }

      if (isRealtimeTeam) {
        if (wasStarter) {
          sim.teamStarterReadyPlayers[myId] = true;
          pendingStarterReadyRef.current = true;
          sim.forceHeroSync = true;
          const connectedPeers = roomPlayersRef.current.filter((p) => p.connected && p.id !== myId);
          const allStartersDone = connectedPeers.every((p) => sim.teamStarterReadyPlayers[p.id]);
          if (isHostRef.current) {
            if (allStartersDone) {
              sim.teamStarterHold = false;
              sim.forceWorldSync = true;
              sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 1.4);
              setOverlay('PLAYING');
              return;
            }
            sim.teamStarterHold = true;
            sim.forceWorldSync = true;
            setTeamWaitKind('starter');
            setOverlay('TEAM_WAIT');
            return;
          }
          if (sim.teamStarterHold && !allStartersDone) {
            setTeamWaitKind('starter');
            setOverlay('TEAM_WAIT');
            return;
          }
          sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 1.4);
          setOverlay('PLAYING');
          return;
        }

        const epoch = Math.max(sim.localTeamQuizEpoch, sim.teamQuizEpoch);
        sim.teamReadyPlayers[myId] = Math.max(sim.teamReadyPlayers[myId] || 0, epoch);
        pendingTeamReadyEpochRef.current = epoch;
        sim.forceHeroSync = true;

        if (isHostRef.current) {
          const alivePeers = roomPlayersRef.current.filter((p) => {
            if (!p.connected || p.id === myId) return false;
            const rh = remoteHeroesRef.current.get(p.id);
            return !rh || rh.hp > 0;
          });
          const allReady = alivePeers.every((p) => (sim.teamReadyPlayers[p.id] || 0) >= sim.teamQuizEpoch);
          if (allReady) {
            sim.teamQuizActive = false;
            sim.teamResumeEpoch = sim.teamQuizEpoch;
            if (sim.overdrive && !sim.megaBossPhase && !sim.endlessMode) {
              sim.overdriveUpgradesTaken += 1;
            }
            sim.forceWorldSync = true;
            sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 1.6);
            spawnResumeShockwave(190, 24);
            setOverlay('PLAYING');
            return;
          }
          setTeamWaitKind('quiz');
          setOverlay('TEAM_WAIT');
          return;
        }

        if (sim.teamQuizActive && sim.teamResumeEpoch < epoch) {
          setTeamWaitKind('quiz');
          setOverlay('TEAM_WAIT');
          return;
        }
        sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 1.6);
        spawnResumeShockwave(190, 24);
        setOverlay('PLAYING');
        return;
      }

      sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 1.2);
      if (!wasStarter) {
        spawnResumeShockwave(190, 24);
        sim.quizCooldownTimer = 7.5;
      }

      if (!sim.upgradesCompleted && sim.pendingUpgrades > 0 && sim.quizCooldownTimer <= 0) {
        sim.pendingUpgrades -= 1;
        if (brawlDeck.length > 0) {
          if (shuffledBrawlDeckRef.current.length !== brawlDeck.length) {
            shuffledBrawlDeckRef.current = orderBrawlDeck(brawlDeck);
            questionCursorRef.current = 0;
          }
          const deckList = shuffledBrawlDeckRef.current;
          if (questionCursorRef.current > 0 && questionCursorRef.current % deckList.length === 0) {
            shuffledBrawlDeckRef.current = orderBrawlDeck(brawlDeck);
          }
          const idx = questionCursorRef.current % shuffledBrawlDeckRef.current.length;
          questionCursorRef.current += 1;
          const rawQ = shuffledBrawlDeckRef.current[idx];
          const prevOrder = lastChoiceOrderRef.current.get(rawQ.id) || rawQ.choices;
          const shuffledChoices = rawQ.choices
            ? shuffleMcqChoices(rawQ.choices, prevOrder)
            : undefined;
          if (shuffledChoices) lastChoiceOrderRef.current.set(rawQ.id, shuffledChoices);
          const nextQ = shuffledChoices ? { ...rawQ, choices: shuffledChoices } : rawQ;
          setActiveQuestion(nextQ);
          prepareBrawlQuestionPresentation(nextQ);
          setTypedAnswer('');
          setAnswerFeedback(null);
          setSubmittingAnswer(false);
          setOverlay('LEVEL_UP_QUIZ');
          return;
        }
        const nextPicks = pickThreeUpgradeOptions();
        if (nextPicks.length > 0) {
          setUpgradeOptions(nextPicks);
          setOverlay('LEVEL_UP');
          return;
        }
        sim.upgradesCompleted = true;
        sim.pendingUpgrades = 0;
      }

      setOverlay('PLAYING');
    },
    [
      OFFENSIVE_STARTERS,
      brawlDeck,
      orderBrawlDeck,
      pickThreeUpgradeOptions,
      prepareBrawlQuestionPresentation,
      spawnResumeShockwave,
    ]
  );

  const presentNextDeckQuestion = useCallback(
    (syncedEpoch?: number) => {
      if (!brawlDeck.length) return null;
      let rawQ: QuizBrawlQuestion;
      if (typeof syncedEpoch === 'number' && syncedEpoch > 0) {
        const idx = (syncedEpoch - 1) % brawlDeck.length;
        questionCursorRef.current = Math.max(questionCursorRef.current, syncedEpoch);
        rawQ = brawlDeck[idx];
      } else {
        if (shuffledBrawlDeckRef.current.length !== brawlDeck.length) {
          shuffledBrawlDeckRef.current = orderBrawlDeck(brawlDeck);
          questionCursorRef.current = 0;
        }
        if (
          questionCursorRef.current > 0 &&
          questionCursorRef.current % shuffledBrawlDeckRef.current.length === 0
        ) {
          shuffledBrawlDeckRef.current = orderBrawlDeck(brawlDeck);
        }
        const idx = questionCursorRef.current % shuffledBrawlDeckRef.current.length;
        questionCursorRef.current += 1;
        rawQ = shuffledBrawlDeckRef.current[idx];
      }
      const prevOrder = lastChoiceOrderRef.current.get(rawQ.id) || rawQ.choices;
      const shuffledChoices = rawQ.choices
        ? shuffleMcqChoices(rawQ.choices, prevOrder)
        : undefined;
      if (shuffledChoices) lastChoiceOrderRef.current.set(rawQ.id, shuffledChoices);
      return shuffledChoices ? { ...rawQ, choices: shuffledChoices } : rawQ;
    },
    [brawlDeck, orderBrawlDeck]
  );

  const openQuizModal = useCallback(
    (syncedEpoch?: number) => {
      const nextQ = presentNextDeckQuestion(syncedEpoch);
      if (!nextQ) {
        triggerUpgradeChoice();
        return;
      }
      setActiveQuestion(nextQ);
      prepareBrawlQuestionPresentation(nextQ);
      setTypedAnswer('');
      setAnswerFeedback(null);
      setSubmittingAnswer(false);
      audioRef.current?.play('levelup', mutedRef.current);
      setOverlay('LEVEL_UP_QUIZ');
    },
    [prepareBrawlQuestionPresentation, presentNextDeckQuestion, triggerUpgradeChoice]
  );

  const handleRestartSoloRun = useCallback(() => {
    const sim = simRef.current;
    sim.hero = {
      x: initialHeroPos.x,
      y: initialHeroPos.y,
      vx: 0,
      vy: 0,
      radius: 22,
      hp: 100,
      maxHp: 100,
      xp: 0,
      xpInLevel: 0,
      level: 1,
      kills: 0,
      aimAngle: 0,
      moveAngle: 0,
      dashTimer: 0,
      dashCooldown: 0,
      dashVx: 0,
      dashVy: 0,
      invulnTimer: 0.8,
      walkPhase: 0,
      facing: 1,
    };
    sim.abilities = {
      slash: 0,
      bolt: 0,
      orbit: 0,
      lightning: 0,
      nova: 0,
      shuriken: 0,
      poison: 0,
      laser: 0,
      hammer: 0,
      drones: 0,
      magnet: 0,
      harpoon: 0,
      chrono: 0,
      decoy: 0,
      prism: 0,
      sawblade: 0,
      pyrojet: 0,
    };
    sim.cooldowns = {
      slash: 0,
      bolt: 0,
      lightning: 0,
      nova: 0,
      shuriken: 0,
      poison: 0,
      laser: 0,
      hammer: 0,
      harpoon: 0,
      chrono: 0,
      decoy: 0,
      prism: 0,
      sawblade: 0,
      pyrojet: 0,
      dronesPulse: 0,
      droneRocketPulse: 1.4,
      orbitPulse: 3.5,
      magnetPulse: 14,
      aegisTimer: 0,
    };
    sim.aegisReady = false;
    sim.orbitAngle = 0;
    sim.adrenalineTimer = 0;
    sim.frenzyTimer = 0;
    sim.boltHasteTimer = 0;
    sim.boltHealCooldown = 0;
    sim.prismCycleIndex = 0;
    sim.laserSpinAngle = 0;
    sim.comboCount = 0;
    sim.comboTimer = 0;
    sim.maxCombo = 0;
    sim.runTimeSec = 0;
    sim.totalHealthLost = 0;
    sim.heroCurrentMoveSpeed = 242;
    sim.buildMods = {
      dmgMult: 1,
      moveSpeedMult: 1,
      bonusProjectiles: 0,
      spreadRad: 0,
      aoeMult: 1,
      pierceBonus: 0,
      attackRateMult: 1,
      bossDmgMult: 1,
      damageTakenMult: 1,
      critBonus: 0,
      kineticMomentum: false,
      chaosRoulette: false,
      kineticAftershock: false,
      arcaneEcho: false,
      entropyStorm: false,
      quantumFlux: false,
      temporalDilation: false,
      gravitySingularity: false,
      spectralMirror: false,
      hyperDrive: false,
      prismaticChain: false,
      lootGoblinFrenzy: false,
      supernovaResonance: false,
      orbitalSatellites: false,
      vampiricBlood: false,
      takenTradeoffs: [],
      takenWildcards: [],
    };
    sim.momentumCharge = 0;
    sim.arcaneEchoCooldown = 0;
    sim.chaosWeapon = null;
    sim.chaosTimer = 0;
    sim.quantumPhase = 'colossus';
    sim.quantumTimer = 8;
    sim.gravityTimer = 11;
    sim.hyperDriveTimer = 15;
    sim.hyperDriveActive = 0;
    sim.entropyPulseTimer = 1.0;
    sim.cloneAttackTimer = 0.78;
    sim.spectralShotToggle = false;
    sim.lootGoblinTimer = 16;
    sim.goldenFrenzyTimer = 0;
    sim.supernovaKills = 0;
    sim.supernovaBossTimer = 6;
    sim.vampiricCritTimer = 0;
    sim.satelliteAngle = 0;
    sim.quizCooldownTimer = 0;
    sim.dashHitUids = [];
    sim.dashTrailTimer = 0;
    sim.victoryAchieved = false;
    sim.endlessMode = false;
    sim.upgradesCompleted = false;
    sim.overdriveElapsed = 0;
    sim.overdriveUpgradesTaken = 0;
    sim.megaBossPhase = false;
    sim.megaBossSpawned = false;
    sim.omegaOverdrive = false;
    sim.omegaElapsed = 0;
    sim.omegaBossTimer = 0;
    sim.omegaBannerTimer = 0;
    sim.novaEchoTimer = 0;
    sim.novaEchoRadius = 0;
    sim.novaEchoDmg = 0;
    sim.runeSpawnTimer = 22;
    sim.barrelSpawnTimer = 10;
    sim.chestSpawnTimer = 36;
    sim.overdriveBannerTimer = 0;
    sim.finalBossSpawned = false;
    sim.decoys = [];
    sim.prisms = [];
    sim.harpoons = [];
    sim.hazards = [];
    sim.runes = [];
    sim.barrels = [];
    sim.chests = [];
    sim.overdrive = false;
    sim.wave = 1;
    sim.waveTimer = 26;
    sim.spawnAccum = 0;
    sim.bossSpawnedForWave = 0;
    sim.stillTimer = 0;
    sim.cameraX = initialHeroPos.x;
    sim.cameraY = initialHeroPos.y;
    sim.shakeTimer = 0;
    sim.shakePower = 0;
    sim.monsters = [];
    sim.projectiles = [];
    sim.slashes = [];
    sim.bolts = [];
    sim.novas = [];
    sim.groundZones = [];
    sim.lasers = [];
    sim.hammers = [];
    sim.crystals = [];
    sim.dmgTexts = [];
    sim.particles = [];
    sim.afterImages = [];
    sim.pendingUpgrades = 0;
    sim.teamQuizActive = false;
    sim.teamQuizEpoch = 0;
    sim.teamResumeEpoch = 0;
    sim.localTeamQuizEpoch = 0;
    sim.teamStarterHold = connectedCountRef.current > 1 && brawlModeRef.current !== 'compete';
    sim.teamReadyPlayers = {};
    sim.teamStarterReadyPlayers = {};
    sim.forceWorldSync = false;
    sim.forceHeroSync = false;
    sim.lastSentAbilitySig = '';
    sim.lastAbilitySentAt = 0;
    sim.dashStrikeBuffTimer = 0;
    shuffledBrawlDeckRef.current = brawlDeckRef.current.length > 0 ? cryptoShuffle(brawlDeckRef.current) : [];
    questionCursorRef.current = 0;
    questionsAnsweredRef.current = 0;
    lastChoiceOrderRef.current.clear();

    setAbilitiesState({
      slash: 0,
      bolt: 0,
      orbit: 0,
      lightning: 0,
      nova: 0,
      shuriken: 0,
      poison: 0,
      laser: 0,
      hammer: 0,
      drones: 0,
      magnet: 0,
      harpoon: 0,
      chrono: 0,
      decoy: 0,
      prism: 0,
      sawblade: 0,
      pyrojet: 0,
    });
    setActiveTradeoffs([]);
    setActiveWildcards([]);
    setUpgradeOptions(
      cryptoShuffle(OFFENSIVE_STARTERS)
        .slice(0, 3)
        .map((abilityId) => ({ kind: 'ability', abilityId }))
    );
    setActiveQuestion(null);
    setAnswerFeedback(null);
    setReviveCorrectCount(0);
    setCanReviveRun(false);
    setSpectating(false);
    setPaused(false);
    setOverlay('STARTER_PICK');
  }, [initialHeroPos, OFFENSIVE_STARTERS]);

  const handleContinueEndless = useCallback(() => {
    const sim = simRef.current;
    sim.endlessMode = true;
    sim.megaBossPhase = false;
    sim.overdriveElapsed = 0;
    sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 2.0);
    spawnResumeShockwave(250, 40);
    setOverlay('PLAYING');
  }, [spawnResumeShockwave]);

  const handleTriggerDash = useCallback(() => {
    if (overlayRef.current !== 'PLAYING' || pausedRef.current) return;
    const sim = simRef.current;
    if (sim.hero.dashCooldown > 0 || sim.hero.dashTimer > 0) return;

    // Mirage Decoy Lv.3 Dynamic Evasion: dashing leaves an emergency decoy at takeoff
    if (sim.abilities.decoy >= 3) {
      const decoyLvl = sim.abilities.decoy;
      sim.decoys.push({
        id: sim.nextUid++,
        x: sim.hero.x,
        y: sim.hero.y,
        hp: 120 + decoyLvl * 50,
        maxHp: 120 + decoyLvl * 50,
        life: 5.0,
        maxLife: 5.0,
        shootTimer: 0,
        isSuper: decoyLvl >= 5,
      });
      audioRef.current?.play('decoy', mutedRef.current);
    }

    let dx = 0;
    let dy = 0;
    const keys = keysRef.current;
    if (keys.has('w') || keys.has('arrowup')) dy -= 1;
    if (keys.has('s') || keys.has('arrowdown')) dy += 1;
    if (keys.has('a') || keys.has('arrowleft')) dx -= 1;
    if (keys.has('d') || keys.has('arrowright')) dx += 1;
    if (dx === 0 && dy === 0 && (Math.abs(pointerRef.current.joyDx) > 4 || Math.abs(pointerRef.current.joyDy) > 4)) {
      dx = pointerRef.current.joyDx;
      dy = pointerRef.current.joyDy;
    }
    if (dx === 0 && dy === 0) {
      dx = Math.cos(sim.hero.moveAngle);
      dy = Math.sin(sim.hero.moveAngle);
    }
    const len = Math.hypot(dx, dy) || 1;
    sim.hero.moveAngle = Math.atan2(dy, dx);
    sim.hero.dashVx = (dx / len) * 720;
    sim.hero.dashVy = (dy / len) * 720;
    sim.hero.dashTimer = 0.18;
    const comboCdMult = sim.comboCount >= 25 ? 0.75 : 1;
    const aftershockCdMult = sim.buildMods.kineticAftershock ? 0.7 : 1;
    sim.hero.dashCooldown = DASH_COOLDOWN_SEC * comboCdMult * aftershockCdMult;
    sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 0.34);

    // Wild Card: Kinetic Aftershock drops 3 Cryo-Shock Mines along takeoff trajectory
    if (sim.buildMods.kineticAftershock) {
      const mineDmg = Math.round(58 + sim.hero.level * 7);
      for (let mi = 0; mi < 3; mi++) {
        const mx = clamp(sim.hero.x + (dx / len) * (mi * 44), ARENA_MARGIN + 36, WORLD_W - ARENA_MARGIN - 36);
        const my = clamp(sim.hero.y + (dy / len) * (mi * 44), ARENA_MARGIN + 36, WORLD_H - ARENA_MARGIN - 36);
        sim.groundZones.push({
          id: sim.nextUid++,
          x: mx,
          y: my,
          radius: 48 * sim.buildMods.aoeMult,
          life: 2.2,
          maxLife: 2.2,
          color: '#38bdf8',
          kind: 'static',
          dps: 14,
          tickTimer: 0,
          slowMult: 0.55,
          implodeDmg: mineDmg,
          detonateOnTouch: true,
        });
      }
    }

    const hasMoveWeapon =
      sim.abilities.slash > 0 ||
      sim.abilities.hammer > 0 ||
      sim.abilities.sawblade > 0 ||
      sim.abilities.pyrojet > 0 ||
      sim.chaosWeapon === 'slash' ||
      sim.chaosWeapon === 'hammer' ||
      sim.chaosWeapon === 'sawblade' ||
      sim.chaosWeapon === 'pyrojet';
    if (hasMoveWeapon) {
      sim.dashStrikeBuffTimer = 0.55;
    }

    sim.dashHitUids = [];
    sim.dashTrailTimer = 0;
    sim.forceHeroSync = true;
    audioRef.current?.play('dash', mutedRef.current);
  }, []);

  const handleHostForceResumeTeam = useCallback(() => {
    if (!isHostRef.current) return;
    const sim = simRef.current;
    if (teamWaitKindRef.current === 'starter') {
      sim.teamStarterHold = false;
    } else {
      sim.teamQuizActive = false;
      sim.teamResumeEpoch = sim.teamQuizEpoch;
      if (sim.overdrive && !sim.megaBossPhase && !sim.endlessMode) {
        sim.overdriveUpgradesTaken += 1;
      }
    }
    sim.forceWorldSync = true;
    sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 1.6);
    spawnResumeShockwave(190, 24);
    setOverlay('PLAYING');
  }, [spawnResumeShockwave]);

  const submitAnswerChoice = useCallback(
    async (
      chosenText: string,
      opts?: { answerMode?: QuizAnswerMode; blankParts?: string[]; stageTested?: AdaptiveStage }
    ) => {
      if (!activeQuestion || submittingAnswer || answerFeedback) return;
      const clean = chosenText.trim();
      if (!clean) return;
      setSubmittingAnswer(true);
      try {
        const elapsedMs = Math.max(300, Date.now() - questionShownAtRef.current);
        const res = await onSubmitBrawlAnswer(activeQuestion, clean, {
          ...opts,
          elapsedMs,
        });
        setAnswerFeedback(res);
        questionsAnsweredRef.current += 1;
        audioRef.current?.play(res.correct ? 'correct' : 'wrong', mutedRef.current);

        if (overlayRef.current === 'REVIVE_QUIZ') {
          if (res.correct) {
            setReviveCorrectCount((c) => c + 1);
          }
        } else {
          const sim = simRef.current;
          if (res.correct && sim.hero.hp > 0) {
            const healAmt = getQuizHealAmount(difficultyRef.current);
            if (healAmt > 0) {
              sim.hero.hp = Math.min(sim.hero.maxHp, sim.hero.hp + healAmt);
            }
            sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 1.5);
          }
        }
      } finally {
        setSubmittingAnswer(false);
      }
    },
    [activeQuestion, submittingAnswer, answerFeedback, onSubmitBrawlAnswer]
  );

  const retryLevelUpQuestion = useCallback(() => {
    const nextQ = presentNextDeckQuestion();
    if (!nextQ) {
      triggerUpgradeChoice();
      return;
    }
    setActiveQuestion(nextQ);
    prepareBrawlQuestionPresentation(nextQ);
    setTypedAnswer('');
    setAnswerFeedback(null);
    setSubmittingAnswer(false);
  }, [prepareBrawlQuestionPresentation, presentNextDeckQuestion, triggerUpgradeChoice]);

  const continueAfterQuiz = useCallback(() => {
    const wasCorrect = Boolean(answerFeedback?.correct);
    setActiveQuestion(null);
    setAnswerFeedback(null);

    if (wasCorrect) {
      triggerUpgradeChoice();
      return;
    }

    const sim = simRef.current;
    const myId = playerIdRef.current || 'hero';
    const isRealtimeTeam = Boolean(
      coopChannelRef.current?.isRealtimeServer &&
        connectedCountRef.current > 1 &&
        brawlModeRef.current === 'collab'
    );
    if (isRealtimeTeam) {
      const epoch = Math.max(sim.localTeamQuizEpoch, sim.teamQuizEpoch);
      sim.teamReadyPlayers[myId] = Math.max(sim.teamReadyPlayers[myId] || 0, epoch);
      pendingTeamReadyEpochRef.current = epoch;
      sim.forceHeroSync = true;
      if (isHostRef.current) {
        const alivePeers = roomPlayersRef.current.filter((p) => {
          if (!p.connected || p.id === myId) return false;
          const rh = remoteHeroesRef.current.get(p.id);
          return !rh || rh.hp > 0;
        });
        const allReady = alivePeers.every((p) => (sim.teamReadyPlayers[p.id] || 0) >= sim.teamQuizEpoch);
        if (allReady) {
          sim.teamQuizActive = false;
          sim.teamResumeEpoch = sim.teamQuizEpoch;
          if (sim.overdrive && !sim.megaBossPhase && !sim.endlessMode) {
            sim.overdriveUpgradesTaken += 1;
          }
          sim.forceWorldSync = true;
          sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 1.5);
          spawnResumeShockwave(160, 15);
          setOverlay('PLAYING');
          return;
        }
        setTeamWaitKind('quiz');
        setOverlay('TEAM_WAIT');
        return;
      }
      if (sim.teamQuizActive && sim.teamResumeEpoch < epoch) {
        setTeamWaitKind('quiz');
        setOverlay('TEAM_WAIT');
        return;
      }
    }

    sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 1.2);
    sim.quizCooldownTimer = 7.5;
    spawnResumeShockwave(160, 15);
    setOverlay('PLAYING');
  }, [answerFeedback, spawnResumeShockwave, triggerUpgradeChoice]);

  const startReviveTrial = useCallback(() => {
    const isCollabTeam = connectedCountRef.current > 1 && brawlModeRef.current === 'collab';
    const target = isCollabTeam ? 3 : 5;
    const nextQ = presentNextDeckQuestion();
    if (!nextQ) return;
    setReviveTargetCount(target);
    setReviveCorrectCount(0);
    setSpectating(false);
    setActiveQuestion(nextQ);
    prepareBrawlQuestionPresentation(nextQ);
    setTypedAnswer('');
    setAnswerFeedback(null);
    setSubmittingAnswer(false);
    audioRef.current?.play('levelup', mutedRef.current);
    setOverlay('REVIVE_QUIZ');
  }, [prepareBrawlQuestionPresentation, presentNextDeckQuestion]);

  const nextReviveQuestion = useCallback(() => {
    const nextQ = presentNextDeckQuestion();
    if (!nextQ) return;
    setActiveQuestion(nextQ);
    prepareBrawlQuestionPresentation(nextQ);
    setTypedAnswer('');
    setAnswerFeedback(null);
    setSubmittingAnswer(false);
  }, [prepareBrawlQuestionPresentation, presentNextDeckQuestion]);

  const completeRevive = useCallback(() => {
    const sim = simRef.current;
    sim.hero.hp = Math.max(55, Math.round(sim.hero.maxHp * 0.7));
    sim.hero.invulnTimer = 3.0;
    sim.hero.vx = 0;
    sim.hero.vy = 0;
    sim.stillTimer = 0;
    // Clear enemy bullets near hero so revive isn't immediately clipped
    sim.projectiles = sim.projectiles.filter(
      (p) => !p.fromEnemy || Math.hypot(p.x - sim.hero.x, p.y - sim.hero.y) > 280
    );
    spawnResumeShockwave(220, 20);
    sim.dmgTexts.push({
      x: sim.hero.x,
      y: sim.hero.y - 42,
      vy: -34,
      text: 'REVIVED!',
      color: '#34d399',
      life: 1.4,
      maxLife: 1.4,
      big: true,
    });
    setActiveQuestion(null);
    setAnswerFeedback(null);
    setReviveCorrectCount(0);
    setCanReviveRun(false);
    setSpectating(false);
    audioRef.current?.play('evolution', mutedRef.current);
    setOverlay('PLAYING');
  }, [spawnResumeShockwave]);

  // Global keyboard shortcuts inside Monster Brawl
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isActiveTabRef.current) return;
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');

      if (overlayRef.current === 'STARTER_PICK' || overlayRef.current === 'LEVEL_UP') {
        if (['1', '2', '3'].includes(e.key)) {
          const idx = Number(e.key) - 1;
          if (upgradeOptions[idx]) {
            e.preventDefault();
            applyUpgradeOption(upgradeOptions[idx]);
          }
        }
        return;
      }

      if (overlayRef.current === 'LEVEL_UP_QUIZ') {
        if (answerFeedback && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          if (!answerFeedback.correct) {
            retryLevelUpQuestion();
          } else {
            continueAfterQuiz();
          }
          return;
        }
        if (!inInput && !answerFeedback && activePresentation.mode === 'mcq' && activeQuestion?.choices?.length) {
          const mapIdx =
            e.key === '1'
              ? 0
              : e.key === '2'
              ? 1
              : e.key === '3'
              ? 2
              : e.key === '4'
              ? 3
              : -1;
          if (mapIdx >= 0 && activeQuestion.choices[mapIdx]) {
            e.preventDefault();
            void submitAnswerChoice(activeQuestion.choices[mapIdx], { answerMode: 'mcq', stageTested: 1 });
          }
        }
        return;
      }

      if (overlayRef.current === 'REVIVE_QUIZ') {
        if (answerFeedback && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          if (reviveCorrectCount >= reviveTargetCount) {
            completeRevive();
          } else {
            nextReviveQuestion();
          }
          return;
        }
        if (!inInput && !answerFeedback && activePresentation.mode === 'mcq' && activeQuestion?.choices?.length) {
          const mapIdx =
            e.key === '1'
              ? 0
              : e.key === '2'
              ? 1
              : e.key === '3'
              ? 2
              : e.key === '4'
              ? 3
              : -1;
          if (mapIdx >= 0 && activeQuestion.choices[mapIdx]) {
            e.preventDefault();
            void submitAnswerChoice(activeQuestion.choices[mapIdx], { answerMode: 'mcq', stageTested: 1 });
          }
        }
        return;
      }

      if (overlayRef.current === 'GAME_OVER' || overlayRef.current === 'VICTORY' || inInput) return;

      const lower = e.key.toLowerCase();
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(lower)) {
        keysRef.current.add(lower);
        if (lower.startsWith('arrow')) e.preventDefault();
      } else if (e.key === ' ' || e.key === 'Shift') {
        e.preventDefault();
        handleTriggerDash();
      } else if (lower === 'p') {
        setPaused((p) => !p);
      } else if (lower === 'f') {
        e.preventDefault();
        toggleFullscreen();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.key.toLowerCase());
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    upgradeOptions,
    applyUpgradeOption,
    answerFeedback,
    activeQuestion,
    activePresentation.mode,
    submitAnswerChoice,
    retryLevelUpQuestion,
    continueAfterQuiz,
    reviveCorrectCount,
    reviveTargetCount,
    nextReviveQuestion,
    completeRevive,
    handleTriggerDash,
    toggleFullscreen,
  ]);

  const openQuizModalRef = useRef(openQuizModal);
  openQuizModalRef.current = openQuizModal;
  const triggerUpgradeChoiceRef = useRef(triggerUpgradeChoice);
  triggerUpgradeChoiceRef.current = triggerUpgradeChoice;

  // Core 60fps Game Loop (Supports Solo, Co-op Host Authority, and Co-op Guest Sync)
  useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();
    let hudSyncTimer = 0;
    let lastHudSig = '';
    let avgFrameMs = 16.7;
    let adaptiveDprCap = 1.5;
    let slowFrameStreak = 0;
    let lastStaticDrawAt = 0;
    let lastDrawnWorldBg: HTMLCanvasElement | null = null;
    const visibleMonstersBuf: MonsterEntity[] = [];

    const grantHeroXp = (amount: number) => {
      if (amount <= 0) return;
      const sim = simRef.current;
      const cCountNow = connectedCountRef.current;
      const useTeamCurve = cCountNow > 1 && brawlModeRef.current === 'collab';
      const xpReqFor = (lvl: number) =>
        useTeamCurve ? teamXpRequiredForLevel(lvl, cCountNow) : xpRequiredForLevel(lvl);
      const comboMult =
        sim.comboCount >= 50
          ? 1.35
          : sim.comboCount >= 25
          ? 1.2
          : sim.comboCount >= 10
          ? 1.1
          : 1;
      const impXpBonus =
        difficultyRef.current === 'impossible' && sim.abilities.magnet >= 4 ? 1.2 : 1;
      const goblinXpBonus = sim.buildMods.lootGoblinFrenzy ? 1.15 : 1;
      const scaledAmount = Math.max(1, Math.round(amount * comboMult * impXpBonus * goblinXpBonus));
      sim.hero.xp += scaledAmount;
      sim.hero.xpInLevel += scaledAmount;
      while (sim.hero.xpInLevel >= xpReqFor(sim.hero.level)) {
        sim.hero.xpInLevel -= xpReqFor(sim.hero.level);
        sim.hero.level += 1;
        if (!sim.upgradesCompleted) {
          sim.pendingUpgrades += 1;
        }
      }
    };

    const spawnMonster = (
      wave: number,
      forceBoss = false,
      isFinalBoss = false,
      isOmegaBoss = false,
      megaIndex = 0,
      megaTotal = 1
    ) => {
      const sim = simRef.current;
      const diff = difficultyRef.current;
      const isCollabMode = brawlModeRef.current === 'collab';
      const scale = computeBrawlScale(diff, isCollabMode ? connectedCountRef.current : 1);
      const prof = scale.profile;

      let kind: MonsterArchetypeId = 'slime';
      if (isOmegaBoss) {
        const bossKinds: MonsterArchetypeId[] = ['titan', 'juggernaut', 'drake', 'golem'];
        kind = bossKinds[Math.floor(Math.random() * bossKinds.length)];
      } else if (forceBoss || isFinalBoss) {
        kind = 'titan';
      } else {
        const eligible: MonsterArchetypeId[] = ['slime'];
        if (wave >= prof.unlockImpWave) eligible.push('imp');
        if (wave >= prof.unlockSwarmerWave) eligible.push('swarmer');
        if (wave >= prof.unlockGolemWave) eligible.push('golem');
        if (wave >= prof.unlockStalkerWave) eligible.push('stalker');
        if (wave >= prof.unlockDrakeWave) eligible.push('drake');
        if (wave >= prof.unlockJuggernautWave) eligible.push('juggernaut');
        const roll = Math.random();
        if (eligible.length === 1) kind = 'slime';
        else if (roll < 0.24) kind = 'slime';
        else kind = eligible[Math.floor(Math.random() * eligible.length)];
      }

      const arch = MONSTER_ARCHETYPES[kind];

      // Pick a random active (alive & non-shielded) player anchor in shared Collab mode
      const anchors: Array<{ x: number; y: number }> = [];
      if (overlayRef.current === 'PLAYING' && sim.hero.hp > 0) {
        anchors.push({ x: sim.hero.x, y: sim.hero.y });
      }
      if (isCollabMode) {
        for (const rh of remoteHeroesRef.current.values()) {
          if (!rh.shielded && rh.hp > 0) anchors.push({ x: rh.x, y: rh.y });
        }
      }
      const anchor =
        anchors.length > 0
          ? anchors[Math.floor(Math.random() * anchors.length)]
          : { x: sim.hero.x, y: sim.hero.y };

      const baseAngle =
        isFinalBoss && !isOmegaBoss
          ? (megaIndex * Math.PI * 2) / Math.max(1, megaTotal) + 0.35
          : Math.random() * Math.PI * 2;
      const packSize = !forceBoss && !isFinalBoss && kind === 'swarmer' ? 3 : 1;

      for (let packIdx = 0; packIdx < packSize; packIdx++) {
        const angle = baseAngle + (packIdx - (packSize - 1) / 2) * 0.16;
        const spawnDist = isFinalBoss && !isOmegaBoss ? 360 : forceBoss || isFinalBoss ? 320 : 420 + Math.random() * 190;
        const sx = clamp(
          anchor.x + Math.cos(angle) * spawnDist,
          ARENA_MARGIN + arch.radius,
          WORLD_W - ARENA_MARGIN - arch.radius
        );
        const sy = clamp(
          anchor.y + Math.sin(angle) * spawnDist,
          ARENA_MARGIN + arch.radius,
          WORLD_H - ARENA_MARGIN - arch.radius
        );

        // Roll Elite monster starting Wave 3+ (higher chance in late waves & Overdrive; never on fragile swarmers)
        const eliteChance =
          !forceBoss && !isFinalBoss && kind !== 'swarmer' && wave >= 3
            ? (sim.overdrive ? 0.28 : 0.1) + Math.min(0.14, (wave - 3) * 0.02)
            : 0;
        const isElite = Math.random() < eliteChance;
        const eliteTraits: Array<'berserk' | 'shield' | 'volatile' | 'vortex'> = [
          'berserk',
          'shield',
          'volatile',
          'vortex',
        ];
        const eliteTrait = isElite
          ? eliteTraits[Math.floor(Math.random() * eliteTraits.length)]
          : undefined;

        const waveHpScale =
          (1 + (wave - 1) * 0.28) *
          (sim.overdrive ? 1 + Math.max(0, sim.overdriveElapsed / 25) * 0.45 : 1);
        const omegaHpMult = sim.omegaOverdrive
          ? 12 * Math.pow(1.65, sim.omegaElapsed / 6)
          : 1;
        const omegaDmgMult = sim.omegaOverdrive ? 2.1 + sim.omegaElapsed * 0.14 : 1;
        const omegaSpdMult = sim.omegaOverdrive
          ? 1.42 + Math.min(0.85, sim.omegaElapsed * 0.035)
          : 1;
        let hp = Math.max(
          8,
          Math.round(arch.baseHp * waveHpScale * scale.hpMult * (isElite ? 1.9 : 1) * omegaHpMult)
        );
        if (forceBoss && !isFinalBoss && !isOmegaBoss) {
          hp = Math.round(hp * 2.65 * (1 + Math.max(0, sim.hero.level - 2) * 0.16));
        }
        let speed =
          arch.baseSpeed *
          (1 + Math.min(0.55, (wave - 1) * 0.05)) *
          scale.speedMult *
          (sim.overdrive ? 1.2 : 1) *
          omegaSpdMult;
        if (
          !isFinalBoss &&
          !isOmegaBoss &&
          !sim.overdrive &&
          diff === 'impossible' &&
          (kind === 'imp' || kind === 'swarmer' || kind === 'stalker')
        ) {
          speed = Math.min(speed, 224);
        }
        let damage = Math.max(
          5,
          Math.round(
            arch.damage *
              (1 + (wave - 1) * 0.1) *
              scale.damageMult *
              (isElite ? 1.25 : 1) *
              omegaDmgMult
          )
        );
        let xpValue = Math.max(
          4,
          Math.round(
            arch.xpValue *
              (1 + Math.min(0.6, (wave - 1) * 0.06)) *
              prof.xpGainMult *
              (isElite ? 1.7 : 1)
          )
        );

        const isMegaBoss = Boolean(isFinalBoss && !isOmegaBoss);
        let finalBossPowers: FinalBossPower[] | undefined;
        let megaPowerCooldown = isOmegaBoss ? 1.8 : 2.6;
        if (isMegaBoss) {
          finalBossPowers = [
            'meteor_barrage',
            'void_vortex',
            'bullet_nova',
            'blink_dash',
            'minion_summon',
          ];
          const megaHpDiffMult =
            diff === 'easy' ? 4.4 : diff === 'medium' ? 5.8 : diff === 'hard' ? 7.2 : 9.2;
          const megaLvlScale = 1 + Math.max(0, sim.hero.level - 25) * 0.08;
          const megaSpdDiffMult =
            diff === 'easy' ? 0.88 : diff === 'medium' ? 1.0 : diff === 'hard' ? 1.12 : 1.22;
          const megaDmgDiffMult =
            diff === 'easy' ? 0.72 : diff === 'medium' ? 0.95 : diff === 'hard' ? 1.15 : 1.32;
          megaPowerCooldown =
            diff === 'easy' ? 3.8 : diff === 'medium' ? 3.1 : diff === 'hard' ? 2.5 : 2.0;

          hp = Math.round(hp * megaHpDiffMult * megaLvlScale);
          speed *= megaSpdDiffMult;
          damage = Math.max(8, Math.round(damage * megaDmgDiffMult));
          xpValue *= 4;
        } else if (isOmegaBoss) {
          const allPowers: FinalBossPower[] = [
            'meteor_barrage',
            'void_vortex',
            'bullet_nova',
            'blink_dash',
            'minion_summon',
          ];
          finalBossPowers = cryptoShuffle(allPowers).slice(0, 4);
          hp = Math.round(hp * 5.6);
          speed *= 1.26;
          damage = Math.round(damage * 1.65);
          xpValue *= 3;
        } else if (forceBoss) {
          sim.dmgTexts.push({
            x: sim.hero.x,
            y: sim.hero.y - 54,
            vy: -24,
            text: `⚠ ${arch.name.toUpperCase()} BOSS INCOMING!`,
            color: '#fbbf24',
            life: 2.0,
            maxLife: 2.0,
            big: true,
          });
        }

        const eliteShield = eliteTrait === 'shield' ? Math.round(hp * 0.6) : 0;

        sim.monsters.push({
          uid: sim.nextUid++,
          kind,
          x: sx,
          y: sy,
          vx: 0,
          vy: 0,
          hp,
          maxHp: hp,
          speed,
          radius: isOmegaBoss
            ? Math.round(Math.max(arch.radius, 34) * 1.48)
            : isMegaBoss
            ? Math.round(arch.radius * 1.45)
            : isFinalBoss
            ? Math.round(arch.radius * 1.25)
            : isElite
            ? Math.round(arch.radius * 1.12)
            : arch.radius,
          damage,
          xpValue,
          flashTimer: 0,
          spawnTimer: forceBoss || isFinalBoss || isOmegaBoss ? 0.9 : 0.45,
          facing: sx > anchor.x ? -1 : 1,
          phaseOffset: isMegaBoss ? (megaIndex * Math.PI * 2) / Math.max(1, megaTotal) : Math.random() * Math.PI * 2,
          flankSign: isMegaBoss ? (megaIndex % 2 === 0 ? 1 : -1) : Math.random() < 0.5 ? 1 : -1,
          shootCooldown: arch.rangedFire
            ? (1.7 + Math.random() * 1.0) * prof.rangedCooldownMult
            : 999,
          isBoss: Boolean(arch.isBoss || isFinalBoss || isOmegaBoss),
          isFinalBoss: Boolean(isFinalBoss || isOmegaBoss),
          isMegaBoss,
          isOmegaBoss,
          finalBossPowers,
          bossPowerCooldown: isFinalBoss || isOmegaBoss ? megaPowerCooldown : undefined,
          isElite,
          eliteTrait,
          eliteShield: eliteShield || undefined,
          maxEliteShield: eliteShield || undefined,
          vortexTimer: eliteTrait === 'vortex' ? 3.5 : undefined,
        });
      }
    };

    const damageMonster = (
      m: MonsterEntity,
      dmg: number,
      kbX: number,
      kbY: number,
      crit = false,
      reportToHost = false,
      hitSource: 'single' | 'aoe' | 'neutral' = 'neutral'
    ) => {
      const sim = simRef.current;
      const mods = sim.buildMods;
      const diffWeaponMult = BRAWL_DIFFICULTIES[difficultyRef.current]?.playerDamageMult ?? 1;
      m.flashTimer = 0.12;
      let finalDmg = dmg * mods.dmgMult * diffWeaponMult;
      if (mods.quantumFlux && sim.quantumPhase === 'colossus') {
        finalDmg *= 1.38;
      }
      if (mods.kineticMomentum && sim.momentumCharge < 0.2) {
        finalDmg *= 0.7;
      }
      if (sim.goldenFrenzyTimer > 0) {
        finalDmg *= 1.25;
      }

      const isToughTarget =
        m.isBoss || m.isElite || m.kind === 'golem' || m.kind === 'juggernaut';
      const isSwarmTarget =
        m.kind === 'swarmer' || m.kind === 'slime' || m.kind === 'imp';

      // Single-Target vs Crowd Control tactical specialization
      if (hitSource === 'single') {
        if (isToughTarget) {
          finalDmg *= 1.28 * mods.bossDmgMult;
        }
      } else if (hitSource === 'aoe') {
        if (isSwarmTarget) {
          finalDmg *= 1.18;
        } else if (m.isBoss || m.kind === 'juggernaut') {
          finalDmg *= 0.78;
        } else if (m.kind === 'golem') {
          finalDmg *= 0.85;
        }
      } else if (isToughTarget) {
        finalDmg *= mods.bossDmgMult;
      }

      // Colossus Breaker synergy armor shred (+35% damage taken)
      if (m.armorBroken) {
        finalDmg *= 1.35;
      }

      // Wild Card & Pact bonus crit procs (Vampiric, Entropy Storm, Arcane Shockburst, Quantum Micro, Hyper-Drive, Kinetic Momentum)
      let effectiveCrit = crit;
      if (!effectiveCrit) {
        const bonusCritChance =
          mods.critBonus +
          (sim.vampiricCritTimer > 0 ? 0.3 : 0) +
          (mods.entropyStorm ? 0.15 : 0) +
          (mods.quantumFlux && sim.quantumPhase === 'micro' ? 0.15 : 0) +
          (mods.kineticMomentum ? 0.18 * sim.momentumCharge : 0) +
          (sim.hyperDriveActive > 0 ? 0.2 : 0);
        if (bonusCritChance > 0 && Math.random() < Math.min(0.75, bonusCritChance)) {
          effectiveCrit = true;
          finalDmg *= 1.35;
        }
      }

      // Venom Spore Lv.2 Corrosive Acid: +22% damage from ALL weapons while inside poison clouds
      if (sim.abilities.poison >= 2 && m.inPoisonZone) {
        finalDmg *= 1.22;
      }
      // Frost Orbitals Lv.2 Frostbite Brittle: +18% shatter damage on chilled foes
      if (sim.abilities.orbit >= 2 && m.slowTimer && m.slowTimer > 0) {
        finalDmg *= 1.18;
      }
      if (sim.frenzyTimer > 0) {
        finalDmg *= 1.18;
      }
      if (sim.comboCount >= 50) {
        finalDmg *= 1.1;
      }

      if (reportToHost) {
        pendingGuestHitsRef.current.push({
          uid: m.uid,
          dmg: Math.round(finalDmg),
          kbX: Math.round(kbX),
          kbY: Math.round(kbY),
          crit: effectiveCrit,
        });
      } else {
        m.lastHitByPlayerId = playerIdRef.current || 'hero';
        let remaining = finalDmg;
        if (m.eliteShield && m.eliteShield > 0) {
          const absorbed = Math.min(m.eliteShield, remaining);
          m.eliteShield -= absorbed;
          remaining -= absorbed;
        }
        m.hp -= remaining;
        const kbResist =
          m.kind === 'juggernaut'
            ? 0.04
            : m.isBoss
            ? 0.09
            : m.isElite
            ? 0.28
            : m.kind === 'golem'
            ? 0.2
            : m.kind === 'drake'
            ? 0.45
            : 0.62;
        const dimFactor = m.kbImmunity && m.kbImmunity > 0 ? 0.32 : 1.0;
        if (Math.hypot(kbX, kbY) > 10) {
          m.kbImmunity = 0.22;
        }
        m.vx += kbX * kbResist * dimFactor;
        m.vy += kbY * kbResist * dimFactor;
        const kbMag = Math.hypot(m.vx, m.vy);
        if (kbMag > 215 && (!m.yankTimer || m.yankTimer <= 0)) {
          m.vx = (m.vx / kbMag) * 215;
          m.vy = (m.vy / kbMag) * 215;
        }
      }

      const isCleanMode = cleanVfxRef.current;
      const maxDmgTexts = isCleanMode ? 16 : 36;
      const shouldShowDmgText =
        effectiveCrit ||
        m.isBoss ||
        (!isCleanMode &&
          (sim.dmgTexts.length < 18 || (finalDmg >= 28 && sim.dmgTexts.length < maxDmgTexts)));
      if (shouldShowDmgText) {
        if (sim.dmgTexts.length >= maxDmgTexts) {
          const nonBigIdx = sim.dmgTexts.findIndex((t) => !t.big);
          sim.dmgTexts.splice(nonBigIdx >= 0 ? nonBigIdx : 0, 1);
        }
        sim.dmgTexts.push({
          x: m.x + (Math.random() - 0.5) * 14,
          y: m.y - m.radius - 6,
          vy: -48,
          text: effectiveCrit ? `${Math.round(finalDmg)}!` : `${Math.round(finalDmg)}`,
          color: effectiveCrit ? '#fde047' : m.inPoisonZone && sim.abilities.poison >= 2 ? '#86efac' : '#f1f5f9',
          life: effectiveCrit ? 0.58 : 0.45,
          maxLife: effectiveCrit ? 0.58 : 0.45,
          big: effectiveCrit,
        });
      }

      if (effectiveCrit && finalDmg >= 55 && !reducedMotionRef.current && !isCleanMode) {
        sim.shakeTimer = Math.max(sim.shakeTimer, 0.05);
        sim.shakePower = Math.max(sim.shakePower, 1.8);
      }
      // Wild Card: Arcane Shockburst triggers a 105px AoE pulse on critical hits (with 0.28s ICD)
      if (effectiveCrit && mods.arcaneEcho && sim.arcaneEchoCooldown <= 0) {
        sim.arcaneEchoCooldown = 0.28;
        const burstRad = 105 * mods.aoeMult;
        const burstDmg = Math.round(32 + sim.hero.level * 4.5);
        sim.novas.push({
          x: m.x,
          y: m.y,
          maxRadius: burstRad,
          life: 0.24,
          maxLife: 0.24,
          color: '#a855f7',
        });
        for (const om of sim.monsters) {
          if (om.uid !== m.uid && om.spawnTimer <= 0 && om.hp > 0 && Math.hypot(om.x - m.x, om.y - m.y) <= burstRad + om.radius) {
            damageMonster(om, burstDmg, 0, 0, false, reportToHost, 'aoe');
          }
        }
      }
      audioRef.current?.play('hit', mutedRef.current);
    };

    const detonateBarrel = (idx: number, reportToHost = false) => {
      const sim = simRef.current;
      const b = sim.barrels[idx];
      if (!b) return;
      sim.barrels.splice(idx, 1);
      audioRef.current?.play('hazard', mutedRef.current);
      sim.novas.push({
        x: b.x,
        y: b.y,
        maxRadius: 175,
        life: 0.36,
        maxLife: 0.36,
        color: '#f97316',
      });
      for (let p = 0; p < 16; p++) {
        const pa = (p * Math.PI * 2) / 16 + Math.random() * 0.2;
        const ps = 90 + Math.random() * 170;
        sim.particles.push({
          x: b.x,
          y: b.y,
          vx: Math.cos(pa) * ps,
          vy: Math.sin(pa) * ps,
          size: 5,
          color: p % 3 === 0 ? '#facc15' : p % 3 === 1 ? '#fb923c' : '#f43f5e',
          life: 0.45,
          maxLife: 0.45,
        });
      }
      if (!reducedMotionRef.current) {
        sim.shakeTimer = Math.max(sim.shakeTimer, 0.22);
        sim.shakePower = Math.max(sim.shakePower, 8);
      }
      sim.dmgTexts.push({
        x: b.x,
        y: b.y - 24,
        vy: -42,
        text: 'BOOM!',
        color: '#fb923c',
        life: 0.85,
        maxLife: 0.85,
        big: true,
      });
      const blastDmg = 115 + sim.wave * 18;
      for (const m of sim.monsters) {
        if (m.spawnTimer > 0) continue;
        const dx = m.x - b.x;
        const dy = m.y - b.y;
        const d = Math.hypot(dx, dy);
        if (d <= 175 + m.radius) {
          const len = d || 1;
          damageMonster(m, blastDmg, (dx / len) * 240, (dy / len) * 240, true, reportToHost);
        }
      }
      // Chain-detonate nearby barrels
      for (let ci = sim.barrels.length - 1; ci >= 0; ci--) {
        const ob = sim.barrels[ci];
        if (Math.hypot(ob.x - b.x, ob.y - b.y) <= 175 + ob.radius) {
          detonateBarrel(ci, reportToHost);
          ci = Math.min(ci, sim.barrels.length);
        }
      }
    };

    // Initial wave monsters if host, solo, or own-map compete player
    if (
      (isHostRef.current ||
        brawlModeRef.current === 'compete' ||
        !coopChannelRef.current?.isRealtimeServer) &&
      simRef.current.monsters.length === 0
    ) {
      const initScaleCount = brawlModeRef.current === 'collab' ? connectedCountRef.current : 1;
      const initScale = computeBrawlScale(difficultyRef.current, initScaleCount);
      const initialCount = Math.min(10, Math.max(4, Math.round(4 * initScale.spawnRateMult)));
      for (let i = 0; i < initialCount; i++) {
        spawnMonster(1, false);
      }
    }

    const tick = (now: number) => {
      rafId = window.requestAnimationFrame(tick);
      const frameDeltaMs = now - lastTime;
      const rawDt = frameDeltaMs / 1000;
      lastTime = now;
      const dt = Math.min(0.05, Math.max(0.001, rawDt));

      // Adaptive DPR downshift if device struggles to keep 45+ fps
      if (isActiveTabRef.current && overlayRef.current === 'PLAYING' && !pausedRef.current) {
        avgFrameMs = avgFrameMs * 0.9 + Math.min(60, frameDeltaMs) * 0.1;
        if (avgFrameMs > 23 && adaptiveDprCap > 1) {
          slowFrameStreak += 1;
          if (slowFrameStreak >= 24) {
            adaptiveDprCap = 1;
          }
        } else {
          slowFrameStreak = 0;
        }
      }

      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) return;

      const dpr = Math.min(window.devicePixelRatio || 1, adaptiveDprCap);
      const rect = container.getBoundingClientRect();
      const isHiddenTab = !isActiveTabRef.current || rect.width < 10 || rect.height < 10;
      const viewW = isHiddenTab
        ? Math.max(320, Math.round(canvas.width / dpr))
        : Math.max(320, Math.floor(rect.width));
      const viewH = isHiddenTab
        ? Math.max(280, Math.round(canvas.height / dpr))
        : Math.max(280, Math.floor(rect.height));
      const targetW = Math.floor(viewW * dpr);
      const targetH = Math.floor(viewH * dpr);
      const resizedThisFrame = !isHiddenTab && (canvas.width !== targetW || canvas.height !== targetH);
      if (resizedThisFrame) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const sim = simRef.current;
      const channel = coopChannelRef.current;
      const cCount = connectedCountRef.current;
      const isCollab = brawlModeRef.current === 'collab';
      const isRealtimeNet = Boolean(channel?.isRealtimeServer && cCount > 1);
      const isRealtimeCoop = isRealtimeNet && isCollab;
      const isGuestCoop = isRealtimeNet && isCollab && !isHostRef.current;
      const worldAuthority = !isGuestCoop;
      const scale = computeBrawlScale(difficultyRef.current, isCollab ? cCount : 1);
      const preDefeated = overlayRef.current === 'GAME_OVER' || sim.hero.hp <= 0;

      // ------------------------------------------------------------------
      // 0A. GUEST WORLD SNAPSHOT & INCOMING TEAM ACTION RECONCILIATION
      // (Runs unconditionally every frame even while paused for Team Quiz!)
      // ------------------------------------------------------------------
      if (isGuestCoop && latestWorldSnapshotRef.current) {
        const snap = latestWorldSnapshotRef.current;
        latestWorldSnapshotRef.current = null;

        sim.wave = snap.wave;
        sim.waveTimer = snap.waveTimer;
        if (snap.overdrive !== undefined) {
          sim.overdrive = snap.overdrive;
        }
        if (snap.megaBossPhase !== undefined) {
          sim.megaBossPhase = snap.megaBossPhase;
        }
        if (snap.overdriveUpgradesTaken !== undefined) {
          sim.overdriveUpgradesTaken = snap.overdriveUpgradesTaken;
        }
        if (isCollab) {
          if (snap.teamStarterHold !== undefined) {
            sim.teamStarterHold = snap.teamStarterHold;
          }
          if (snap.teamQuizActive !== undefined) {
            sim.teamQuizActive = snap.teamQuizActive;
          }
          if (snap.teamQuizEpoch !== undefined) {
            sim.teamQuizEpoch = snap.teamQuizEpoch;
          }
          if (snap.teamResumeEpoch !== undefined) {
            sim.teamResumeEpoch = snap.teamResumeEpoch;
          }
          if (snap.teamXp !== undefined) {
            sim.hero.xp = snap.teamXp;
          }
          if (snap.teamXpInLevel !== undefined) {
            sim.hero.xpInLevel = snap.teamXpInLevel;
          }
          if (snap.teamLevel !== undefined) {
            sim.hero.level = snap.teamLevel;
          }
        }
        if (snap.finalBossVictory && !sim.victoryAchieved && overlayRef.current !== 'VICTORY') {
          sim.victoryAchieved = true;
          audioRef.current?.play('victory', mutedRef.current);
          setOverlay('VICTORY');
        }

        // Synchronized Team Quiz transition for Guests when Collective XP bar fills (Collab only)
        if (
          isCollab &&
          snap.teamQuizActive &&
          (snap.teamQuizEpoch || 0) > sim.localTeamQuizEpoch &&
          !preDefeated &&
          sim.hero.hp > 0 &&
          overlayRef.current !== 'STARTER_PICK' &&
          overlayRef.current !== 'GAME_OVER' &&
          overlayRef.current !== 'VICTORY' &&
          overlayRef.current !== 'REVIVE_QUIZ'
        ) {
          sim.localTeamQuizEpoch = snap.teamQuizEpoch || 0;
          openQuizModalRef.current(sim.localTeamQuizEpoch);
        }

        // Exit TEAM_WAIT cleanly once Host finishes Starter Wait or Team Quiz Round
        if (isCollab && overlayRef.current === 'TEAM_WAIT') {
          if (teamWaitKindRef.current === 'starter' && !snap.teamStarterHold) {
            sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 1.4);
            setOverlay('PLAYING');
          } else if (
            teamWaitKindRef.current === 'quiz' &&
            !snap.teamQuizActive &&
            (snap.teamResumeEpoch || 0) >= sim.localTeamQuizEpoch
          ) {
            sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 1.6);
            spawnResumeShockwave(190, 24);
            setOverlay('PLAYING');
          }
        }

        // Apply authoritative Kill Credits + Collab Heart/XP Assist Grants from Host
        const myId = playerIdRef.current;
        if (myId) {
          if (snap.killGrants?.[myId] !== undefined) {
            sim.hero.kills = Math.max(sim.hero.kills, snap.killGrants[myId]);
          }
          if (isCollab) {
            if (snap.teamXp === undefined) {
              const totalGrantedXp = snap.xpGrants?.[myId] || 0;
              if (totalGrantedXp > appliedXpGrantRef.current) {
                const delta = totalGrantedXp - appliedXpGrantRef.current;
                appliedXpGrantRef.current = totalGrantedXp;
                grantHeroXp(delta);
              }
            }
            const totalGrantedHeal = snap.healGrants?.[myId] || 0;
            if (totalGrantedHeal > appliedHealGrantRef.current) {
              const deltaH = totalGrantedHeal - appliedHealGrantRef.current;
              appliedHealGrantRef.current = totalGrantedHeal;
              sim.hero.hp = Math.min(sim.hero.maxHp, sim.hero.hp + deltaH);
              sim.dmgTexts.push({
                x: sim.hero.x,
                y: sim.hero.y - 32,
                vy: -36,
                text: `+${deltaH} HP`,
                color: '#4ade80',
                life: 0.85,
                maxLife: 0.85,
              });
            }
          }
        }

        // Reconcile Monsters by UID for smooth 60fps movement
        const existingMap = new Map<number, MonsterEntity>();
        for (const m of sim.monsters) existingMap.set(m.uid, m);

        const nextMonsters: MonsterEntity[] = [];
        for (const nm of snap.monsters) {
          const prev = existingMap.get(nm.uid);
          if (prev) {
            prev.targetX = nm.x;
            prev.targetY = nm.y;
            prev.lastSyncAt = now;
            prev.vx = nm.vx;
            prev.vy = nm.vy;
            prev.hp = nm.hp;
            prev.maxHp = nm.maxHp;
            prev.speed = nm.speed;
            prev.damage = nm.damage;
            prev.facing = nm.facing;
            prev.spawnTimer = nm.spawnTimer;
            prev.isBoss = Boolean(nm.isBoss);
            prev.isFinalBoss = Boolean(nm.isFinalBoss);
            prev.isMegaBoss = Boolean(nm.isMegaBoss);
            prev.isOmegaBoss = Boolean(nm.isOmegaBoss);
            prev.isElite = Boolean(nm.isElite);
            prev.eliteTrait = nm.eliteTrait;
            prev.flashTimer = Math.max(prev.flashTimer, nm.flashTimer);
            nextMonsters.push(prev);
          } else {
            nextMonsters.push({
              uid: nm.uid,
              kind: nm.kind,
              x: nm.x,
              y: nm.y,
              targetX: nm.x,
              targetY: nm.y,
              lastSyncAt: now,
              vx: nm.vx,
              vy: nm.vy,
              hp: nm.hp,
              maxHp: nm.maxHp,
              speed: nm.speed,
              radius: nm.radius,
              damage: nm.damage,
              xpValue: nm.xpValue,
              flashTimer: nm.flashTimer,
              spawnTimer: nm.spawnTimer,
              facing: nm.facing,
              phaseOffset: (nm.uid * 1.37) % (Math.PI * 2),
              shootCooldown: 999,
              isBoss: Boolean(nm.isBoss),
              isFinalBoss: Boolean(nm.isFinalBoss),
              isMegaBoss: Boolean(nm.isMegaBoss),
              isOmegaBoss: Boolean(nm.isOmegaBoss),
              isElite: Boolean(nm.isElite),
              eliteTrait: nm.eliteTrait,
            });
          }
        }
        sim.monsters = nextMonsters;

        // Reconcile Crystals (skipping ones just picked up locally)
        const existingCrystals = new Map<number, XpCrystalEntity>();
        for (const c of sim.crystals) existingCrystals.set(c.id, c);
        const nextCrystals: XpCrystalEntity[] = [];
        for (const nc of snap.crystals) {
          if (locallyPickedCrystalIdsRef.current.has(nc.id)) continue;
          const prevC = existingCrystals.get(nc.id);
          nextCrystals.push({
            id: nc.id,
            x: prevC ? prevC.x + (nc.x - prevC.x) * 0.5 : nc.x,
            y: prevC ? prevC.y + (nc.y - prevC.y) * 0.5 : nc.y,
            vx: prevC ? prevC.vx : 0,
            vy: prevC ? prevC.vy : 0,
            value: nc.value,
            kind: nc.kind,
            life: 24,
          });
        }
        sim.crystals = nextCrystals;

        // Reconcile Enemy Projectiles smoothly by ID while preserving local friendly bolts
        const friendlyProjectiles = sim.projectiles.filter((p) => !p.fromEnemy);
        const prevEnemyProjMap = new Map<number, ProjectileEntity>();
        for (const p of sim.projectiles) {
          if (p.fromEnemy) prevEnemyProjMap.set(p.id, p);
        }
        const enemyProjectiles: ProjectileEntity[] = snap.enemyProjectiles.map((ep) => {
          const prevP = prevEnemyProjMap.get(ep.id);
          if (prevP) {
            prevP.x += (ep.x - prevP.x) * 0.45;
            prevP.y += (ep.y - prevP.y) * 0.45;
            prevP.vx = ep.vx;
            prevP.vy = ep.vy;
            prevP.life = 2.3;
            return prevP;
          }
          return {
            id: ep.id,
            x: ep.x,
            y: ep.y,
            vx: ep.vx,
            vy: ep.vy,
            radius: ep.radius,
            damage: ep.damage,
            life: 2.3,
            fromEnemy: true,
            color: ep.color,
            homing: false,
          };
        });
        sim.projectiles = [...friendlyProjectiles, ...enemyProjectiles];
      }

      // Consume incoming teammate action VFX & Guest damage/crystal events
      while (incomingGuestActionsRef.current.length > 0) {
        const act = incomingGuestActionsRef.current.shift()!;
        if (act.slash) {
          sim.slashes.push({
            ...act.slash,
            life: 0.2,
            maxLife: 0.2,
          });
        }
        if (act.bolt) {
          sim.bolts.push({
            points: act.bolt.points,
            life: 0.24,
            maxLife: 0.24,
          });
        }
        if (act.nova) {
          sim.novas.push({
            ...act.nova,
            life: 0.42,
            maxLife: 0.42,
          });
        }
        if (act.laser) {
          sim.lasers.push({
            x1: act.laser.x1,
            y1: act.laser.y1,
            x2: act.laser.x2,
            y2: act.laser.y2,
            width: act.laser.width || 14,
            color: act.laser.color,
            life: 0.28,
            maxLife: 0.28,
          });
        }
        if (act.hammer) {
          sim.hammers.push({
            x: act.hammer.x,
            y: act.hammer.y,
            radius: act.hammer.radius,
            life: 0.42,
            maxLife: 0.42,
          });
        }
        if (act.harpoon) {
          sim.harpoons.push({
            id: sim.nextUid++,
            heroX: act.harpoon.x1,
            heroY: act.harpoon.y1,
            targetUid: -1,
            targetX: act.harpoon.x2,
            targetY: act.harpoon.y2,
            life: 0.36,
            maxLife: 0.36,
            color: act.harpoon.color || '#f59e0b',
          });
        }

        if (worldAuthority) {
          if (act.hits?.length) {
            for (const h of act.hits) {
              const target = sim.monsters.find((m) => m.uid === h.uid);
              if (target) {
                damageMonster(target, h.dmg, h.kbX, h.kbY, h.crit, false);
                target.lastHitByPlayerId = act.playerId;
              }
            }
          }
          if (act.pickedCrystalIds?.length) {
            const pickerId = act.playerId;
            for (const cid of act.pickedCrystalIds) {
              const idx = sim.crystals.findIndex((c) => c.id === cid);
              if (idx === -1) continue;
              const cr = sim.crystals[idx];
              sim.crystals.splice(idx, 1);

              // In Collab mode, Host manages the collective Team XP pool + Heart Assist heals.
              // In Compete mode, each player claims orbs for themselves independently!
              if (isCollab) {
                if (cr.kind === 'heart') {
                  hostHealGrantsRef.current[pickerId] =
                    (hostHealGrantsRef.current[pickerId] || 0) + cr.value;
                  // Co-op Heart Assist heal for Host + other teammates
                  const assistHeal = Math.max(8, Math.round(cr.value * 0.4));
                  sim.hero.hp = Math.min(sim.hero.maxHp, sim.hero.hp + assistHeal);
                  for (const rhId of remoteHeroesRef.current.keys()) {
                    if (rhId !== pickerId) {
                      hostHealGrantsRef.current[rhId] =
                        (hostHealGrantsRef.current[rhId] || 0) + assistHeal;
                    }
                  }
                } else {
                  // Feed Collective Team XP Pool directly when Guest collects XP!
                  grantHeroXp(cr.kind === 'blood' ? 6 : cr.value);
                  if (cr.kind === 'blood') {
                    hostHealGrantsRef.current[pickerId] =
                      (hostHealGrantsRef.current[pickerId] || 0) + cr.value;
                  }
                }
              }
            }
          }
        }
      }

      const isDefeated = overlayRef.current === 'GAME_OVER' || sim.hero.hp <= 0;
      const localShielded = !isDefeated && overlayRef.current !== 'PLAYING';
      const teamPaused =
        isRealtimeCoop &&
        (sim.teamQuizActive || sim.teamStarterHold || overlayRef.current === 'TEAM_WAIT');

      // Prune stale remote heroes & interpolate remote positions smoothly at 60fps with decayed dead-reckoning
      const connectedIdSet = new Set(
        roomPlayersRef.current.filter((p) => p.connected).map((p) => p.id)
      );
      const rhLerpAlpha = 1 - Math.exp(-14 * dt);
      const isCompeteTick = cCount > 1 && !isCollab;
      for (const [rhId, rh] of remoteHeroesRef.current.entries()) {
        if (!connectedIdSet.has(rhId) || now - rh.lastSeenAt > 5000) {
          remoteHeroesRef.current.delete(rhId);
          continue;
        }
        if (rh.levelUpFxTimer && rh.levelUpFxTimer > 0) {
          rh.levelUpFxTimer = Math.max(0, rh.levelUpFxTimer - dt);
        }
        const packetAge = now - (rh.lastPacketAt || rh.lastSeenAt);
        const maxLeadMs = isRealtimeNet ? 320 : 950;
        if (!teamPaused && !rh.shielded && rh.hp > 0 && packetAge < maxLeadMs) {
          const decay =
            packetAge < 85
              ? 1
              : Math.max(0, 1 - (packetAge - 85) / (maxLeadMs - 85));
          rh.targetX = clamp(
            rh.targetX + rh.vx * dt * decay,
            ARENA_MARGIN + 22,
            WORLD_W - ARENA_MARGIN - 22
          );
          rh.targetY = clamp(
            rh.targetY + rh.vy * dt * decay,
            ARENA_MARGIN + 22,
            WORLD_H - ARENA_MARGIN - 22
          );
        }
        const prevX = rh.x;
        const prevY = rh.y;
        const jumpDist = Math.hypot(rh.targetX - rh.x, rh.targetY - rh.y);
        if (jumpDist > 450) {
          rh.x = rh.targetX;
          rh.y = rh.targetY;
        } else {
          rh.x += (rh.targetX - rh.x) * rhLerpAlpha;
          rh.y += (rh.targetY - rh.y) * rhLerpAlpha;
        }
        rh.aimAngle = lerpAngle(rh.aimAngle, rh.targetAimAngle ?? rh.aimAngle, rhLerpAlpha);
        const moved = Math.hypot(rh.x - prevX, rh.y - prevY);
        const speedEstimate = Math.hypot(rh.vx, rh.vy);
        if ((moved > 0.25 || speedEstimate > 12) && rh.hp > 0) {
          rh.walkPhase += dt * 11;
        }
        if (rh.dashing && rh.hp > 0 && Math.random() < 0.72) {
          const dashColor = isCompeteTick
            ? '#fb7185'
            : TEAMMATE_PALETTE[colorIndexForId(rhId)].top;
          sim.afterImages.push({ x: rh.x, y: rh.y, life: 0.22, color: dashColor });
        }
      }

      // Host checks whether everyone has finished Starter Pick or Team Quiz
      if (isRealtimeCoop && worldAuthority) {
        const myId = playerIdRef.current || 'hero';
        if (sim.teamStarterHold) {
          const connectedPeers = roomPlayersRef.current.filter((p) => p.connected && p.id !== myId);
          const allStarterReady =
            Boolean(sim.teamStarterReadyPlayers[myId]) &&
            connectedPeers.every((p) => Boolean(sim.teamStarterReadyPlayers[p.id]));
          if (allStarterReady) {
            sim.teamStarterHold = false;
            sim.forceWorldSync = true;
            if (overlayRef.current === 'TEAM_WAIT' && teamWaitKindRef.current === 'starter') {
              sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 1.4);
              setOverlay('PLAYING');
            }
          }
        }
        if (sim.teamQuizActive) {
          const alivePeers = roomPlayersRef.current.filter((p) => {
            if (!p.connected || p.id === myId) return false;
            const rh = remoteHeroesRef.current.get(p.id);
            return !rh || rh.hp > 0;
          });
          const hostReady = isDefeated || (sim.teamReadyPlayers[myId] || 0) >= sim.teamQuizEpoch;
          const allReady =
            hostReady &&
            alivePeers.every((p) => (sim.teamReadyPlayers[p.id] || 0) >= sim.teamQuizEpoch);
          if (allReady) {
            sim.teamQuizActive = false;
            sim.teamResumeEpoch = sim.teamQuizEpoch;
            if (sim.overdrive && !sim.megaBossPhase && !sim.endlessMode) {
              sim.overdriveUpgradesTaken += 1;
            }
            sim.forceWorldSync = true;
            if (overlayRef.current === 'TEAM_WAIT' && teamWaitKindRef.current === 'quiz') {
              sim.hero.invulnTimer = Math.max(sim.hero.invulnTimer, 1.6);
              spawnResumeShockwave(190, 24);
              setOverlay('PLAYING');
            }
          }
        }
      }

      // Respawn initial monsters if Solo or own-map Compete restarted from GAME_OVER
      if (worldAuthority && sim.monsters.length === 0 && overlayRef.current === 'STARTER_PICK' && sim.wave === 1) {
        const initScale = computeBrawlScale(difficultyRef.current, isCollab ? cCount : 1);
        const initialCount = Math.min(10, Math.max(4, Math.round(4 * initScale.spawnRateMult)));
        for (let i = 0; i < initialCount; i++) {
          spawnMonster(1, false);
        }
      }

      // In Solo & Own-Map Against mode, modals pause local arena; in Collab Squad, world freezes during Team Quiz
      const simRunning =
        isRealtimeCoop
          ? !pausedRef.current && !teamPaused
          : isActiveTabRef.current && overlayRef.current === 'PLAYING' && !pausedRef.current;
      const heroCanAct =
        isActiveTabRef.current &&
        !isDefeated &&
        !teamPaused &&
        overlayRef.current === 'PLAYING' &&
        !pausedRef.current;

      // Clear expired crystal suppression cache
      for (const [cid, exp] of locallyPickedCrystalIdsRef.current.entries()) {
        if (now > exp) locallyPickedCrystalIdsRef.current.delete(cid);
      }

      if (simRunning) {
        const hero = sim.hero;
        hero.dashTimer = Math.max(0, hero.dashTimer - dt);
        hero.dashCooldown = Math.max(0, hero.dashCooldown - dt);
        hero.invulnTimer = Math.max(0, hero.invulnTimer - dt);
        sim.arcaneEchoCooldown = Math.max(0, sim.arcaneEchoCooldown - dt);
        sim.shakeTimer = Math.max(0, sim.shakeTimer - dt);
        sim.adrenalineTimer = Math.max(0, sim.adrenalineTimer - dt);
        sim.frenzyTimer = Math.max(0, sim.frenzyTimer - dt);
        sim.boltHasteTimer = Math.max(0, sim.boltHasteTimer - dt);
        sim.boltHealCooldown = Math.max(0, sim.boltHealCooldown - dt);
        sim.overdriveBannerTimer = Math.max(0, sim.overdriveBannerTimer - dt);
        sim.omegaBannerTimer = Math.max(0, sim.omegaBannerTimer - dt);
        if (heroCanAct) {
          sim.runTimeSec += dt;
          sim.quizCooldownTimer = Math.max(0, sim.quizCooldownTimer - dt);
        }
        if (sim.comboTimer > 0) {
          sim.comboTimer -= dt;
          if (sim.comboTimer <= 0) {
            sim.comboCount = 0;
          }
        }

        // Wild Card Timers: Chaos Roulette, Entropy, Quantum Flux, Gravity Singularity, Hyper-Drive, Clones, Goblin, Orbitals
        if (heroCanAct) {
          if (sim.buildMods.chaosRoulette) {
            sim.chaosTimer -= dt;
            if (sim.chaosTimer <= 0) {
              sim.chaosTimer = 10;
              const prevWeapon = sim.chaosWeapon;
              const unmaxed = OFFENSIVE_STARTERS.filter((id) => sim.abilities[id] < 4);
              const basePool = unmaxed.length > 0 ? unmaxed : OFFENSIVE_STARTERS;
              const altPool = basePool.filter((id) => id !== prevWeapon);
              const pool = altPool.length > 0 ? altPool : basePool;
              const picked = pool[Math.floor(Math.random() * pool.length)];
              sim.chaosWeapon = picked;
              if (prevWeapon === 'prism' && picked !== 'prism' && sim.abilities.prism === 0) {
                sim.prisms = [];
              }
              sim.dmgTexts.push({
                x: hero.x,
                y: hero.y - 44,
                vy: -30,
                text: `CHAOS: ${ABILITY_CATALOG[picked].name}!`,
                color: '#c084fc',
                life: 1.4,
                maxLife: 1.4,
                big: true,
              });
            }
          }
          if (sim.buildMods.entropyStorm && sim.monsters.length > 0) {
            sim.entropyPulseTimer -= dt;
            if (sim.entropyPulseTimer <= 0) {
              sim.entropyPulseTimer = 1.0;
              let entTarget: MonsterEntity | null = null;
              let bestEntDist = 620;
              for (const em of sim.monsters) {
                if (em.spawnTimer > 0 || em.hp <= 0) continue;
                const ed = Math.hypot(em.x - hero.x, em.y - hero.y);
                if (ed < bestEntDist) {
                  bestEntDist = ed;
                  entTarget = em;
                }
              }
              const baseAng = entTarget
                ? Math.atan2(entTarget.y - hero.y, entTarget.x - hero.x)
                : hero.aimAngle;
              const boltDmg = Math.max(22, Math.round(24 + hero.level * 3.5));
              for (let e = 0; e < 3; e++) {
                const ea = baseAng + (e - 1) * 0.42;
                const espd = 540;
                sim.projectiles.push({
                  id: sim.nextProjId++,
                  x: hero.x + Math.cos(ea) * 16,
                  y: hero.y + Math.sin(ea) * 16,
                  vx: Math.cos(ea) * espd,
                  vy: Math.sin(ea) * espd,
                  radius: 5.5,
                  damage: boltDmg,
                  baseDamage: boltDmg,
                  life: 1.15,
                  fromEnemy: false,
                  color: '#f472b6',
                  homing: true,
                  kind: 'cluster_shard',
                  hitSource: 'neutral',
                  pierce: 1 + sim.buildMods.pierceBonus,
                  hitUids: [],
                });
              }
            }
          }
          if (sim.buildMods.quantumFlux) {
            sim.quantumTimer -= dt;
            if (sim.quantumTimer <= 0) {
              sim.quantumTimer = 8;
              sim.quantumPhase = sim.quantumPhase === 'colossus' ? 'micro' : 'colossus';
              sim.dmgTexts.push({
                x: hero.x,
                y: hero.y - 44,
                vy: -30,
                text: sim.quantumPhase === 'colossus' ? 'COLOSSUS FORM!' : 'MICRO HYPER-FORM!',
                color: '#a78bfa',
                life: 1.2,
                maxLife: 1.2,
                big: true,
              });
            }
          }
          if (sim.buildMods.gravitySingularity) {
            sim.gravityTimer -= dt;
            if (sim.gravityTimer <= 0) {
              sim.gravityTimer = 11;
              // Spawn remote black hole on the densest monster cluster AWAY from the hero (min 220px away)
              let gx = hero.x + Math.cos(hero.aimAngle) * 265;
              let gy = hero.y + Math.sin(hero.aimAngle) * 265;
              let bestClusterScore = -1;
              for (const cand of sim.monsters) {
                if (cand.spawnTimer > 0 || cand.hp <= 0 || cand.isLootGoblin) continue;
                const dh = Math.hypot(cand.x - hero.x, cand.y - hero.y);
                if (dh < 190 || dh > 520) continue;
                let countNear = cand.isBoss ? 3 : cand.isElite ? 2 : 1;
                for (const other of sim.monsters) {
                  if (other.uid === cand.uid || other.spawnTimer > 0 || other.hp <= 0) continue;
                  if (Math.hypot(other.x - cand.x, other.y - cand.y) <= 220) countNear += 1;
                }
                if (countNear > bestClusterScore) {
                  bestClusterScore = countNear;
                  gx = cand.x;
                  gy = cand.y;
                }
              }
              // Guarantee at least 220px separation from the hero so it NEVER drags monsters onto you
              const distFromHero = Math.hypot(gx - hero.x, gy - hero.y);
              if (distFromHero < 220) {
                const pushAng =
                  distFromHero > 4
                    ? Math.atan2(gy - hero.y, gx - hero.x)
                    : hero.aimAngle;
                gx = hero.x + Math.cos(pushAng) * 260;
                gy = hero.y + Math.sin(pushAng) * 260;
              }
              gx = clamp(gx, ARENA_MARGIN + 90, WORLD_W - ARENA_MARGIN - 90);
              gy = clamp(gy, ARENA_MARGIN + 90, WORLD_H - ARENA_MARGIN - 90);
              sim.groundZones.push({
                id: sim.nextUid++,
                x: gx,
                y: gy,
                radius: 270,
                life: 4.2,
                maxLife: 4.2,
                color: '#6366f1',
                kind: 'static',
                dps: 54 + hero.level * 3.5,
                tickTimer: 0,
                slowMult: 0.38,
                pullsInward: true,
                implodeDmg: Math.round(95 + hero.level * 10),
              });
              audioRef.current?.play('laser', mutedRef.current);
              sim.novas.push({ x: gx, y: gy, maxRadius: 270, life: 0.45, maxLife: 0.45, color: '#818cf8' });
              sim.dmgTexts.push({
                x: gx,
                y: gy - 32,
                vy: -28,
                text: 'SINGULARITY!',
                color: '#a5b4fc',
                life: 1.2,
                maxLife: 1.2,
                big: true,
              });
            }
          }
          if (sim.buildMods.hyperDrive) {
            if (sim.hyperDriveActive > 0) {
              sim.hyperDriveActive -= dt;
              hero.dashCooldown = 0;
              if (Math.random() < 0.25) {
                sim.afterImages.push({ x: hero.x, y: hero.y, life: 0.2, color: '#22c55e' });
              }
            } else {
              sim.hyperDriveTimer -= dt;
              if (sim.hyperDriveTimer <= 0) {
                sim.hyperDriveTimer = 15;
                sim.hyperDriveActive = 3.5;
                audioRef.current?.play('levelup', mutedRef.current);
                sim.dmgTexts.push({
                  x: hero.x,
                  y: hero.y - 48,
                  vy: -32,
                  text: 'HYPER-DRIVE (3.5s)!',
                  color: '#22c55e',
                  life: 1.4,
                  maxLife: 1.4,
                  big: true,
                });
                sim.novas.push({ x: hero.x, y: hero.y, maxRadius: 175, life: 0.38, maxLife: 0.38, color: '#22c55e' });
              }
            }
          }
          if (sim.buildMods.spectralMirror && sim.monsters.length > 0) {
            sim.cloneAttackTimer -= dt;
            if (sim.cloneAttackTimer <= 0) {
              sim.cloneAttackTimer = 0.78;
              const cloneOffsets = [
                { x: -46, y: -26 },
                { x: 46, y: 26 },
              ];
              const dartDmg = Math.max(16, Math.round(18 + hero.level * 2.5));
              for (const off of cloneOffsets) {
                const cx = hero.x + off.x;
                const cy = hero.y + off.y;
                let cloneTarget: MonsterEntity | null = null;
                let bestCd = 500;
                for (const m of sim.monsters) {
                  if (m.spawnTimer > 0) continue;
                  const md = Math.hypot(m.x - cx, m.y - cy);
                  if (md < bestCd) {
                    bestCd = md;
                    cloneTarget = m;
                  }
                }
                if (cloneTarget) {
                  const ca = Math.atan2(cloneTarget.y - cy, cloneTarget.x - cx);
                  sim.projectiles.push({
                    id: sim.nextProjId++,
                    x: cx,
                    y: cy,
                    vx: Math.cos(ca) * 600,
                    vy: Math.sin(ca) * 600,
                    radius: 5.5,
                    damage: dartDmg,
                    baseDamage: dartDmg,
                    life: 1.0,
                    fromEnemy: false,
                    color: '#f472b6',
                    homing: true,
                    kind: 'decoy_dart',
                    hitSource: 'single',
                    pierce: 1 + sim.buildMods.pierceBonus,
                    fromClone: true,
                    hitUids: [],
                  });
                }
              }
            }
          }
          if (sim.buildMods.supernovaResonance && worldAuthority) {
            sim.supernovaBossTimer -= dt;
            if (sim.supernovaBossTimer <= 0) {
              const tough = sim.monsters.find(
                (m) => (m.isBoss || m.isElite) && m.spawnTimer <= 0 && m.hp > 0 && Math.hypot(m.x - hero.x, m.y - hero.y) <= 560
              );
              if (tough) {
                sim.supernovaBossTimer = 6.0;
                const novaDmg = Math.round(95 + hero.level * 9);
                sim.novas.push({ x: tough.x, y: tough.y, maxRadius: 210, life: 0.4, maxLife: 0.4, color: '#f97316' });
                for (const om of sim.monsters) {
                  if (om.spawnTimer <= 0 && om.hp > 0 && Math.hypot(om.x - tough.x, om.y - tough.y) <= 210 + om.radius) {
                    damageMonster(om, novaDmg, 0, 0, true, isGuestCoop, 'aoe');
                  }
                }
              } else {
                sim.supernovaBossTimer = 1.5;
              }
            }
          }
          if (sim.goldenFrenzyTimer > 0) {
            sim.goldenFrenzyTimer = Math.max(0, sim.goldenFrenzyTimer - dt);
          }
          if (sim.buildMods.lootGoblinFrenzy) {
            const hasGoblin = sim.monsters.some((m) => m.isLootGoblin && m.hp > 0);
            if (!hasGoblin) {
              sim.lootGoblinTimer -= dt;
              if (sim.lootGoblinTimer <= 0) {
                sim.lootGoblinTimer = 16;
                const ga = Math.random() * Math.PI * 2;
                sim.monsters.push({
                  uid: sim.nextUid++,
                  kind: 'stalker',
                  x: clamp(hero.x + Math.cos(ga) * 210, ARENA_MARGIN + 80, WORLD_W - ARENA_MARGIN - 80),
                  y: clamp(hero.y + Math.sin(ga) * 210, ARENA_MARGIN + 80, WORLD_H - ARENA_MARGIN - 80),
                  vx: 0,
                  vy: 0,
                  radius: 20,
                  hp: 120 + hero.level * 14,
                  maxHp: 120 + hero.level * 14,
                  speed: 175,
                  damage: 0,
                  xpValue: 85,
                  facing: 1,
                  phaseOffset: Math.random() * Math.PI * 2,
                  shootCooldown: 999,
                  flashTimer: 0,
                  slowTimer: 0,
                  stunTimer: 0,
                  spawnTimer: 0,
                  isBoss: false,
                  isLootGoblin: true,
                  goblinDropTimer: 1.1,
                });
                sim.dmgTexts.push({
                  x: hero.x,
                  y: hero.y - 46,
                  vy: -30,
                  text: 'GOLDEN GOBLIN!',
                  color: '#fbbf24',
                  life: 1.4,
                  maxLife: 1.4,
                  big: true,
                });
              }
            }
          }
          if (sim.vampiricCritTimer > 0) {
            sim.vampiricCritTimer = Math.max(0, sim.vampiricCritTimer - dt);
          }
          if (sim.buildMods.orbitalSatellites) {
            sim.satelliteAngle = (sim.satelliteAngle || 0) + dt * 4.2;
            const satCount = 4;
            const satDist = 96;
            const satDmg = 22 + hero.level * 2.6;
            for (let s = 0; s < satCount; s++) {
              const sa = sim.satelliteAngle + (s * Math.PI * 2) / satCount;
              const sx = hero.x + Math.cos(sa) * satDist;
              const sy = hero.y + Math.sin(sa) * satDist;
              for (let p = sim.projectiles.length - 1; p >= 0; p--) {
                const pr = sim.projectiles[p];
                if (pr.fromEnemy && Math.hypot(pr.x - sx, pr.y - sy) <= pr.radius + 17) {
                  sim.projectiles.splice(p, 1);
                  sim.particles.push({ x: sx, y: sy, vx: 0, vy: -15, size: 4, color: '#60a5fa', life: 0.22, maxLife: 0.22 });
                }
              }
              for (const m of sim.monsters) {
                if (m.spawnTimer <= 0 && (!m.satHitCooldown || m.satHitCooldown <= 0) && Math.hypot(m.x - sx, m.y - sy) <= m.radius + 17) {
                  m.satHitCooldown = 0.34;
                  damageMonster(m, satDmg, Math.cos(sa) * 115, Math.sin(sa) * 115, false, isGuestCoop, 'aoe');
                }
              }
            }
          }
        }

        // ------------------------------------------------------------------
        // 1. LOCAL HERO MOVEMENT & TARGETING
        // ------------------------------------------------------------------
        if (heroCanAct) {
          const magnetLvl = sim.abilities.magnet;
          const quantumSpdMult = sim.buildMods.quantumFlux
            ? sim.quantumPhase === 'colossus'
              ? 0.88
              : 1.28
            : 1;
          const speedMult =
            (1 +
              magnetLvl * 0.14 +
              (magnetLvl >= 6 ? 0.35 : 0) +
              (sim.adrenalineTimer > 0 ? 0.4 : 0) +
              (sim.boltHasteTimer > 0 ? 0.12 : 0) +
              (sim.comboCount >= 10 ? 0.08 : 0) +
              (sim.goldenFrenzyTimer > 0 ? 0.2 : 0) +
              (sim.buildMods.temporalDilation ? 0.12 : 0) +
              (sim.hyperDriveActive > 0 ? 0.4 : 0)) *
            sim.buildMods.moveSpeedMult *
            quantumSpdMult;
          const moveSpeed = 242 * speedMult;
          sim.heroCurrentMoveSpeed = moveSpeed;

          if (hero.dashTimer > 0) {
            hero.vx = hero.dashVx;
            hero.vy = hero.dashVy;
            sim.afterImages.push({ x: hero.x, y: hero.y, life: 0.22, color: '#38bdf8' });

            // Kinetic Dash Ram: slamming through enemies deals dash damage + knockback!
            const dashDmg = 28 + hero.level * 5;
            for (const m of sim.monsters) {
              if (m.spawnTimer > 0 || sim.dashHitUids.includes(m.uid)) continue;
              const rdx = m.x - hero.x;
              const rdy = m.y - hero.y;
              const rd = Math.hypot(rdx, rdy);
              if (rd <= hero.radius + m.radius + 14) {
                sim.dashHitUids.push(m.uid);
                const len = rd || 1;
                damageMonster(m, dashDmg, (rdx / len) * 210, (rdy / len) * 210, true, isGuestCoop);
              }
            }

            // Elemental Dash Trail based on equipped weapons
            sim.dashTrailTimer -= dt;
            if (sim.dashTrailTimer <= 0) {
              sim.dashTrailTimer = 0.06;
              if (sim.abilities.nova > 0) {
                sim.groundZones.push({
                  id: sim.nextUid++,
                  x: hero.x,
                  y: hero.y,
                  radius: 38,
                  life: 1.6,
                  maxLife: 1.6,
                  color: '#f97316',
                  kind: 'scorch',
                  dps: 18 + sim.abilities.nova * 4,
                  tickTimer: 0,
                });
              } else if (sim.abilities.poison > 0) {
                sim.groundZones.push({
                  id: sim.nextUid++,
                  x: hero.x,
                  y: hero.y,
                  radius: 42,
                  life: 2.0,
                  maxLife: 2.0,
                  color: '#22c55e',
                  kind: 'poison',
                  dps: 16 + sim.abilities.poison * 4,
                  tickTimer: 0,
                  slowMult: 0.72,
                });
              }
            }
          } else {
            let mx = 0;
            let my = 0;
            const keys = keysRef.current;
            if (keys.has('w') || keys.has('arrowup')) my -= 1;
            if (keys.has('s') || keys.has('arrowdown')) my += 1;
            if (keys.has('a') || keys.has('arrowleft')) mx -= 1;
            if (keys.has('d') || keys.has('arrowright')) mx += 1;

            if (mx === 0 && my === 0 && pointerRef.current.pointerDown) {
              const jx = pointerRef.current.joyDx;
              const jy = pointerRef.current.joyDy;
              const jDist = Math.hypot(jx, jy);
              if (jDist > 6) {
                mx = jx / jDist;
                my = jy / jDist;
              }
            }

            const mLen = Math.hypot(mx, my);
            if (mLen > 0) {
              hero.vx = (mx / mLen) * moveSpeed;
              hero.vy = (my / mLen) * moveSpeed;
              hero.walkPhase += dt * 11;
              sim.stillTimer = 0;
              sim.momentumCharge = Math.min(1, sim.momentumCharge + dt * 0.85);
              if (Math.abs(hero.vx) > 8) {
                hero.facing = hero.vx >= 0 ? 1 : -1;
              }
              const moveAng = Math.atan2(my, mx);
              hero.moveAngle = moveAng;
              // When playing with keyboard or touch-drag without a mouse cursor hover, aim along movement direction
              if (!pointerRef.current.active || pointerRef.current.pointerDown || pointerRef.current.lastMovedAt === 0) {
                hero.aimAngle = moveAng;
              }
            } else {
              hero.vx *= Math.pow(0.001, dt);
              hero.vy *= Math.pow(0.001, dt);
              sim.stillTimer = 0;
              sim.momentumCharge = Math.max(0, sim.momentumCharge - dt * 1.4);
            }
          }
          if (hero.dashTimer > 0) {
            sim.stillTimer = 0;
            sim.momentumCharge = Math.min(1, sim.momentumCharge + dt * 1.4);
          }

          hero.x = clamp(
            hero.x + hero.vx * dt,
            ARENA_MARGIN + hero.radius,
            WORLD_W - ARENA_MARGIN - hero.radius
          );
          hero.y = clamp(
            hero.y + hero.vy * dt,
            ARENA_MARGIN + hero.radius,
            WORLD_H - ARENA_MARGIN - hero.radius
          );

          // Collide hero smoothly with stone pillars
          for (const p of PILLARS) {
            const dx = hero.x - p.x;
            const dy = hero.y - p.y;
            const dist = Math.hypot(dx, dy);
            const minDist = hero.radius + p.r;
            if (dist > 0 && dist < minDist) {
              hero.x = p.x + (dx / dist) * minDist;
              hero.y = p.y + (dy / dist) * minDist;
            }
          }
        } else {
          hero.vx = 0;
          hero.vy = 0;
        }

        // Find nearest active monster for hero auto-aim & weapons
        let nearest: MonsterEntity | null = null;
        let nearestDist = Infinity;
        for (const m of sim.monsters) {
          if (m.spawnTimer > 0) continue;
          const d = Math.hypot(m.x - hero.x, m.y - hero.y);
          if (d < nearestDist) {
            nearestDist = d;
            nearest = m;
          }
        }
        if (heroCanAct) {
          if (pointerRef.current.active && !pointerRef.current.pointerDown && pointerRef.current.lastMovedAt > 0) {
            const worldPtrX = pointerRef.current.screenX + (sim.cameraX - viewW / 2);
            const worldPtrY = pointerRef.current.screenY + (sim.cameraY - viewH / 2);
            hero.aimAngle = Math.atan2(worldPtrY - hero.y, worldPtrX - hero.x);
          }
        }

        // ------------------------------------------------------------------
        // 3. HOST / SOLO WAVE PROGRESSION, RUNES, OVERDRIVE & OMEGA OVERDRIVE
        // ------------------------------------------------------------------
        if (worldAuthority) {
          if (sim.overdrive && overlayRef.current === 'PLAYING') {
            sim.overdriveElapsed += dt;
          }
          if (sim.omegaOverdrive && overlayRef.current === 'PLAYING') {
            sim.omegaElapsed += dt;
            sim.omegaBossTimer -= dt;
            if (sim.omegaBossTimer <= 0) {
              sim.omegaBossTimer = 6.0;
              for (let ob = 0; ob < 4; ob++) {
                spawnMonster(sim.wave, true, true, true);
              }
              audioRef.current?.play('boss', mutedRef.current);
            }
          }

          if (!sim.megaBossPhase || sim.endlessMode) {
            const waveSpeedMult = sim.omegaOverdrive ? 2.4 : sim.overdrive ? 1.85 : 1;
            sim.waveTimer -= dt * waveSpeedMult;
            if (sim.waveTimer <= 0) {
              sim.wave += 1;
              sim.waveTimer = sim.omegaOverdrive ? 12 : sim.overdrive ? 18 : 26;
              if (
                sim.wave % scale.profile.bossWaveInterval === 0 &&
                sim.bossSpawnedForWave !== sim.wave
              ) {
                sim.bossSpawnedForWave = sim.wave;
                const bossCount = sim.omegaOverdrive
                  ? 4
                  : sim.wave >= scale.profile.dualBossFromWave
                  ? 2
                  : 1;
                for (let b = 0; b < bossCount; b++) {
                  spawnMonster(sim.wave, true, false, sim.omegaOverdrive);
                }
                audioRef.current?.play('boss', mutedRef.current);
                if (!reducedMotionRef.current) {
                  sim.shakeTimer = 0.28;
                  sim.shakePower = 7;
                }
              }
              // In Endless Overdrive, respawn a fresh Final Boss every 2 waves if none is alive
              if (
                sim.endlessMode &&
                sim.overdrive &&
                !sim.omegaOverdrive &&
                sim.wave % 2 === 0 &&
                !sim.monsters.some((m) => m.isFinalBoss)
              ) {
                spawnMonster(sim.wave, true, true, false);
                audioRef.current?.play('boss', mutedRef.current);
              }
            }

            const preBossRush =
              !sim.overdrive &&
              (sim.wave + 1) % scale.profile.bossWaveInterval === 0 &&
              sim.waveTimer <= 10;
            const maxMonsters = sim.omegaOverdrive
              ? 110
              : Math.min(
                  sim.overdrive ? 85 : 70,
                  (scale.maxMonstersBase + sim.wave * scale.maxMonstersPerWave) *
                    (sim.overdrive ? 1.35 : preBossRush ? 1.2 : 1)
                );
            const spawnInterval = sim.omegaOverdrive
              ? 0.075
              : Math.max(
                  sim.overdrive ? 0.12 : 0.18,
                  ((1.58 - sim.wave * 0.15) / scale.spawnRateMult) *
                    (sim.overdrive ? 0.55 : preBossRush ? 0.72 : 1)
                );
            sim.spawnAccum += dt;
            if (sim.spawnAccum >= spawnInterval && sim.monsters.length < maxMonsters) {
              sim.spawnAccum = 0;
              spawnMonster(sim.wave, false, false, false);
              if (preBossRush && sim.monsters.length < maxMonsters) {
                spawnMonster(sim.wave, false, false, false);
              }
            }
          }

          // Periodic Battlefield Power Runes
          sim.runeSpawnTimer -= dt;
          if (sim.runeSpawnTimer <= 0 && sim.runes.length < 3) {
            sim.runeSpawnTimer = sim.overdrive ? 16 : 25;
            const runeKinds: BattlefieldRuneEntity['kind'][] = ['overdrive', 'freeze', 'magnet', 'nuke'];
            const rx = clamp(
              hero.x + (Math.random() - 0.5) * 520,
              ARENA_MARGIN + 80,
              WORLD_W - ARENA_MARGIN - 80
            );
            const ry = clamp(
              hero.y + (Math.random() - 0.5) * 420,
              ARENA_MARGIN + 80,
              WORLD_H - ARENA_MARGIN - 80
            );
            sim.runes.push({
              id: sim.nextUid++,
              x: rx,
              y: ry,
              kind: runeKinds[Math.floor(Math.random() * runeKinds.length)],
              life: 24,
              maxLife: 24,
            });
          }

          // Periodic Destructible Volatile Arcane Barrels
          sim.barrelSpawnTimer -= dt;
          if (sim.barrelSpawnTimer <= 0 && sim.barrels.length < 4) {
            sim.barrelSpawnTimer = 14;
            const bx = clamp(hero.x + (Math.random() - 0.5) * 620, ARENA_MARGIN + 90, WORLD_W - ARENA_MARGIN - 90);
            const by = clamp(hero.y + (Math.random() - 0.5) * 480, ARENA_MARGIN + 90, WORLD_H - ARENA_MARGIN - 90);
            sim.barrels.push({
              id: sim.nextUid++,
              x: bx,
              y: by,
              hp: 1,
              radius: 22,
              pulsePhase: Math.random() * Math.PI * 2,
            });
          }

          // Periodic Golden Treasure Chests
          sim.chestSpawnTimer -= dt;
          if (sim.chestSpawnTimer <= 0 && sim.chests.length < 2) {
            sim.chestSpawnTimer = 38;
            const cx = clamp(hero.x + (Math.random() - 0.5) * 520, ARENA_MARGIN + 100, WORLD_W - ARENA_MARGIN - 100);
            const cy = clamp(hero.y + (Math.random() - 0.5) * 420, ARENA_MARGIN + 100, WORLD_H - ARENA_MARGIN - 100);
            sim.chests.push({
              id: sim.nextUid++,
              x: cx,
              y: cy,
              kind: 'field',
              life: 32,
              maxLife: 32,
            });
          }

          // Enter Overdrive after Level 25 (Lv.26+) OR once all upgrades are completed
          if (
            !sim.overdrive &&
            overlayRef.current === 'PLAYING' &&
            (sim.hero.level > 25 || sim.upgradesCompleted)
          ) {
            sim.overdrive = true;
            sim.overdriveElapsed = 0;
            sim.overdriveUpgradesTaken = 0;
            sim.megaBossPhase = false;
            sim.megaBossSpawned = false;
            sim.overdriveBannerTimer = 5.0;
            sim.waveTimer = Math.min(sim.waveTimer, 14);
            sim.shakeTimer = 0.55;
            sim.shakePower = 11;
            audioRef.current?.play('boss', mutedRef.current);
            sim.dmgTexts.push({
              x: hero.x,
              y: hero.y - 52,
              vy: -24,
              text: 'OVERDRIVE! COMPLETE 5 LEVEL UPGRADES!',
              color: '#f43f5e',
              life: 2.0,
              maxLife: 2.0,
              big: true,
            });
          }

          // After 5 Overdrive level upgrades (or all upgrades maxed), clear regular spawns & unleash Mega Boss Finale
          if (
            sim.overdrive &&
            !sim.megaBossPhase &&
            !sim.megaBossSpawned &&
            overlayRef.current === 'PLAYING' &&
            (sim.overdriveUpgradesTaken >= 5 || sim.upgradesCompleted)
          ) {
            sim.megaBossPhase = true;
            sim.megaBossSpawned = true;
            sim.finalBossSpawned = true;
            sim.overdriveBannerTimer = 5.0;
            sim.monsters = [];
            sim.projectiles = sim.projectiles.filter((p) => !p.fromEnemy);
            sim.hazards = [];
            const diff = difficultyRef.current;
            const megaCount = diff === 'impossible' ? 3 : diff === 'hard' ? 2 : 1;
            for (let mb = 0; mb < megaCount; mb++) {
              spawnMonster(sim.wave, true, true, false, mb, megaCount);
            }
            sim.shakeTimer = 0.9;
            sim.shakePower = 15;
            audioRef.current?.play('boss', mutedRef.current);
            sim.dmgTexts.push({
              x: hero.x,
              y: hero.y - 56,
              vy: -24,
              text:
                megaCount > 1
                  ? `⚠ ${megaCount} MEGA BOSSES AWAKEN!`
                  : '⚠ MEGA BOSS AWAKENS!',
              color: '#f43f5e',
              life: 2.4,
              maxLife: 2.4,
              big: true,
            });
          }

          // Trigger OMEGA OVERDRIVE only inside Endless Overdrive after Victory
          if (
            sim.endlessMode &&
            sim.overdrive &&
            !sim.omegaOverdrive &&
            overlayRef.current === 'PLAYING' &&
            ((sim.upgradesCompleted && sim.overdriveElapsed >= 6) || sim.overdriveElapsed >= 72)
          ) {
            sim.omegaOverdrive = true;
            sim.omegaElapsed = 0;
            sim.omegaBossTimer = 6.0;
            sim.omegaBannerTimer = 5.5;
            sim.shakeTimer = 1.0;
            sim.shakePower = 16;
            audioRef.current?.play('boss', mutedRef.current);
            for (const em of sim.monsters) {
              em.hp = Math.round(em.hp * 8);
              em.maxHp = Math.round(em.maxHp * 8);
              em.speed *= 1.32;
              em.damage = Math.round(em.damage * 1.85);
            }
            for (let ob = 0; ob < 5; ob++) {
              spawnMonster(sim.wave, true, true, true);
            }
            sim.dmgTexts.push({
              x: hero.x,
              y: hero.y - 58,
              vy: -22,
              text: 'OMEGA OVERDRIVE — TITAN SWARM UNLEASHED!',
              color: '#ef4444',
              life: 2.4,
              maxLife: 2.4,
              big: true,
            });
          }
        }

        // ------------------------------------------------------------------
        // 4. LOCAL HERO AUTO-WEAPONS (Active only when playing, not shielded)
        // ------------------------------------------------------------------
        if (heroCanAct) {
          const effLvl = (id: AbilityId) =>
            sim.chaosWeapon === id ? Math.max(sim.abilities[id], 4) : sim.abilities[id];
          const effAttackRateMult =
            sim.buildMods.attackRateMult *
            (sim.buildMods.quantumFlux && sim.quantumPhase === 'micro' ? 1.28 : 1) *
            (sim.buildMods.temporalDilation ? 1.12 : 1) *
            (sim.buildMods.kineticMomentum
              ? sim.momentumCharge > 0.25
                ? 1 + 0.42 * sim.momentumCharge
                : 0.85
              : 1) *
            (sim.hyperDriveActive > 0 ? 1.65 : 1);
          const weaponDt = dt * effAttackRateMult;
          const effAoeMult =
            sim.buildMods.aoeMult *
            (sim.buildMods.quantumFlux ? (sim.quantumPhase === 'colossus' ? 1.45 : 0.88) : 1);

          const pushPlayerProj = (proj: ProjectileEntity, _triggerEntropy = false) => {
            const mods = sim.buildMods;
            if (!proj.fromEnemy) {
              proj.baseDamage = proj.baseDamage ?? proj.damage;
              if (mods.pierceBonus > 0) {
                proj.pierce = (proj.pierce || 1) + mods.pierceBonus;
              }
              if (mods.spreadRad > 0) {
                const jitter = (Math.random() - 0.5) * mods.spreadRad;
                const spd = Math.hypot(proj.vx, proj.vy);
                const ang = Math.atan2(proj.vy, proj.vx) + jitter;
                proj.vx = Math.cos(ang) * spd;
                proj.vy = Math.sin(ang) * spd;
              }
            }
            sim.projectiles.push(proj);
            if (!proj.fromEnemy && mods.spectralMirror && !proj.fromClone) {
              sim.spectralShotToggle = !sim.spectralShotToggle;
              if (sim.spectralShotToggle) {
                const cloneOffsets = [
                  { x: -44, y: -24 },
                  { x: 44, y: 24 },
                ];
                for (const off of cloneOffsets) {
                  sim.projectiles.push({
                    ...proj,
                    id: sim.nextProjId++,
                    x: proj.x + off.x,
                    y: proj.y + off.y,
                    damage: Math.max(6, Math.round(proj.damage * 0.4)),
                    baseDamage: Math.max(6, Math.round((proj.baseDamage ?? proj.damage) * 0.4)),
                    color: '#f472b6',
                    fromClone: true,
                    hitUids: [],
                  });
                }
              }
            }
          };

          const synSuperconductor = effLvl('orbit') >= 2 && effLvl('lightning') >= 2;
          const synBioThermic = effLvl('poison') >= 2 && effLvl('nova') >= 2;
          const synPhantomWhirlwind = effLvl('slash') >= 2 && effLvl('shuriken') >= 2;
          const synTachyonLattice = effLvl('chrono') >= 2 && effLvl('prism') >= 2;
          const synOrbitalArmada = effLvl('drones') >= 2 && effLvl('laser') >= 2;
          const synExecutionerTether = effLvl('harpoon') >= 2 && effLvl('slash') >= 2;

          // WEAPON 1: Emerald Crescent (AOE/CC Melee blade arc + Lv.2 Blade Parry + Phantom Whirlwind + Executioner's Grasp)
          const slashLvl = effLvl('slash');
          if (slashLvl > 0) {
            sim.cooldowns.slash -= weaponDt;
            if (sim.cooldowns.slash <= 0 && (nearestDist < 280 || sim.monsters.length > 0)) {
              sim.cooldowns.slash = Math.max(0.42, 0.78 - (slashLvl - 1) * 0.075);
              const slashRadius = (114 + (slashLvl - 1) * 18) * effAoeMult;
              const slashDmg = 42 + (slashLvl - 1) * 15;
              const angle = hero.moveAngle;
              const is360 = slashLvl >= 6;
              const slashObj = {
                x: hero.x,
                y: hero.y,
                angle,
                radius: slashRadius,
                color: slashLvl >= 6 ? '#059669' : '#34d399',
              };
              sim.slashes.push({ ...slashObj, life: 0.22, maxLife: 0.22 });
              if (isRealtimeCoop) pendingSlashRef.current = slashObj;
              audioRef.current?.play('slash', mutedRef.current);

              // Lv.2+ Blade Parry: destroys incoming enemy bullets in slash arc (Lv.6 reflects 360° counter-bolts!)
              if (slashLvl >= 2) {
                for (let pi = sim.projectiles.length - 1; pi >= 0; pi--) {
                  const pr = sim.projectiles[pi];
                  if (!pr.fromEnemy) continue;
                  const pd = Math.hypot(pr.x - hero.x, pr.y - hero.y);
                  let parryArc = is360 || pd < 34;
                  if (!parryArc && pd <= slashRadius + 6) {
                    let pdiff = Math.atan2(pr.y - hero.y, pr.x - hero.x) - angle;
                    while (pdiff > Math.PI) pdiff -= Math.PI * 2;
                    while (pdiff < -Math.PI) pdiff += Math.PI * 2;
                    if (Math.abs(pdiff) <= Math.PI * 0.68) parryArc = true;
                  }
                  if (parryArc && pd <= slashRadius + 6) {
                    if (slashLvl >= 6) {
                      pr.fromEnemy = false;
                      pr.vx = -pr.vx * 1.6;
                      pr.vy = -pr.vy * 1.6;
                      pr.color = '#34d399';
                      pr.damage = Math.round(slashDmg * 1.15);
                      pr.life = 1.2;
                      pr.homing = true;
                      pr.kind = 'wind_blade';
                      pr.hitSource = 'aoe';
                    } else {
                      sim.projectiles.splice(pi, 1);
                      sim.particles.push({
                        x: pr.x,
                        y: pr.y,
                        vx: 0,
                        vy: 0,
                        size: 5,
                        color: '#34d399',
                        life: 0.2,
                        maxLife: 0.2,
                      });
                    }
                  }
                }
              }

              // Lv.4 Gale Wave projectile (Lv.6 fires twin gale waves)
              if (slashLvl >= 4) {
                const waves = slashLvl >= 6 ? [-0.22, 0.22] : [0];
                for (const wOff of waves) {
                  const wa = angle + wOff;
                  pushPlayerProj(
                    {
                      id: sim.nextProjId++,
                      x: hero.x + Math.cos(wa) * 22,
                      y: hero.y + Math.sin(wa) * 22,
                      vx: Math.cos(wa) * 560,
                      vy: Math.sin(wa) * 560,
                      radius: 15,
                      damage: Math.round(slashDmg * 1.05),
                      life: 1.15,
                      fromEnemy: false,
                      color: '#34d399',
                      homing: false,
                      kind: 'wind_blade',
                      hitSource: 'aoe',
                      pierce: slashLvl >= 6 ? 8 : 4,
                      hitUids: [],
                    },
                    wOff === waves[0]
                  );
                }
              }

              // Synergy: Phantom Whirlwind launches 3 Shadow Shurikens per slash & marks foes for crits
              if (synPhantomWhirlwind) {
                for (const sOff of [-0.24, 0, 0.24]) {
                  const sa = angle + sOff;
                  pushPlayerProj({
                    id: sim.nextProjId++,
                    x: hero.x + Math.cos(sa) * 18,
                    y: hero.y + Math.sin(sa) * 18,
                    vx: Math.cos(sa) * 560,
                    vy: Math.sin(sa) * 560,
                    radius: 8,
                    damage: Math.round(slashDmg * 0.8),
                    life: 1.3,
                    fromEnemy: false,
                    color: '#c084fc',
                    homing: false,
                    kind: 'shuriken',
                    hitSource: 'aoe',
                    pierce: 3,
                    boomerang: true,
                    bleedOnHit: true,
                    spinAngle: 0,
                    hitUids: [],
                  });
                }
              }

              // Slicing collision
              for (const m of sim.monsters) {
                if (m.spawnTimer > 0) continue;
                const dx = m.x - hero.x;
                const dy = m.y - hero.y;
                const d = Math.hypot(dx, dy);
                if (d <= slashRadius + m.radius) {
                  let inArc = is360 || d < 40;
                  if (!inArc) {
                    let diff = Math.atan2(dy, dx) - angle;
                    while (diff > Math.PI) diff -= Math.PI * 2;
                    while (diff < -Math.PI) diff += Math.PI * 2;
                    const arcHalf = slashLvl >= 2 ? Math.PI * 0.68 : Math.PI * 0.56;
                    if (Math.abs(diff) <= arcHalf) inArc = true;
                  }
                  if (inArc) {
                    // Lv.5 Executioner Blade + Executioner's Grasp synergy
                    const tetheredBonus = synExecutionerTether && ((m.yankTimer && m.yankTimer > 0) || Boolean(m.armorBroken));
                    const crit =
                      Math.random() < (slashLvl >= 5 ? 0.65 : 0.24) ||
                      Boolean(m.marked) ||
                      Boolean(tetheredBonus);
                    let finalDmg = slashDmg * (crit ? 1.7 : 1) * (tetheredBonus ? 1.5 : 1);
                    if (slashLvl >= 5 && !m.isBoss && m.hp <= m.maxHp * 0.25) {
                      finalDmg = Math.max(finalDmg, m.hp);
                    }
                    // Lv.3 Bleed Laceration
                    if (slashLvl >= 3) {
                      m.bleedTimer = 2.5;
                      m.bleedDmg = Math.round(slashDmg * 0.45);
                    }
                    // Lv.6 Cyclone vacuum pull (keeps safe 105px ring so monsters are grouped in arc, never onto player)
                    if (slashLvl >= 6 && d > 105) {
                      m.vx -= (dx / d) * 85;
                      m.vy -= (dy / d) * 85;
                    }
                    const dirLen = d || 1;
                    damageMonster(
                      m,
                      finalDmg,
                      (dx / dirLen) * 115,
                      (dy / dirLen) * 115,
                      crit,
                      isGuestCoop,
                      'aoe'
                    );
                  }
                }
              }
            }
          }

          // WEAPON 2: Arcane Barrage (AUTO-AIM homing bolts)
          const boltLvl = effLvl('bolt');
          if (boltLvl > 0) {
            sim.cooldowns.bolt -= weaponDt;
            if (sim.cooldowns.bolt <= 0 && nearest) {
              sim.cooldowns.bolt = Math.max(0.5, 0.98 - (boltLvl - 1) * 0.08);
              const count =
                (boltLvl >= 6 ? 4 : boltLvl >= 4 ? 3 : boltLvl >= 2 ? 2 : 1) +
                sim.buildMods.bonusProjectiles;
              const targetAngle = Math.atan2(nearest.y - hero.y, nearest.x - hero.x);
              for (let b = 0; b < count; b++) {
                const spread = (b - (count - 1) / 2) * (0.18 + sim.buildMods.spreadRad * 0.25);
                const a = targetAngle + spread;
                pushPlayerProj(
                  {
                    id: sim.nextProjId++,
                    x: hero.x + Math.cos(a) * 18,
                    y: hero.y + Math.sin(a) * 18,
                    vx: Math.cos(a) * (boltLvl >= 4 ? 510 : 450),
                    vy: Math.sin(a) * (boltLvl >= 4 ? 510 : 450),
                    radius: boltLvl >= 6 ? 9 : 7,
                    damage: Math.round(21 + boltLvl * 7),
                    life: 1.6,
                    fromEnemy: false,
                    color: boltLvl >= 6 ? '#0284c7' : '#38bdf8',
                    homing: true,
                    kind: 'bolt',
                    hitSource: 'single',
                    splashRadius: boltLvl >= 3 ? 60 * effAoeMult : undefined,
                    hitUids: [],
                  },
                  b === 0
                );
              }
            }
          }

          // WEAPON 3: Frost Orbitals (AUTO AOE/CC chill + brittle + Lv.3 projectile shatter + Lv.4 pulse + Lv.5 icicles)
          const orbitLvl = effLvl('orbit');
          if (orbitLvl > 0) {
            sim.orbitAngle += weaponDt * (2.25 + orbitLvl * 0.25);
            const orbCount = orbitLvl >= 5 ? 5 : orbitLvl >= 3 ? 3 : 2;
            const orbDist = (74 + orbitLvl * 6) * Math.max(0.85, Math.min(1.4, effAoeMult));
            for (let o = 0; o < orbCount; o++) {
              const a = sim.orbitAngle + (o * Math.PI * 2) / orbCount;
              const ox = hero.x + Math.cos(a) * orbDist;
              const oy = hero.y + Math.sin(a) * orbDist;

              // Lv.3 Glacial Bullet-Shield: shatter enemy bullets directly struck by crystals
              if (orbitLvl >= 3) {
                for (let pi = sim.projectiles.length - 1; pi >= 0; pi--) {
                  const pr = sim.projectiles[pi];
                  if (pr.fromEnemy && Math.hypot(pr.x - ox, pr.y - oy) < 15 + pr.radius) {
                    sim.projectiles.splice(pi, 1);
                    sim.particles.push({
                      x: pr.x,
                      y: pr.y,
                      vx: 0,
                      vy: 0,
                      size: 6,
                      color: '#bae6fd',
                      life: 0.25,
                      maxLife: 0.25,
                    });
                  }
                }
              }

              for (const m of sim.monsters) {
                if (m.spawnTimer > 0 || m.flashTimer > 0) continue;
                const dx = m.x - ox;
                const dy = m.y - oy;
                if (Math.hypot(dx, dy) < m.radius + 14) {
                  const len = Math.hypot(m.x - hero.x, m.y - hero.y) || 1;
                  if (orbitLvl >= 2) {
                    m.slowTimer = 2.6; // Lv.2 Frostbite Brittle
                    m.slowFactor = 0.62;
                  }
                  damageMonster(
                    m,
                    18 + orbitLvl * 6,
                    ((m.x - hero.x) / len) * 82,
                    ((m.y - hero.y) / len) * 82,
                    false,
                    isGuestCoop,
                    'aoe'
                  );
                  // Lv.5 Glacial Fortress icicles
                  if (orbitLvl >= 5 && Math.random() < 0.35) {
                    const ia = a + (Math.random() - 0.5) * 0.8;
                    pushPlayerProj({
                      id: sim.nextProjId++,
                      x: ox,
                      y: oy,
                      vx: Math.cos(ia) * 480,
                      vy: Math.sin(ia) * 480,
                      radius: 5.5,
                      damage: 28,
                      life: 1.0,
                      fromEnemy: false,
                      color: '#bae6fd',
                      homing: false,
                      kind: 'icicle',
                      hitSource: 'aoe',
                      pierce: 3,
                      hitUids: [],
                    });
                  }
                }
              }
            }
            // Lv.4 Blizzard Pulse
            if (orbitLvl >= 4) {
              sim.cooldowns.orbitPulse = (sim.cooldowns.orbitPulse || 4.0) - weaponDt;
              if (sim.cooldowns.orbitPulse <= 0) {
                sim.cooldowns.orbitPulse = 4.0;
                const pulseRad = 155 * effAoeMult;
                sim.novas.push({ x: hero.x, y: hero.y, maxRadius: pulseRad, life: 0.35, maxLife: 0.35, color: '#38bdf8' });
                for (const m of sim.monsters) {
                  if (Math.hypot(m.x - hero.x, m.y - hero.y) <= pulseRad + m.radius) {
                    const stunMult = m.kind === 'juggernaut' ? 0 : m.kind === 'golem' ? 0.45 : 1;
                    m.stunTimer = Math.max(m.stunTimer || 0, (m.isBoss ? 0.35 : 0.7) * stunMult);
                    m.slowTimer = 2.6;
                    m.slowFactor = 0.62;
                    damageMonster(m, 32, 0, 0, false, isGuestCoop, 'aoe');
                  }
                }
              }
            }
          }

          // WEAPON 4: Storm Chain Lightning (AUTO-AIM Conductive Overload + Superconductor synergy)
          const lightLvl = effLvl('lightning');
          if (lightLvl > 0) {
            sim.cooldowns.lightning -= weaponDt;
            if (sim.cooldowns.lightning <= 0 && nearest && nearestDist < 420) {
              sim.cooldowns.lightning = Math.max(0.88, 2.05 - lightLvl * 0.2);
              const jumps =
                (lightLvl >= 5 ? 6 : Math.min(4, 1 + lightLvl)) + (synSuperconductor ? 2 : 0);
              const hitSet = new Set<number>();
              const pts: Array<{ x: number; y: number }> = [{ x: hero.x, y: hero.y }];
              let curX = hero.x;
              let curY = hero.y;
              for (let j = 0; j < jumps; j++) {
                let bestM: MonsterEntity | null = null;
                let bestD = 290 * Math.max(0.85, Math.min(1.4, effAoeMult));
                for (const m of sim.monsters) {
                  if (m.spawnTimer > 0 || hitSet.has(m.uid)) continue;
                  const d = Math.hypot(m.x - curX, m.y - curY);
                  if (d < bestD) {
                    bestD = d;
                    bestM = m;
                  }
                }
                if (!bestM) break;
                hitSet.add(bestM.uid);
                pts.push({ x: bestM.x, y: bestM.y });
                const isConductive =
                  Boolean(bestM.slowTimer && bestM.slowTimer > 0) || Boolean(bestM.inPoisonZone);
                if (lightLvl >= 2 && bestM.kind !== 'juggernaut') {
                  bestM.stunTimer = Math.max(bestM.stunTimer || 0, 0.4);
                }
                let shockDmg = 17 + lightLvl * 5;
                if (lightLvl >= 2 && isConductive) shockDmg *= 1.25;
                if (synSuperconductor && bestM.slowTimer && bestM.slowTimer > 0) {
                  shockDmg *= 1.45;
                  if (bestM.kind !== 'juggernaut') {
                    bestM.stunTimer = Math.max(bestM.stunTimer || 0, bestM.isBoss ? 0.35 : 0.75);
                  }
                }
                damageMonster(bestM, shockDmg, 0, 0, true, isGuestCoop, 'aoe');
                // Lv.3 Electrified Ground pools
                if (lightLvl >= 3) {
                  sim.groundZones.push({
                    id: sim.nextUid++,
                    x: bestM.x,
                    y: bestM.y,
                    radius: 46 * effAoeMult,
                    life: 2.5,
                    maxLife: 2.5,
                    color: '#facc15',
                    kind: 'static',
                    dps: 12 + lightLvl * 3,
                    tickTimer: 0,
                  });
                }
                curX = bestM.x;
                curY = bestM.y;
              }
              if (pts.length > 1) {
                sim.bolts.push({ points: pts, life: 0.24, maxLife: 0.24 });
                if (isRealtimeCoop) pendingBoltRef.current = { points: pts };
              }
              // Lv.4 Thunderclap overhead smite
              if (lightLvl >= 4 && pts.length > 1) {
                const smiteX = pts[1].x;
                const smiteY = pts[1].y;
                const smiteRad = 85 * effAoeMult;
                sim.novas.push({ x: smiteX, y: smiteY, maxRadius: smiteRad, life: 0.25, maxLife: 0.25, color: '#fef08a' });
                for (const m of sim.monsters) {
                  if (Math.hypot(m.x - smiteX, m.y - smiteY) <= smiteRad + m.radius) {
                    if (m.kind !== 'juggernaut') {
                      m.stunTimer = Math.max(m.stunTimer || 0, 0.8);
                    }
                    damageMonster(m, 24, 0, 0, true, isGuestCoop, 'aoe');
                  }
                }
              }
            }
          }

          // WEAPON 5: Meteor Nova (AUTO AOE/CC Ignite DoT + Bio-Thermic Blast synergy)
          const novaLvl = effLvl('nova');
          if (sim.novaEchoTimer > 0) {
            sim.novaEchoTimer -= weaponDt;
            if (sim.novaEchoTimer <= 0) {
              sim.novas.push({
                x: hero.x,
                y: hero.y,
                maxRadius: sim.novaEchoRadius,
                life: 0.32,
                maxLife: 0.32,
                color: '#f97316',
              });
              for (const m of sim.monsters) {
                if (m.spawnTimer > 0) continue;
                const dx = m.x - hero.x;
                const dy = m.y - hero.y;
                const d = Math.hypot(dx, dy) || 1;
                if (d <= sim.novaEchoRadius + m.radius) {
                  m.burnTimer = 2.5;
                  m.burnDmg = 10 + novaLvl * 3;
                  damageMonster(
                    m,
                    sim.novaEchoDmg,
                    (dx / d) * 140,
                    (dy / d) * 140,
                    true,
                    isGuestCoop,
                    'aoe'
                  );
                }
              }
            }
          }
          if (novaLvl > 0) {
            sim.cooldowns.nova -= weaponDt;
            if (sim.cooldowns.nova <= 0) {
              sim.cooldowns.nova = Math.max(1.85, 3.95 - novaLvl * 0.38);
              const maxRad = (150 + novaLvl * 26) * effAoeMult;
              const novaObj = { x: hero.x, y: hero.y, maxRadius: maxRad, color: '#fb7185' };
              sim.novas.push({ ...novaObj, life: 0.42, maxLife: 0.42 });
              if (isRealtimeCoop) pendingNovaRef.current = novaObj;

              // Synergy: Bio-Thermic Detonation ignites overlapping poison clouds into massive emerald plasma blasts
              if (synBioThermic) {
                for (const gz of sim.groundZones) {
                  if (gz.kind === 'poison' && Math.hypot(gz.x - hero.x, gz.y - hero.y) <= maxRad + gz.radius) {
                    const bioRad = gz.radius * 1.45;
                    sim.novas.push({ x: gz.x, y: gz.y, maxRadius: bioRad, life: 0.38, maxLife: 0.38, color: '#34d399' });
                    for (const pm of sim.monsters) {
                      if (pm.spawnTimer <= 0 && Math.hypot(pm.x - gz.x, pm.y - gz.y) <= bioRad + pm.radius) {
                        damageMonster(pm, Math.round((24 + novaLvl * 8) * 0.85), 0, 0, true, isGuestCoop, 'aoe');
                      }
                    }
                  }
                }
              }

              // Lv.2 Scorched Earth ground pool
              if (novaLvl >= 2) {
                sim.groundZones.push({
                  id: sim.nextUid++,
                  x: hero.x,
                  y: hero.y,
                  radius: Math.min(145, maxRad * 0.58),
                  life: 2.5,
                  maxLife: 2.5,
                  color: '#f43f5e',
                  kind: 'scorch',
                  dps: 11 + novaLvl * 2.5,
                  tickTimer: 0,
                });
              }

              // Lv.4 Echo Aftershock (real damaging secondary blast 0.28s later)
              if (novaLvl >= 4) {
                sim.novaEchoTimer = 0.28;
                sim.novaEchoRadius = maxRad * 0.9;
                sim.novaEchoDmg = Math.round((22 + novaLvl * 7.5) * 0.65);
              }

              // Lv.5 Supernova clear enemy bullets
              if (novaLvl >= 5) {
                const clearRad = 450 * Math.max(0.8, Math.min(1.4, effAoeMult));
                sim.projectiles = sim.projectiles.filter(
                  (p) => !p.fromEnemy || Math.hypot(p.x - hero.x, p.y - hero.y) > clearRad
                );
              }

              const kbMult = novaLvl >= 3 ? 250 : 155;
              for (const m of sim.monsters) {
                if (m.spawnTimer > 0) continue;
                const dx = m.x - hero.x;
                const dy = m.y - hero.y;
                const d = Math.hypot(dx, dy) || 1;
                if (d <= maxRad + m.radius) {
                  m.burnTimer = 2.8;
                  m.burnDmg = 10 + novaLvl * 3;
                  damageMonster(
                    m,
                    Math.round(22 + novaLvl * 7.5),
                    (dx / d) * kbMult,
                    (dy / d) * kbMult,
                    true,
                    isGuestCoop,
                    'aoe'
                  );
                }
              }
            }
          }

          // WEAPON 6: Shadow Shuriken (MANUAL AIM Piercing Boomerang + Lv.3 Wall Ricochet + Lv.4 Shadow Mark)
          const shurikenLvl = effLvl('shuriken');
          if (shurikenLvl > 0) {
            sim.cooldowns.shuriken -= weaponDt;
            if (sim.cooldowns.shuriken <= 0 && (nearest || sim.monsters.length > 0)) {
              sim.cooldowns.shuriken = Math.max(0.42, 0.82 - (shurikenLvl - 1) * 0.08);
              audioRef.current?.play('shuriken', mutedRef.current);
              const isEclipse = shurikenLvl >= 5;
              const count = (isEclipse ? 8 : shurikenLvl >= 2 ? 2 : 1) + sim.buildMods.bonusProjectiles;
              const baseAngle = hero.aimAngle;
              for (let s = 0; s < count; s++) {
                const a = isEclipse
                  ? (s * Math.PI * 2) / count
                  : baseAngle + (s - (count - 1) / 2) * (0.24 + sim.buildMods.spreadRad * 0.2);
                pushPlayerProj(
                  {
                    id: sim.nextProjId++,
                    x: hero.x + Math.cos(a) * 16,
                    y: hero.y + Math.sin(a) * 16,
                    vx: Math.cos(a) * 560,
                    vy: Math.sin(a) * 560,
                    radius: 8.5,
                    damage: 34 + shurikenLvl * 11,
                    life: 1.65,
                    maxLife: 1.65,
                    fromEnemy: false,
                    color: '#c084fc',
                    homing: false,
                    kind: 'shuriken',
                    hitSource: 'aoe',
                    pierce: 3 + shurikenLvl,
                    ricochet: shurikenLvl >= 3 ? 3 : 0,
                    boomerang: shurikenLvl >= 2,
                    boomerangTurned: false,
                    bleedOnHit: shurikenLvl >= 4,
                    spinAngle: 0,
                    hitUids: [],
                  },
                  s === 0
                );
              }
            }
          }

          // WEAPON 7: Venom Spore (MOVE-AIM Area Denial tossed along movement direction)
          const poisonLvl = effLvl('poison');
          if (poisonLvl > 0) {
            sim.cooldowns.poison -= weaponDt;
            if (sim.cooldowns.poison <= 0) {
              sim.cooldowns.poison = Math.max(1.25, 2.7 - (poisonLvl - 1) * 0.28);
              audioRef.current?.play('poison', mutedRef.current);
              const spawnCount = poisonLvl >= 3 ? 3 : 2;
              for (let sc = 0; sc < spawnCount; sc++) {
                const spreadA = hero.moveAngle + (sc - (spawnCount - 1) / 2) * 0.45;
                const throwDist = 128 + sc * 26;
                const px = hero.x + Math.cos(spreadA) * throwDist + (Math.random() - 0.5) * 24;
                const py = hero.y + Math.sin(spreadA) * throwDist + (Math.random() - 0.5) * 24;
                sim.groundZones.push({
                  id: sim.nextUid++,
                  x: clamp(px, ARENA_MARGIN + 60, WORLD_W - ARENA_MARGIN - 60),
                  y: clamp(py, ARENA_MARGIN + 60, WORLD_H - ARENA_MARGIN - 60),
                  radius: (56 + poisonLvl * 11) * effAoeMult,
                  life: 4.5,
                  maxLife: 4.5,
                  color: '#22c55e',
                  kind: 'poison',
                  dps: Math.round(14 + poisonLvl * 4.5),
                  tickTimer: 0,
                  slowMult: poisonLvl >= 4 ? 0.45 : 0.72,
                  pullsInward: poisonLvl >= 5,
                });
              }
            }
          }

          // WEAPON 16: Drift Ripper (MOVE-AIM Rebounding & Grinding Turbine Buzzsaws — front + rear kite coverage)
          const sawbladeLvl = effLvl('sawblade');
          if (sawbladeLvl > 0) {
            sim.cooldowns.sawblade -= weaponDt;
            if (sim.cooldowns.sawblade <= 0 && (nearest || sim.monsters.length > 0)) {
              sim.cooldowns.sawblade = Math.max(0.82, 1.48 - (sawbladeLvl - 1) * 0.15);
              audioRef.current?.play('sawblade', mutedRef.current);
              const isMovingNow = Math.abs(hero.vx) > 8 || Math.abs(hero.vy) > 8;
              const baseAng = isMovingNow
                ? hero.moveAngle
                : nearest
                ? Math.atan2(nearest.y - hero.y, nearest.x - hero.x)
                : hero.aimAngle;
              const bladeSpeed = sawbladeLvl >= 4 ? 660 : 540;
              const bladeRadius = (sawbladeLvl >= 4 ? 15.5 : 13) * Math.min(1.3, 0.85 + effAoeMult * 0.15);
              const bladeDmg = Math.round(28 + sawbladeLvl * 9);
              const bladeRicochet = sawbladeLvl >= 4 ? 3 : 2;
              const angles: number[] = [];
              const extraProjs = sim.buildMods.bonusProjectiles;
              if (sawbladeLvl === 1) {
                angles.push(baseAng);
              } else if (sawbladeLvl <= 3) {
                // 1 forward + 1 rear slipstream blade to shred pursuers while kiting
                angles.push(baseAng, baseAng + Math.PI);
              } else if (sawbladeLvl === 4) {
                // 3 forward arc + 1 rear sweeper
                angles.push(baseAng - 0.28, baseAng, baseAng + 0.28, baseAng + Math.PI);
              } else {
                // Lv.5 Apex Maelstrom: 3 forward + 2 angled rear sweepers
                angles.push(
                  baseAng - 0.34,
                  baseAng,
                  baseAng + 0.34,
                  baseAng + Math.PI - 0.28,
                  baseAng + Math.PI + 0.28
                );
              }
              for (let ep = 0; ep < extraProjs; ep++) {
                const sign = ep % 2 === 0 ? 1 : -1;
                angles.push(baseAng + sign * (0.48 + Math.floor(ep / 2) * 0.2));
              }
              angles.forEach((a, s) => {
                pushPlayerProj(
                  {
                    id: sim.nextProjId++,
                    x: hero.x + Math.cos(a) * 18,
                    y: hero.y + Math.sin(a) * 18,
                    vx: Math.cos(a) * bladeSpeed,
                    vy: Math.sin(a) * bladeSpeed,
                    radius: bladeRadius,
                    damage: bladeDmg,
                    baseDamage: bladeDmg,
                    life: sawbladeLvl >= 5 ? 1.75 : 1.5,
                    maxLife: sawbladeLvl >= 5 ? 1.75 : 1.5,
                    fromEnemy: false,
                    color: sawbladeLvl >= 5 ? '#22d3ee' : '#06b6d4',
                    homing: false,
                    kind: 'sawblade',
                    hitSource: 'aoe',
                    pierce: 5 + sawbladeLvl * 2,
                    ricochet: bladeRicochet,
                    spinAngle: 0,
                    grindTimer: 0.46,
                    bleedOnHit: sawbladeLvl >= 3,
                    bleedDps: sawbladeLvl >= 3 ? Math.max(10, Math.round(bladeDmg * 0.18)) : undefined,
                    destroyEnemyBullets: sawbladeLvl >= 3,
                    hitUids: [],
                  },
                  s === 0
                );
              });
            }
          }

          // WEAPON 17: Blaze Surge (MOVE-AIM Smart-Snapping Dragonfire Lance + Thermal Wake + Combustion Burst)
          const pyrojetLvl = effLvl('pyrojet');
          if (pyrojetLvl > 0) {
            sim.cooldowns.pyrojet -= weaponDt;
            if (sim.cooldowns.pyrojet <= 0 && (nearest || sim.monsters.length > 0)) {
              sim.cooldowns.pyrojet = Math.max(0.7, 1.24 - (pyrojetLvl - 1) * 0.12);
              audioRef.current?.play('laser', mutedRef.current);
              const isMovingNow = Math.abs(hero.vx) > 8 || Math.abs(hero.vy) > 8;
              let moveAng = isMovingNow
                ? hero.moveAngle
                : nearest
                ? Math.atan2(nearest.y - hero.y, nearest.x - hero.x)
                : hero.aimAngle;
              const fwdLength = Math.round((280 + pyrojetLvl * 48) * Math.min(1.25, 0.85 + effAoeMult * 0.15));
              // Smart-snap up to ±28° toward highest-priority monster inside forward corridor
              let bestSnapAng: number | null = null;
              let bestSnapScore = -1;
              for (const m of sim.monsters) {
                if (m.spawnTimer > 0 || m.hp <= 0) continue;
                const md = Math.hypot(m.x - hero.x, m.y - hero.y);
                if (md > fwdLength + 80 || md < 10) continue;
                const ma = Math.atan2(m.y - hero.y, m.x - hero.x);
                let diff = ma - moveAng;
                while (diff > Math.PI) diff -= Math.PI * 2;
                while (diff < -Math.PI) diff += Math.PI * 2;
                if (Math.abs(diff) <= 0.49) {
                  const score = (m.isBoss ? 1000 : m.isElite ? 400 : 100) - md * 0.2;
                  if (score > bestSnapScore) {
                    bestSnapScore = score;
                    bestSnapAng = ma;
                  }
                }
              }
              if (bestSnapAng !== null) {
                moveAng = bestSnapAng;
              }

              const fireBlazeLance = (
                ox: number,
                oy: number,
                ang: number,
                len: number,
                width: number,
                dmg: number,
                color: string,
                syncCoop: boolean
              ) => {
                const x2 = ox + Math.cos(ang) * len;
                const y2 = oy + Math.sin(ang) * len;
                const laserVfx = { x1: ox, y1: oy, x2, y2, width, color };
                sim.lasers.push({ ...laserVfx, life: 0.24, maxLife: 0.24 });
                if (isRealtimeCoop && syncCoop) {
                  pendingLaserRef.current = laserVfx;
                }
                const hitHalfWidth = width * 0.65 + 10;
                const hitCombustion: MonsterEntity[] = [];
                for (const m of sim.monsters) {
                  if (m.spawnTimer > 0 || m.hp <= 0) continue;
                  const distToLine = distToSegment(m.x, m.y, ox, oy, x2, y2);
                  if (distToLine <= m.radius + hitHalfWidth) {
                    const wasBurning = Boolean(m.burnTimer && m.burnTimer > 0.15);
                    m.burnTimer = 3.0;
                    m.burnDmg = Math.max(m.burnDmg || 0, 16 + pyrojetLvl * 5);
                    if (pyrojetLvl >= 5) {
                      m.armorBroken = true;
                    }
                    damageMonster(
                      m,
                      dmg,
                      Math.cos(ang) * 140,
                      Math.sin(ang) * 140,
                      pyrojetLvl >= 4 && wasBurning,
                      isGuestCoop,
                      'single'
                    );
                    if (pyrojetLvl >= 4 && wasBurning && hitCombustion.length < 3) {
                      hitCombustion.push(m);
                    }
                  }
                }
                // Lv.4+ Combustion Burst on already-burning targets
                for (const bm of hitCombustion) {
                  const blastRad = 100 * Math.min(1.3, effAoeMult);
                  const blastDmg = Math.round(48 + pyrojetLvl * 11);
                  sim.novas.push({
                    x: bm.x,
                    y: bm.y,
                    maxRadius: blastRad,
                    life: 0.26,
                    maxLife: 0.26,
                    color: '#fb923c',
                  });
                  for (const om of sim.monsters) {
                    if (om.spawnTimer > 0 || om.hp <= 0) continue;
                    if (Math.hypot(om.x - bm.x, om.y - bm.y) <= blastRad + om.radius) {
                      if (!om.isBoss) om.stunTimer = Math.max(om.stunTimer || 0, 0.22);
                      damageMonster(om, blastDmg, 0, 0, false, isGuestCoop, 'aoe');
                    }
                  }
                }
              };

              const baseLanceDmg = Math.round((46 + pyrojetLvl * 14) * (pyrojetLvl >= 3 ? 1.15 : 1));
              const lanceWidth = pyrojetLvl >= 5 ? 18 : pyrojetLvl >= 2 ? 15 : 12;
              const perpX = -Math.sin(moveAng);
              const perpY = Math.cos(moveAng);

              if (pyrojetLvl < 3) {
                fireBlazeLance(hero.x, hero.y, moveAng, fwdLength, lanceWidth, baseLanceDmg, '#f97316', true);
              } else {
                // Lv.3+ Dual parallel forward lances
                const off = 14;
                fireBlazeLance(
                  hero.x + perpX * off,
                  hero.y + perpY * off,
                  moveAng,
                  fwdLength,
                  lanceWidth,
                  Math.round(baseLanceDmg * 0.64),
                  pyrojetLvl >= 5 ? '#fb923c' : '#f97316',
                  true
                );
                fireBlazeLance(
                  hero.x - perpX * off,
                  hero.y - perpY * off,
                  moveAng,
                  fwdLength,
                  lanceWidth,
                  Math.round(baseLanceDmg * 0.64),
                  pyrojetLvl >= 5 ? '#fb923c' : '#f97316',
                  false
                );
              }

              // Lv.3–4 Rear exhaust jet when moving; Lv.5 Twin angled rear-wake meteor lances
              if (pyrojetLvl >= 5) {
                const rearLen = Math.round(fwdLength * 0.78);
                fireBlazeLance(hero.x, hero.y, moveAng + Math.PI - 0.24, rearLen, 14, Math.round(baseLanceDmg * 0.55), '#ef4444', false);
                fireBlazeLance(hero.x, hero.y, moveAng + Math.PI + 0.24, rearLen, 14, Math.round(baseLanceDmg * 0.55), '#ef4444', false);
              } else if (pyrojetLvl >= 3 && isMovingNow) {
                fireBlazeLance(hero.x, hero.y, moveAng + Math.PI, Math.round(fwdLength * 0.58), 14, Math.round(baseLanceDmg * 0.55), '#fb923c', false);
              }

              // Lv.2+ Thermal Wake: leave a compact burning scorch pool along the beam (capped to keep arena clean)
              if (pyrojetLvl >= 2) {
                const scorchZones = sim.groundZones.filter((z) => z.kind === 'scorch');
                if (scorchZones.length >= 4) {
                  const oldestIdx = sim.groundZones.findIndex((z) => z.kind === 'scorch');
                  if (oldestIdx >= 0) sim.groundZones.splice(oldestIdx, 1);
                }
                const dropDist = Math.min(185, fwdLength * 0.45);
                const sx = clamp(hero.x + Math.cos(moveAng) * dropDist, ARENA_MARGIN + 50, WORLD_W - ARENA_MARGIN - 50);
                const sy = clamp(hero.y + Math.sin(moveAng) * dropDist, ARENA_MARGIN + 50, WORLD_H - ARENA_MARGIN - 50);
                sim.groundZones.push({
                  id: sim.nextUid++,
                  x: sx,
                  y: sy,
                  radius: (46 + pyrojetLvl * 7) * Math.min(1.25, effAoeMult),
                  life: 2.8,
                  maxLife: 2.8,
                  color: '#f97316',
                  kind: 'scorch',
                  dps: Math.round(16 + pyrojetLvl * 6),
                  tickTimer: 0,
                  slowMult: 0.78,
                });
              }
            }
          }

          // WEAPON 8: Solar Beam Laser (SINGLE-TARGET Boss/Elite Slicer + Lv.2 Pillar Refraction + Solar Armada)
          const laserLvl = effLvl('laser');
          if (laserLvl > 0) {
            sim.cooldowns.laser -= weaponDt;
            if (sim.cooldowns.laser <= 0) {
              sim.cooldowns.laser = Math.max(0.92, 2.15 - (laserLvl - 1) * 0.25);
              sim.laserSpinAngle += 0.35;
              audioRef.current?.play('laser', mutedRef.current);
              const beamWidth = laserLvl >= 2 ? 24 : 14;
              const beamLen = 780;
              const isCross = laserLvl >= 5;
              const spinOff = isCross ? sim.laserSpinAngle : 0;
              const angles = isCross
                ? [
                    hero.aimAngle + spinOff,
                    hero.aimAngle + spinOff + Math.PI / 2,
                    hero.aimAngle + spinOff + Math.PI,
                    hero.aimAngle + spinOff - Math.PI / 2,
                  ]
                : laserLvl >= 4
                ? [hero.aimAngle - 0.24, hero.aimAngle + 0.24]
                : [hero.aimAngle];

              const laserSegments: Array<{ x1: number; y1: number; x2: number; y2: number; a: number; width: number; dmg: number }> = [];
              const laserDmg = 46 + laserLvl * 14;
              for (const a of angles) {
                const x2 = hero.x + Math.cos(a) * beamLen;
                const y2 = hero.y + Math.sin(a) * beamLen;
                laserSegments.push({ x1: hero.x, y1: hero.y, x2, y2, a, width: beamWidth, dmg: laserDmg });

                // Lv.2 Pillar Refraction: hitting stone pillars refracts into 2 angled side rays!
                if (laserLvl >= 2) {
                  for (const pil of PILLARS) {
                    if (distToSegment(pil.x, pil.y, hero.x, hero.y, x2, y2) <= pil.r + beamWidth * 0.5) {
                      for (const refOff of [-0.65, 0.65]) {
                        const ra = a + refOff;
                        laserSegments.push({
                          x1: pil.x,
                          y1: pil.y,
                          x2: pil.x + Math.cos(ra) * 340,
                          y2: pil.y + Math.sin(ra) * 340,
                          a: ra,
                          width: 14,
                          dmg: Math.round(laserDmg * 0.7),
                        });
                      }
                      break;
                    }
                  }
                }
              }

              let sentLaserVfx = false;
              for (const seg of laserSegments) {
                sim.lasers.push({
                  x1: seg.x1,
                  y1: seg.y1,
                  x2: seg.x2,
                  y2: seg.y2,
                  life: 0.34,
                  maxLife: 0.34,
                  width: seg.width,
                  color: '#f97316',
                });
                if (isRealtimeCoop && !sentLaserVfx) {
                  sentLaserVfx = true;
                  pendingLaserRef.current = {
                    x1: seg.x1,
                    y1: seg.y1,
                    x2: seg.x2,
                    y2: seg.y2,
                    width: seg.width,
                    color: '#f97316',
                  };
                }
                for (const m of sim.monsters) {
                  if (m.spawnTimer > 0) continue;
                  const distToLine = distToSegment(m.x, m.y, seg.x1, seg.y1, seg.x2, seg.y2);
                  if (distToLine <= m.radius + seg.width / 2) {
                    if (laserLvl >= 3 || synOrbitalArmada) {
                      m.burnTimer = 2.6;
                      m.burnDmg = Math.round((16 + laserLvl * 3) * (synOrbitalArmada ? 1.35 : 1));
                    }
                    damageMonster(
                      m,
                      seg.dmg,
                      Math.cos(seg.a) * 105,
                      Math.sin(seg.a) * 105,
                      true,
                      isGuestCoop,
                      'single'
                    );
                  }
                }
              }
            }
          }

          // WEAPON 9: Thunder Hammer (AOE/CC bounded Cataclysmic Earthquake)
          const hammerLvl = effLvl('hammer');
          if (hammerLvl > 0) {
            sim.cooldowns.hammer -= weaponDt;
            if (sim.cooldowns.hammer <= 0 && (nearest || sim.monsters.length > 0)) {
              sim.cooldowns.hammer = Math.max(1.35, 2.95 - (hammerLvl - 1) * 0.3);
              audioRef.current?.play('hammer', mutedRef.current);
              const slamDist = 72;
              const sx = hero.x + Math.cos(hero.moveAngle) * slamDist;
              const sy = hero.y + Math.sin(hero.moveAngle) * slamDist;
              const slamRad = (112 + hammerLvl * 20) * effAoeMult;
              sim.hammers.push({ x: sx, y: sy, radius: slamRad, life: 0.45, maxLife: 0.45 });
              if (isRealtimeCoop) {
                pendingHammerRef.current = { x: sx, y: sy, radius: slamRad };
              }
              sim.shakeTimer = 0.2;
              sim.shakePower = 7;

              // Lv.2 Seismic Fissures
              if (hammerLvl >= 2) {
                for (let fa = -0.3; fa <= 0.3; fa += 0.3) {
                  const fx = sx + Math.cos(hero.moveAngle + fa) * 110;
                  const fy = sy + Math.sin(hero.moveAngle + fa) * 110;
                  sim.groundZones.push({
                    id: sim.nextUid++,
                    x: fx,
                    y: fy,
                    radius: 54 * effAoeMult,
                    life: 2.2,
                    maxLife: 2.2,
                    color: '#eab308',
                    kind: 'fissure',
                    dps: 24 + hammerLvl * 3,
                    tickTimer: 0,
                  });
                }
              }

              // Lv.4 Titan rock shrapnel
              if (hammerLvl >= 4) {
                for (let r = 0; r < 4; r++) {
                  const ra = hero.moveAngle + (r * Math.PI) / 2;
                  pushPlayerProj(
                    {
                      id: sim.nextProjId++,
                      x: sx,
                      y: sy,
                      vx: Math.cos(ra) * 440,
                      vy: Math.sin(ra) * 440,
                      radius: 9,
                      damage: 30 + hammerLvl * 4,
                      life: 0.85,
                      fromEnemy: false,
                      color: '#fef08a',
                      homing: false,
                      kind: 'debris',
                      hitSource: 'aoe',
                      pierce: 2,
                      hitUids: [],
                    },
                    r === 0
                  );
                }
              }

              // Lv.5 Cataclysmic Earthquake (bounded 540px tectonic slam & local bullet clear)
              if (hammerLvl >= 5) {
                const quakeRadius = 540 * Math.max(0.75, Math.min(1.4, effAoeMult));
                sim.novas.push({ x: sx, y: sy, maxRadius: quakeRadius, life: 0.45, maxLife: 0.45, color: '#eab308' });
                sim.projectiles = sim.projectiles.filter(
                  (p) => !p.fromEnemy || Math.hypot(p.x - sx, p.y - sy) > quakeRadius
                );
                for (const m of sim.monsters) {
                  if (m.spawnTimer > 0) continue;
                  if (Math.hypot(m.x - sx, m.y - sy) <= quakeRadius + m.radius) {
                    const stunMult = m.kind === 'juggernaut' ? 0 : m.kind === 'golem' ? 0.45 : 1;
                    m.stunTimer = Math.max(m.stunTimer || 0, (m.isBoss ? 0.45 : 0.85) * stunMult);
                    damageMonster(m, 42, 0, 0, true, isGuestCoop, 'aoe');
                  }
                }
              }

              // Damage monsters in crater
              for (const m of sim.monsters) {
                if (m.spawnTimer > 0) continue;
                const d = Math.hypot(m.x - sx, m.y - sy);
                if (d <= slamRad + m.radius) {
                  if (hammerLvl >= 3 && m.kind !== 'juggernaut') {
                    const stunMult = m.kind === 'golem' ? 0.45 : 1;
                    m.stunTimer = Math.max(m.stunTimer || 0, (m.isBoss ? 0.45 : 0.85) * stunMult);
                  }
                  const ang = Math.atan2(m.y - sy, m.x - sx) || hero.moveAngle;
                  damageMonster(m, 44 + hammerLvl * 16, Math.cos(ang) * 210, Math.sin(ang) * 210, true, isGuestCoop, 'aoe');
                }
              }
            }
          }

          // WEAPON 10: Sentinel Drones (AUTO-AIM Hunter Protocol + Interceptor Shield + Armada Rockets)
          const dronesLvl = effLvl('drones');
          if (dronesLvl > 0) {
            const droneCount = dronesLvl >= 5 ? 3 : dronesLvl >= 2 ? 2 : 1;
            sim.cooldowns.dronesPulse -= weaponDt;
            if (sim.cooldowns.dronesPulse <= 0 && nearest) {
              sim.cooldowns.dronesPulse = dronesLvl >= 3 ? 0.42 : 0.62;
              let priorityTarget: MonsterEntity | null = null;
              if (dronesLvl >= 2) {
                let bestPrioDist = 600;
                for (const m of sim.monsters) {
                  if (m.spawnTimer > 0) continue;
                  if (m.kind === 'drake' || m.kind === 'juggernaut' || m.isElite || m.isBoss) {
                    const md = Math.hypot(m.x - hero.x, m.y - hero.y);
                    if (md < bestPrioDist) {
                      bestPrioDist = md;
                      priorityTarget = m;
                    }
                  }
                }
              }
              for (let d = 0; d < droneCount; d++) {
                const da = (now / 1000) * 2.8 + (d * Math.PI * 2) / droneCount;
                const dx = hero.x + Math.cos(da) * 58;
                const dy = hero.y + Math.sin(da) * 58;
                const tgt = (d >= 1 && priorityTarget) ? priorityTarget : nearest;
                const toTargetAngle = Math.atan2(tgt.y - dy, tgt.x - dx);
                const shotCount = 1 + (d === 0 ? Math.min(2, sim.buildMods.bonusProjectiles) : 0);
                for (let sc = 0; sc < shotCount; sc++) {
                  const sa = toTargetAngle + (sc - (shotCount - 1) / 2) * 0.14;
                  pushPlayerProj(
                    {
                      id: sim.nextProjId++,
                      x: dx,
                      y: dy,
                      vx: Math.cos(sa) * (dronesLvl >= 3 ? 660 : 580),
                      vy: Math.sin(sa) * (dronesLvl >= 3 ? 660 : 580),
                      radius: 5.5,
                      damage: Math.round(18 + dronesLvl * 7),
                      life: 1.25,
                      fromEnemy: false,
                      color: '#06b6d4',
                      homing: false,
                      kind: 'drone_laser',
                      hitSource: 'single',
                      pierce: dronesLvl >= 3 ? 2 : 1,
                      hitUids: [],
                    },
                    d === 0 && sc === 0
                  );
                }
                // Synergy: Solar Armada lets Sentinel drones fire piercing Solar Beams & ignite targets (+35% burn)
                if (synOrbitalArmada && d === 0 && Math.random() < 0.36) {
                  const beamTgt = priorityTarget || tgt;
                  const ba = Math.atan2(beamTgt.y - dy, beamTgt.x - dx);
                  const lx2 = dx + Math.cos(ba) * 390;
                  const ly2 = dy + Math.sin(ba) * 390;
                  sim.lasers.push({ x1: dx, y1: dy, x2: lx2, y2: ly2, life: 0.22, maxLife: 0.22, width: 10, color: '#fb923c' });
                  if (isRealtimeCoop && !pendingLaserRef.current) {
                    pendingLaserRef.current = { x1: dx, y1: dy, x2: lx2, y2: ly2, width: 10, color: '#fb923c' };
                  }
                  for (const lm of sim.monsters) {
                    if (lm.spawnTimer <= 0 && distToSegment(lm.x, lm.y, dx, dy, lx2, ly2) <= lm.radius + 8) {
                      lm.burnTimer = Math.max(lm.burnTimer || 0, 2.4);
                      lm.burnDmg = Math.max(lm.burnDmg || 0, Math.round((16 + dronesLvl * 4) * 1.35));
                      damageMonster(lm, Math.round(24 + dronesLvl * 5.5), 0, 0, true, isGuestCoop, 'single');
                    }
                  }
                }
              }
            }
            // Lv.5 Overclocked Armada: fire homing micro-rockets
            if (dronesLvl >= 5 && nearest) {
              sim.cooldowns.droneRocketPulse -= weaponDt;
              if (sim.cooldowns.droneRocketPulse <= 0) {
                sim.cooldowns.droneRocketPulse = 1.0;
                for (let d = 0; d < droneCount; d++) {
                  const da = (now / 1000) * 2.8 + (d * Math.PI * 2) / droneCount;
                  const dx = hero.x + Math.cos(da) * 58;
                  const dy = hero.y + Math.sin(da) * 58;
                  const ra = Math.atan2(nearest.y - dy, nearest.x - dx) + (d - 1) * 0.35;
                  pushPlayerProj({
                    id: sim.nextProjId++,
                    x: dx,
                    y: dy,
                    vx: Math.cos(ra) * 440,
                    vy: Math.sin(ra) * 440,
                    radius: 7.5,
                    damage: Math.round(36 + dronesLvl * 6),
                    life: 1.6,
                    fromEnemy: false,
                    color: '#fb923c',
                    homing: true,
                    kind: 'micro_rocket',
                    hitSource: 'single',
                    splashRadius: 68 * effAoeMult,
                    hitUids: [],
                  });
                }
              }
            }
            // Lv.4 Interceptor Shield: destroy enemy projectiles within 48px of any drone
            if (dronesLvl >= 4) {
              for (let d = 0; d < droneCount; d++) {
                const da = (now / 1000) * 2.8 + (d * Math.PI * 2) / droneCount;
                const dx = hero.x + Math.cos(da) * 58;
                const dy = hero.y + Math.sin(da) * 58;
                for (let pi = sim.projectiles.length - 1; pi >= 0; pi--) {
                  const pr = sim.projectiles[pi];
                  if (pr.fromEnemy && Math.hypot(pr.x - dx, pr.y - dy) < 48) {
                    sim.projectiles.splice(pi, 1);
                    sim.particles.push({
                      x: pr.x,
                      y: pr.y,
                      vx: 0,
                      vy: 0,
                      size: 5,
                      color: '#38bdf8',
                      life: 0.25,
                      maxLife: 0.25,
                    });
                  }
                }
              }
            }
          }

          // WEAPON 11: Kinetic Harpoon (MANUAL AIM Skill-Shot Armor-Piercing Spear)
          const harpoonLvl = effLvl('harpoon');
          if (harpoonLvl > 0) {
            sim.cooldowns.harpoon -= weaponDt;
            if (sim.cooldowns.harpoon <= 0 && sim.monsters.length > 0) {
              sim.cooldowns.harpoon = Math.max(0.72, 1.52 - harpoonLvl * 0.17);
              audioRef.current?.play('harpoon', mutedRef.current);
              const harpoonCount = (harpoonLvl >= 5 ? 4 : harpoonLvl >= 3 ? 2 : 1) + Math.min(2, sim.buildMods.bonusProjectiles);
              for (let ti = 0; ti < harpoonCount; ti++) {
                const spreadStep = harpoonCount >= 4 ? 0.14 : 0.18;
                const a = hero.aimAngle + (ti - (harpoonCount - 1) / 2) * (spreadStep + sim.buildMods.spreadRad * 0.2);
                pushPlayerProj(
                  {
                    id: sim.nextProjId++,
                    x: hero.x + Math.cos(a) * 20,
                    y: hero.y + Math.sin(a) * 20,
                    vx: Math.cos(a) * 960,
                    vy: Math.sin(a) * 960,
                    radius: 13,
                    damage: 56 + harpoonLvl * 20,
                    life: 0.95,
                    fromEnemy: false,
                    color: '#f59e0b',
                    homing: false,
                    kind: 'harpoon_spear',
                    hitSource: 'single',
                    pierce: harpoonLvl >= 3 ? 4 : 3,
                    hitUids: [],
                  },
                  ti === 0
                );
              }
            }
          }

          // WEAPON 12: Chrono Needle (CURSOR AIM Temporal Lancets -> 3-stack Time Dilation burst)
          const chronoLvl = effLvl('chrono');
          if (chronoLvl > 0) {
            sim.cooldowns.chrono -= weaponDt * (synTachyonLattice ? 1.3 : 1);
            if (chronoLvl > 0 && sim.cooldowns.chrono <= 0) {
              sim.cooldowns.chrono = Math.max(0.62, 1.08 - chronoLvl * 0.1);
              audioRef.current?.play('chrono', mutedRef.current);
              const count =
                (chronoLvl >= 5 ? 3 : chronoLvl >= 2 ? 2 : 1) + sim.buildMods.bonusProjectiles;
              const baseAngle = hero.aimAngle;
              const speed = chronoLvl >= 5 ? 800 : 700;
              for (let c = 0; c < count; c++) {
                const a = baseAngle + (c - (count - 1) / 2) * (0.18 + sim.buildMods.spreadRad * 0.2);
                pushPlayerProj(
                  {
                    id: sim.nextProjId++,
                    x: hero.x + Math.cos(a) * 16,
                    y: hero.y + Math.sin(a) * 16,
                    vx: Math.cos(a) * speed,
                    vy: Math.sin(a) * speed,
                    radius: chronoLvl >= 5 ? 8 : 7,
                    damage: Math.round(25 + chronoLvl * 8.5),
                    life: 1.25,
                    fromEnemy: false,
                    color: chronoLvl >= 5 ? '#a5b4fc' : '#818cf8',
                    homing: false,
                    kind: 'chrono_needle',
                    hitSource: 'single',
                    pierce: chronoLvl >= 5 ? 4 : chronoLvl >= 4 ? 3 : 2,
                    hitUids: [],
                  },
                  c === 0
                );
              }
            }
          }

          // WEAPON 13: Mirage Decoy (UTILITY taunting holographic clone + reflective shield + quantum twin)
          const decoyLvl = effLvl('decoy');
          if (decoyLvl > 0) {
            sim.cooldowns.decoy -= weaponDt;
            if (sim.cooldowns.decoy <= 0) {
              sim.cooldowns.decoy = Math.max(4.2, 8.8 - decoyLvl * 0.75);
              audioRef.current?.play('decoy', mutedRef.current);
              sim.decoys.push({
                id: sim.nextUid++,
                x: clamp(hero.x + (Math.random() - 0.5) * 90, ARENA_MARGIN + 40, WORLD_W - ARENA_MARGIN - 40),
                y: clamp(hero.y + (Math.random() - 0.5) * 90, ARENA_MARGIN + 40, WORLD_H - ARENA_MARGIN - 40),
                hp: 120 + decoyLvl * 50,
                maxHp: 120 + decoyLvl * 50,
                life: 5.5,
                maxLife: 5.5,
                shootTimer: 0,
                isSuper: decoyLvl >= 5,
              });
            }
          }

          // WEAPON 14: Prism Refractor (AUTO AOE/CC Prismatic Ruby/Sapphire/Emerald cycling + Tachyon Singularity)
          const prismLvl = effLvl('prism');
          if (prismLvl > 0) {
            const targetPrisms = prismLvl >= 5 ? 5 : prismLvl >= 4 ? 4 : prismLvl >= 2 ? 3 : 2;
            const orbitDist = (prismLvl >= 5 ? 168 : 138) * Math.max(0.82, Math.min(1.4, effAoeMult));
            if (sim.prisms.length !== targetPrisms) {
              sim.prisms = Array.from({ length: targetPrisms }, (_, idx) => ({
                id: idx + 1,
                orbitAngle: (idx * Math.PI * 2) / targetPrisms,
                orbitDist,
              }));
            }
            const rotSpeed = prismLvl >= 5 ? 2.4 : 1.15;
            for (const p of sim.prisms) {
              p.orbitAngle += weaponDt * rotSpeed;
              p.orbitDist = orbitDist;
            }

            sim.cooldowns.prism -= weaponDt;
            if (sim.cooldowns.prism <= 0 && sim.prisms.length >= 2) {
              sim.cooldowns.prism = Math.max(0.55, 1.45 - prismLvl * 0.18);
              sim.prismCycleIndex = (sim.prismCycleIndex + 1) % 3;
              const spectrumMode = sim.prismCycleIndex === 0 ? 'ruby' : sim.prismCycleIndex === 1 ? 'sapphire' : 'emerald';
              const specColor =
                spectrumMode === 'ruby' ? '#fb7185' : spectrumMode === 'sapphire' ? '#38bdf8' : '#2dd4bf';
              audioRef.current?.play('prism', mutedRef.current);
              const pts = sim.prisms.map((p) => ({
                x: hero.x + Math.cos(p.orbitAngle) * p.orbitDist,
                y: hero.y + Math.sin(p.orbitAngle) * p.orbitDist,
                angle: p.orbitAngle,
              }));

              const beamSegments: Array<{ x1: number; y1: number; x2: number; y2: number; width: number; color: string }> = [];
              if (prismLvl >= 5) {
                for (let a = 0; a < pts.length; a++) {
                  for (let b = a + 1; b < pts.length; b++) {
                    beamSegments.push({ x1: pts[a].x, y1: pts[a].y, x2: pts[b].x, y2: pts[b].y, width: 12, color: specColor });
                  }
                }
              } else {
                for (let a = 0; a < pts.length; a++) {
                  const next = pts[(a + 1) % pts.length];
                  beamSegments.push({ x1: pts[a].x, y1: pts[a].y, x2: next.x, y2: next.y, width: 10, color: specColor });
                }
              }

              // Lv.3 Refraction Splinter: each vertex shoots 2 outward refracted beams
              if (prismLvl >= 3) {
                for (const pt of pts) {
                  for (const off of [-0.45, 0.45]) {
                    const sa = pt.angle + off;
                    beamSegments.push({
                      x1: pt.x,
                      y1: pt.y,
                      x2: pt.x + Math.cos(sa) * 260,
                      y2: pt.y + Math.sin(sa) * 260,
                      width: 7,
                      color: specColor,
                    });
                  }
                }
              }

              const hitByPrism = new Set<number>();
              const baseDmg = Math.round((15 + prismLvl * 5.5) * (prismLvl >= 4 ? 1.35 : 1));
              let sentPrismLaser = false;
              for (const seg of beamSegments) {
                sim.lasers.push({
                  x1: seg.x1,
                  y1: seg.y1,
                  x2: seg.x2,
                  y2: seg.y2,
                  life: 0.24,
                  maxLife: 0.24,
                  width: seg.width,
                  color: seg.color,
                });
                if (isRealtimeCoop && !sentPrismLaser) {
                  sentPrismLaser = true;
                  pendingLaserRef.current = {
                    x1: seg.x1,
                    y1: seg.y1,
                    x2: seg.x2,
                    y2: seg.y2,
                    width: seg.width,
                    color: seg.color,
                  };
                }
                for (const m of sim.monsters) {
                  if (m.spawnTimer > 0 || hitByPrism.has(m.uid)) continue;
                  if (distToSegment(m.x, m.y, seg.x1, seg.y1, seg.x2, seg.y2) <= m.radius + seg.width * 0.7) {
                    hitByPrism.add(m.uid);
                    if (spectrumMode === 'ruby') {
                      m.burnTimer = 2.0;
                      m.burnDmg = 10 + prismLvl * 2.5;
                    } else if (spectrumMode === 'sapphire') {
                      m.slowTimer = Math.max(m.slowTimer || 0, 1.4);
                      m.slowFactor = 0.5;
                    } else {
                      m.prismHeated = true;
                    }
                    if (prismLvl >= 4) m.prismHeated = true;
                    if (synTachyonLattice) {
                      m.chronoNeedles = (m.chronoNeedles || 0) + 1;
                    }
                    damageMonster(m, baseDmg, 0, 0, prismLvl >= 4, isGuestCoop, 'aoe');
                  }
                }
              }
            }
          }

          // UTILITY / PASSIVE: Crystal Haste (Magnet)
          const magnetLvl = effLvl('magnet');
          if (magnetLvl >= 2) {
            sim.cooldowns.magnetPulse -= dt;
            if (sim.cooldowns.magnetPulse <= 0) {
              sim.cooldowns.magnetPulse = 14;
              for (const cr of sim.crystals) {
                const cdx = hero.x - cr.x;
                const cdy = hero.y - cr.y;
                const cd = Math.hypot(cdx, cdy) || 1;
                cr.vx = (cdx / cd) * 600;
                cr.vy = (cdy / cd) * 600;
              }
            }
          }
          if (magnetLvl >= 5 && !sim.aegisReady) {
            sim.cooldowns.aegisTimer += dt * (sim.omegaOverdrive ? 0.25 : 1);
            if (sim.cooldowns.aegisTimer >= (sim.omegaOverdrive ? 14 : 10)) {
              sim.aegisReady = true;
              sim.cooldowns.aegisTimer = 0;
            }
          }
        }

        // ------------------------------------------------------------------
        // 4B. GROUND ZONES, LASERS, HAMMER SLAMS, HARPOONS, HAZARDS, RUNES & DECOYS
        // ------------------------------------------------------------------
        // Reset per-frame poison membership so leaving a poison puddle immediately ends poison effects
        for (const m of sim.monsters) {
          m.inPoisonZone = false;
          m.poisonDmg = 0;
        }
        for (const gz of sim.groundZones) {
          const isSingularity = gz.kind === 'static' && Boolean(gz.pullsInward);
          const pullRad = isSingularity ? Math.max(gz.radius, 500) : gz.radius;
          for (const m of sim.monsters) {
            if (m.spawnTimer > 0) continue;
            const gdx = gz.x - m.x;
            const gdy = gz.y - m.y;
            const gd = Math.hypot(gdx, gdy);
            if (gd <= gz.radius + m.radius) {
              if (gz.kind === 'poison') {
                m.inPoisonZone = true;
                m.poisonDmg = Math.max(m.poisonDmg || 0, gz.dps);
              }
              if (gz.slowMult) {
                m.slowTimer = Math.max(m.slowTimer || 0, 0.18);
                m.slowFactor = Math.min(m.slowFactor ?? 1, gz.slowMult);
              }
            }
            if (gz.pullsInward && gd <= pullRad + m.radius && gd > 22) {
              const pullStrength = isSingularity ? (m.isBoss ? 105 : 235) : 120;
              const nextX = m.x + (gdx / gd) * pullStrength * dt;
              const nextY = m.y + (gdy / gd) * pullStrength * dt;
              const curHeroDist = Math.hypot(m.x - hero.x, m.y - hero.y);
              const nextHeroDist = Math.hypot(nextX - hero.x, nextY - hero.y);
              // Safety cushion: never drag monsters into the player's personal 130px safety bubble
              if (nextHeroDist >= 130 || nextHeroDist >= curHeroDist) {
                m.x = nextX;
                m.y = nextY;
                if (isSingularity && curHeroDist < 190) {
                  m.yankTimer = Math.max(m.yankTimer || 0, 0.25);
                }
              } else if (isSingularity) {
                // Suppress contact damage if hero walks right through an active vortex
                m.yankTimer = Math.max(m.yankTimer || 0, 0.25);
              }
            }
          }
        }

        for (let gi = sim.groundZones.length - 1; gi >= 0; gi--) {
          const gz = sim.groundZones[gi];
          gz.life -= dt;
          let steppedMine = false;
          if (gz.detonateOnTouch && gz.life > 0) {
            for (const m of sim.monsters) {
              if (m.spawnTimer > 0 || m.hp <= 0) continue;
              if (Math.hypot(m.x - gz.x, m.y - gz.y) <= gz.radius * 0.68 + m.radius) {
                steppedMine = true;
                break;
              }
            }
          }
          if (gz.life <= 0 || steppedMine) {
            if (gz.implodeDmg && gz.implodeDmg > 0) {
              const blastRad = gz.detonateOnTouch ? gz.radius * 1.45 : gz.radius * 0.95;
              const blastColor = gz.detonateOnTouch ? '#38bdf8' : '#a5b4fc';
              sim.novas.push({ x: gz.x, y: gz.y, maxRadius: blastRad, life: 0.35, maxLife: 0.35, color: blastColor });
              for (const m of sim.monsters) {
                if (m.spawnTimer > 0 || m.hp <= 0) continue;
                const d = Math.hypot(m.x - gz.x, m.y - gz.y);
                if (d <= blastRad + m.radius) {
                  if (!m.isBoss) m.stunTimer = Math.max(m.stunTimer || 0, gz.detonateOnTouch ? 1.0 : 0.85);
                  if (gz.detonateOnTouch) {
                    m.slowTimer = Math.max(m.slowTimer || 0, 2.0);
                    m.slowFactor = Math.min(m.slowFactor ?? 1, 0.55);
                  }
                  damageMonster(m, gz.implodeDmg, 0, 0, true, isGuestCoop, 'aoe');
                }
              }
            }
            sim.groundZones.splice(gi, 1);
            continue;
          }
          gz.tickTimer += dt;
          if (gz.tickTimer >= 0.25) {
            gz.tickTimer = 0;
            const tickDmg = gz.dps * 0.25;
            for (const m of sim.monsters) {
              if (m.spawnTimer > 0) continue;
              const gd = Math.hypot(m.x - gz.x, m.y - gz.y);
              if (gd <= gz.radius + m.radius) {
                damageMonster(m, tickDmg, 0, 0, false, isGuestCoop, 'aoe');
              }
            }
          }
        }

        for (let li = sim.lasers.length - 1; li >= 0; li--) {
          sim.lasers[li].life -= dt;
          if (sim.lasers[li].life <= 0) sim.lasers.splice(li, 1);
        }

        for (let hi = sim.hammers.length - 1; hi >= 0; hi--) {
          sim.hammers[hi].life -= dt;
          if (sim.hammers[hi].life <= 0) sim.hammers.splice(hi, 1);
        }

        for (let hpi = sim.harpoons.length - 1; hpi >= 0; hpi--) {
          const hpEff = sim.harpoons[hpi];
          hpEff.life -= dt;
          hpEff.heroX = hero.x;
          hpEff.heroY = hero.y;
          const tm = sim.monsters.find((m) => m.uid === hpEff.targetUid);
          if (tm) {
            hpEff.targetX = tm.x;
            hpEff.targetY = tm.y;
          }
          if (hpEff.life <= 0) sim.harpoons.splice(hpi, 1);
        }

        // Boss / Volatile telegraphed meteor hazards
        for (let hzi = sim.hazards.length - 1; hzi >= 0; hzi--) {
          const hz = sim.hazards[hzi];
          hz.timer -= dt;
          if (hz.timer <= 0 && !hz.impacted) {
            hz.impacted = true;
            audioRef.current?.play('hazard', mutedRef.current);
            sim.novas.push({
              x: hz.x,
              y: hz.y,
              maxRadius: hz.radius,
              life: 0.35,
              maxLife: 0.35,
              color: '#f43f5e',
            });
            if (
              !isDefeated &&
              !localShielded &&
              hero.dashTimer <= 0 &&
              hero.invulnTimer <= 0 &&
              Math.hypot(hero.x - hz.x, hero.y - hz.y) <= hz.radius + hero.radius * 0.6
            ) {
              if (sim.abilities.magnet >= 5 && sim.aegisReady) {
                sim.aegisReady = false;
                sim.cooldowns.aegisTimer = 0;
                hero.invulnTimer = sim.omegaOverdrive ? 0.45 : 1.4;
              } else {
                const taken = Math.round(22 * sim.buildMods.damageTakenMult);
                const prevHp = hero.hp;
                hero.hp = Math.max(0, hero.hp - taken);
                sim.totalHealthLost += Math.max(0, Math.round(prevHp - hero.hp));
                hero.invulnTimer = sim.omegaOverdrive
                  ? Math.min(0.45, scale.profile.invulnDuration)
                  : scale.profile.invulnDuration;
                audioRef.current?.play('hurt', mutedRef.current);
              }
            }
            sim.hazards.splice(hzi, 1);
          }
        }

        // Battlefield Power Runes pickup
        for (let rni = sim.runes.length - 1; rni >= 0; rni--) {
          const rn = sim.runes[rni];
          rn.life -= dt;
          if (rn.life <= 0) {
            sim.runes.splice(rni, 1);
            continue;
          }
          if (heroCanAct && Math.hypot(hero.x - rn.x, hero.y - rn.y) <= hero.radius + 24) {
            audioRef.current?.play('rune', mutedRef.current);
            if (rn.kind === 'overdrive') {
              sim.frenzyTimer = 6.0;
              sim.dmgTexts.push({ x: hero.x, y: hero.y - 34, vy: -32, text: 'DMG BOOST +25% (6s)!', color: '#f97316', life: 1.2, maxLife: 1.2, big: true });
            } else if (rn.kind === 'freeze') {
              for (const m of sim.monsters) {
                m.stunTimer = Math.max(m.stunTimer || 0, m.isBoss ? 1.0 : 2.0);
              }
              sim.novas.push({ x: hero.x, y: hero.y, maxRadius: 420, life: 0.45, maxLife: 0.45, color: '#38bdf8' });
              sim.dmgTexts.push({ x: hero.x, y: hero.y - 34, vy: -32, text: 'FROST NOVA!', color: '#38bdf8', life: 1.2, maxLife: 1.2, big: true });
            } else if (rn.kind === 'magnet') {
              for (const cr of sim.crystals) {
                const cdx = hero.x - cr.x;
                const cdy = hero.y - cr.y;
                const cd = Math.hypot(cdx, cdy) || 1;
                cr.vx = (cdx / cd) * 760;
                cr.vy = (cdy / cd) * 760;
              }
              sim.dmgTexts.push({ x: hero.x, y: hero.y - 34, vy: -32, text: 'MAGNET SURGE!', color: '#a855f7', life: 1.2, maxLife: 1.2, big: true });
            } else if (rn.kind === 'nuke') {
              sim.novas.push({ x: hero.x, y: hero.y, maxRadius: 420, life: 0.5, maxLife: 0.5, color: '#facc15' });
              for (const m of sim.monsters) {
                if (Math.hypot(m.x - hero.x, m.y - hero.y) <= 420) {
                  damageMonster(m, 85, 0, 0, true, isGuestCoop);
                }
              }
              sim.dmgTexts.push({ x: hero.x, y: hero.y - 34, vy: -32, text: 'SOLAR NUKE!', color: '#facc15', life: 1.2, maxLife: 1.2, big: true });
            }
            sim.runes.splice(rni, 1);
          }
        }

        // Arcane Barrels (detonated by dash ram, slashes, hammers, or lasers)
        for (let bi = sim.barrels.length - 1; bi >= 0; bi--) {
          const b = sim.barrels[bi];
          let triggered = false;
          if (heroCanAct && hero.dashTimer > 0 && Math.hypot(hero.x - b.x, hero.y - b.y) <= hero.radius + b.radius + 14) {
            triggered = true;
          }
          if (!triggered) {
            for (const sl of sim.slashes) {
              if (sl.life > sl.maxLife - 0.08 && Math.hypot(sl.x - b.x, sl.y - b.y) <= sl.radius + b.radius) {
                triggered = true;
                break;
              }
            }
          }
          if (!triggered) {
            for (const hs of sim.hammers) {
              if (hs.life > hs.maxLife - 0.08 && Math.hypot(hs.x - b.x, hs.y - b.y) <= hs.radius + b.radius) {
                triggered = true;
                break;
              }
            }
          }
          if (!triggered) {
            for (const lb of sim.lasers) {
              if (distToSegment(b.x, b.y, lb.x1, lb.y1, lb.x2, lb.y2) <= b.radius + lb.width * 0.6) {
                triggered = true;
                break;
              }
            }
          }
          if (triggered) {
            detonateBarrel(bi, isGuestCoop);
            bi = Math.min(bi, sim.barrels.length);
          }
        }

        // Golden Treasure Chests (Boss Jackpots & Field Chests)
        for (let chi = sim.chests.length - 1; chi >= 0; chi--) {
          const ch = sim.chests[chi];
          if (worldAuthority) {
            ch.life -= dt;
            if (ch.life <= 0) {
              sim.chests.splice(chi, 1);
              continue;
            }
          }
          if (heroCanAct && Math.hypot(hero.x - ch.x, hero.y - ch.y) <= hero.radius + 26) {
            audioRef.current?.play('chest', mutedRef.current);
            sim.chests.splice(chi, 1);
            if (ch.kind === 'boss') {
              sim.pendingUpgrades += 1;
              for (let gc = 0; gc < 4; gc++) {
                const ga = (gc * Math.PI * 2) / 4;
                sim.crystals.push({
                  id: sim.nextCrystalId++,
                  x: ch.x + Math.cos(ga) * 18,
                  y: ch.y + Math.sin(ga) * 18,
                  vx: Math.cos(ga) * 70,
                  vy: Math.sin(ga) * 70,
                  value: 25,
                  kind: 'gold',
                  life: 26,
                });
              }
              sim.dmgTexts.push({
                x: hero.x,
                y: hero.y - 38,
                vy: -32,
                text: 'BOSS JACKPOT! +1 UPGRADE',
                color: '#facc15',
                life: 1.4,
                maxLife: 1.4,
                big: true,
              });
            } else {
              grantHeroXp(45);
              for (const cr of sim.crystals) {
                const cdx = hero.x - cr.x;
                const cdy = hero.y - cr.y;
                const cd = Math.hypot(cdx, cdy) || 1;
                cr.vx = (cdx / cd) * 760;
                cr.vy = (cdy / cd) * 760;
              }
              for (let cc = 0; cc < 3; cc++) {
                const ca = (cc * Math.PI * 2) / 3;
                sim.crystals.push({
                  id: sim.nextCrystalId++,
                  x: ch.x + Math.cos(ca) * 16,
                  y: ch.y + Math.sin(ca) * 16,
                  vx: Math.cos(ca) * 60,
                  vy: Math.sin(ca) * 60,
                  value: 15,
                  kind: 'cyan',
                  life: 26,
                });
              }
              sim.dmgTexts.push({
                x: hero.x,
                y: hero.y - 36,
                vy: -32,
                text: 'TREASURE CHEST! +45 XP',
                color: '#fbbf24',
                life: 1.25,
                maxLife: 1.25,
                big: true,
              });
            }
          }
        }

        const activeDecoyLvl =
          sim.chaosWeapon === 'decoy' ? Math.max(sim.abilities.decoy, 4) : sim.abilities.decoy;
        const activeDronesLvl =
          sim.chaosWeapon === 'drones' ? Math.max(sim.abilities.drones, 4) : sim.abilities.drones;
        const synPhantomOverload = activeDecoyLvl >= 2 && activeDronesLvl >= 2;
        for (let di = sim.decoys.length - 1; di >= 0; di--) {
          const dec = sim.decoys[di];
          dec.life -= dt;
          if (dec.life <= 0 || dec.hp <= 0) {
            // Subtle Lv.1 static pop + Lv.4 Flashbang Matrix + Lv.5 Quantum Twin Supernova
            const popRad =
              (dec.isSuper ? 210 : activeDecoyLvl >= 4 ? 145 : 85) * sim.buildMods.aoeMult;
            sim.novas.push({ x: dec.x, y: dec.y, maxRadius: popRad, life: 0.32, maxLife: 0.32, color: '#ec4899' });
            for (const m of sim.monsters) {
              if (m.spawnTimer > 0) continue;
              if (Math.hypot(m.x - dec.x, m.y - dec.y) <= popRad + m.radius) {
                if ((activeDecoyLvl >= 4 || dec.isSuper) && m.kind !== 'juggernaut') {
                  m.stunTimer = Math.max(m.stunTimer || 0, 1.8);
                }
                damageMonster(m, dec.isSuper ? 95 : 24 + activeDecoyLvl * 6, 0, 0, dec.isSuper, isGuestCoop, 'aoe');
              }
            }
            sim.decoys.splice(di, 1);
            continue;
          }
          // Lv.2+ Reflective Holo-Shield: reflects incoming enemy bullets near the decoy
          if (activeDecoyLvl >= 2 || dec.isSuper || synPhantomOverload) {
            for (const pr of sim.projectiles) {
              if (!pr.fromEnemy) continue;
              if (Math.hypot(pr.x - dec.x, pr.y - dec.y) <= 38) {
                pr.fromEnemy = false;
                pr.color = '#ec4899';
                pr.damage = 28 + activeDecoyLvl * 6;
                pr.life = 1.2;
                pr.homing = true;
                pr.kind = 'decoy_dart';
                pr.hitSource = 'single';
                if (nearest) {
                  const ra = Math.atan2(nearest.y - pr.y, nearest.x - pr.x);
                  pr.vx = Math.cos(ra) * 580;
                  pr.vy = Math.sin(ra) * 580;
                } else {
                  pr.vx = -pr.vx * 1.8;
                  pr.vy = -pr.vy * 1.8;
                }
              }
            }
            // Retaliatory Dart / Quantum Twin / Mirage Arsenal (Decoy + Drones) volley
            dec.shootTimer += dt;
            if (dec.shootTimer >= (dec.isSuper ? 0.32 : 0.45)) {
              dec.shootTimer = 0;
              let decNearest: MonsterEntity | null = null;
              let decNearestD = 460;
              let decPriority: MonsterEntity | null = null;
              let decPrioD = 540;
              for (const m of sim.monsters) {
                if (m.spawnTimer > 0) continue;
                const d = Math.hypot(m.x - dec.x, m.y - dec.y);
                if (d < decNearestD) {
                  decNearestD = d;
                  decNearest = m;
                }
                if ((m.isElite || m.kind === 'drake' || m.isBoss || m.kind === 'juggernaut') && d < decPrioD) {
                  decPrioD = d;
                  decPriority = m;
                }
              }
              const targetMon = synPhantomOverload && decPriority ? decPriority : decNearest;
              if (targetMon) {
                const baseA = Math.atan2(targetMon.y - dec.y, targetMon.x - dec.x);
                const offsets = dec.isSuper ? [-0.22, 0, 0.22] : synPhantomOverload ? [-0.14, 0.14] : [0];
                for (const off of offsets) {
                  const a = baseA + off;
                  sim.projectiles.push({
                    id: sim.nextProjId++,
                    x: dec.x,
                    y: dec.y,
                    vx: Math.cos(a) * (synPhantomOverload ? 660 : 620),
                    vy: Math.sin(a) * (synPhantomOverload ? 660 : 620),
                    radius: dec.isSuper ? 7 : 6,
                    damage: (dec.isSuper ? 34 : 24 + activeDecoyLvl * 4) + (synPhantomOverload ? 10 : 0),
                    life: 1.05,
                    fromEnemy: false,
                    color: synPhantomOverload ? '#22d3ee' : '#ec4899',
                    homing: true,
                    kind: synPhantomOverload ? 'drone_laser' : 'decoy_dart',
                    hitSource: 'single',
                    pierce: (dec.isSuper ? 3 : 1) + sim.buildMods.pierceBonus,
                    hitUids: [],
                  });
                }
              }
            }
          }
        }

        // ------------------------------------------------------------------
        // 5. PROJECTILES UPDATE (Friendly & Enemy)
        // ------------------------------------------------------------------
        for (let i = sim.projectiles.length - 1; i >= 0; i--) {
          const pr = sim.projectiles[i];
          pr.life -= dt;
          if (pr.life <= 0) {
            sim.projectiles.splice(i, 1);
            continue;
          }

          if (pr.spinAngle !== undefined) {
            pr.spinAngle += dt * (pr.kind === 'sawblade' ? 22 : 18);
          }

          // Drift Ripper sawblade periodic multi-hit grind reset (re-hits bosses & packs as it slices through)
          if (!pr.fromEnemy && pr.kind === 'sawblade' && pr.grindTimer !== undefined) {
            pr.grindTimer -= dt;
            if (pr.grindTimer <= 0) {
              pr.grindTimer = 0.48;
              pr.hitUids = [];
            }
          }

          // Friendly bullet-shredding projectiles (e.g. Drift Ripper Lv.3+)
          if (!pr.fromEnemy && pr.destroyEnemyBullets) {
            for (let ep = sim.projectiles.length - 1; ep >= 0; ep--) {
              if (ep === i) continue;
              const epr = sim.projectiles[ep];
              if (!epr || !epr.fromEnemy) continue;
              if (Math.hypot(epr.x - pr.x, epr.y - pr.y) <= pr.radius + epr.radius + 4) {
                sim.projectiles.splice(ep, 1);
                if (ep < i) i -= 1;
                sim.particles.push({
                  x: epr.x,
                  y: epr.y,
                  vx: (Math.random() - 0.5) * 60,
                  vy: (Math.random() - 0.5) * 60,
                  size: 3.5,
                  color: '#67e8f9',
                  life: 0.2,
                  maxLife: 0.2,
                });
              }
            }
          }

          // Boomerang Shuriken Lv.2+ return arc back toward hero
          if (!pr.fromEnemy && pr.boomerang) {
            if (!pr.boomerangTurned && pr.maxLife && pr.life <= pr.maxLife * 0.55) {
              pr.boomerangTurned = true;
              pr.hitUids = [];
              const retAng = Math.atan2(hero.y - pr.y, hero.x - pr.x);
              const spd = Math.hypot(pr.vx, pr.vy) || 540;
              pr.vx = Math.cos(retAng) * spd;
              pr.vy = Math.sin(retAng) * spd;
            } else if (pr.boomerangTurned) {
              const retAng = Math.atan2(hero.y - pr.y, hero.x - pr.x);
              const curAng = Math.atan2(pr.vy, pr.vx);
              let diff = retAng - curAng;
              while (diff > Math.PI) diff -= Math.PI * 2;
              while (diff < -Math.PI) diff += Math.PI * 2;
              const nextAng = curAng + clamp(diff, -6.0 * dt, 6.0 * dt);
              const spd = Math.hypot(pr.vx, pr.vy) || 540;
              pr.vx = Math.cos(nextAng) * spd;
              pr.vy = Math.sin(nextAng) * spd;
              if (Math.hypot(hero.x - pr.x, hero.y - pr.y) <= hero.radius + 14) {
                sim.projectiles.splice(i, 1);
                continue;
              }
            }
          }

          if (!pr.fromEnemy && pr.homing && nearest) {
            const desiredAngle = Math.atan2(nearest.y - pr.y, nearest.x - pr.x);
            const curAngle = Math.atan2(pr.vy, pr.vx);
            let diff = desiredAngle - curAngle;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            const turnRate = pr.kind === 'cluster_shard' ? 9.5 : 6.5;
            const nextAngle = curAngle + clamp(diff, -turnRate * dt, turnRate * dt);
            const spd = Math.hypot(pr.vx, pr.vy);
            pr.vx = Math.cos(nextAngle) * spd;
            pr.vy = Math.sin(nextAngle) * spd;
          }

          const projDt =
            pr.fromEnemy &&
            sim.buildMods.temporalDilation &&
            Math.hypot(pr.x - hero.x, pr.y - hero.y) <= 225
              ? dt * 0.7
              : dt;
          pr.x += pr.vx * projDt;
          pr.y += pr.vy * projDt;

          let hitPillar = false;
          for (const pil of PILLARS) {
            const pdx = pr.x - pil.x;
            const pdy = pr.y - pil.y;
            const pd = Math.hypot(pdx, pdy);
            if (pd < pil.r + pr.radius) {
              hitPillar = true;
              if (!pr.fromEnemy && pr.ricochet && pr.ricochet > 0) {
                const nx = pdx / (pd || 1);
                const ny = pdy / (pd || 1);
                const dot = pr.vx * nx + pr.vy * ny;
                pr.vx -= 2 * dot * nx;
                pr.vy -= 2 * dot * ny;
                pr.x = pil.x + nx * (pil.r + pr.radius + 3);
                pr.y = pil.y + ny * (pil.r + pr.radius + 3);
              }
              break;
            }
          }

          const hitArenaWall =
            pr.x < ARENA_MARGIN ||
            pr.x > WORLD_W - ARENA_MARGIN ||
            pr.y < ARENA_MARGIN ||
            pr.y > WORLD_H - ARENA_MARGIN;

          if (hitArenaWall || hitPillar) {
            if (pr.ricochet && pr.ricochet > 0) {
              pr.ricochet -= 1;
              if (pr.x <= ARENA_MARGIN || pr.x >= WORLD_W - ARENA_MARGIN) pr.vx = -pr.vx;
              if (pr.y <= ARENA_MARGIN || pr.y >= WORLD_H - ARENA_MARGIN) pr.vy = -pr.vy;
              pr.x = clamp(pr.x, ARENA_MARGIN + 2, WORLD_W - ARENA_MARGIN - 2);
              pr.y = clamp(pr.y, ARENA_MARGIN + 2, WORLD_H - ARENA_MARGIN - 2);
            } else {
              sim.projectiles.splice(i, 1);
              continue;
            }
          }

          if (pr.fromEnemy) {
            if (
              !localShielded &&
              hero.invulnTimer <= 0 &&
              Math.hypot(pr.x - hero.x, pr.y - hero.y) < hero.radius + pr.radius
            ) {
              if (sim.abilities.magnet >= 5 && sim.aegisReady) {
                sim.aegisReady = false;
                sim.cooldowns.aegisTimer = 0;
                hero.invulnTimer = sim.omegaOverdrive ? 0.45 : 1.4;
                sim.dmgTexts.push({
                  x: hero.x,
                  y: hero.y - 28,
                  vy: -35,
                  text: 'AEGIS BLOCKED!',
                  color: '#facc15',
                  life: 0.8,
                  maxLife: 0.8,
                  big: true,
                });
              } else {
                const taken = Math.round(pr.damage * sim.buildMods.damageTakenMult);
                const prevHp = hero.hp;
                hero.hp = Math.max(0, hero.hp - taken);
                sim.totalHealthLost += Math.max(0, Math.round(prevHp - hero.hp));
                hero.invulnTimer = sim.omegaOverdrive
                  ? Math.min(0.45, scale.profile.invulnDuration)
                  : scale.profile.invulnDuration;
                if (sim.abilities.magnet >= 3 && !sim.omegaOverdrive) {
                  hero.invulnTimer = Math.max(hero.invulnTimer, 1.5);
                  sim.adrenalineTimer = 1.5;
                }
                audioRef.current?.play('hurt', mutedRef.current);
                if (!reducedMotionRef.current) {
                  sim.shakeTimer = 0.14;
                  sim.shakePower = 5;
                }
              }
              sim.projectiles.splice(i, 1);
            }
          } else {
            let hitSomething = false;
            // Friendly projectiles can detonate volatile Arcane Barrels
            for (let bi = sim.barrels.length - 1; bi >= 0; bi--) {
              const br = sim.barrels[bi];
              if (Math.hypot(br.x - pr.x, br.y - pr.y) < br.radius + pr.radius) {
                detonateBarrel(bi, isGuestCoop);
                if (pr.pierce && pr.pierce > 1) {
                  pr.pierce -= 1;
                } else {
                  hitSomething = true;
                }
                break;
              }
            }
            if (!hitSomething) {
              const effHarpoonLvl =
                sim.chaosWeapon === 'harpoon' ? Math.max(sim.abilities.harpoon, 4) : sim.abilities.harpoon;
              const effHammerLvl =
                sim.chaosWeapon === 'hammer' ? Math.max(sim.abilities.hammer, 4) : sim.abilities.hammer;
              const effSlashLvl =
                sim.chaosWeapon === 'slash' ? Math.max(sim.abilities.slash, 4) : sim.abilities.slash;
              const effLightLvl =
                sim.chaosWeapon === 'lightning' ? Math.max(sim.abilities.lightning, 4) : sim.abilities.lightning;
              const effChronoLvl =
                sim.chaosWeapon === 'chrono' ? Math.max(sim.abilities.chrono, 4) : sim.abilities.chrono;
              const effBoltLvl =
                sim.chaosWeapon === 'bolt' ? Math.max(sim.abilities.bolt, 4) : sim.abilities.bolt;

              for (const m of sim.monsters) {
                if (m.spawnTimer > 0) continue;
                if (pr.hitUids && pr.hitUids.includes(m.uid)) continue;
                const dx = m.x - pr.x;
                const dy = m.y - pr.y;
                if (Math.hypot(dx, dy) < m.radius + pr.radius) {
                  if (pr.hitUids) pr.hitUids.push(m.uid);
                  if (pr.bleedOnHit) {
                    m.marked = true;
                    m.bleedTimer = 3.0;
                    m.bleedDmg = Math.max(m.bleedDmg || 0, pr.bleedDps ?? 15);
                  }
                  if (pr.kind === 'harpoon_spear') {
                    const hLvl = effHarpoonLvl;
                    const distToHero = Math.hypot(m.x - hero.x, m.y - hero.y);
                    const awayAng = Math.atan2(m.y - hero.y, m.x - hero.x);
                    // Stun the impaled monster & mark yankTimer for Wrecking Ball impact while pushing safely away from hero
                    if (m.kind !== 'juggernaut') {
                      m.stunTimer = Math.max(m.stunTimer || 0, m.isBoss ? 0.55 : 1.05);
                    }
                    m.yankTimer = 0.6;
                    const pushImpulse = distToHero < 190 ? 230 : 125;
                    m.vx += Math.cos(awayAng) * pushImpulse;
                    m.vy += Math.sin(awayAng) * pushImpulse;
                    const harpoonColor = hLvl >= 5 ? '#fbbf24' : '#f59e0b';
                    sim.harpoons.push({
                      id: sim.nextUid++,
                      heroX: hero.x,
                      heroY: hero.y,
                      targetUid: m.uid,
                      targetX: m.x,
                      targetY: m.y,
                      life: 0.42,
                      maxLife: 0.42,
                      color: harpoonColor,
                    });
                    if (isRealtimeCoop) {
                      pendingHarpoonRef.current = {
                        x1: hero.x,
                        y1: hero.y,
                        x2: m.x,
                        y2: m.y,
                        color: harpoonColor,
                      };
                    }
                    // Lv.2 Gravity Tether Slam: pull surrounding monsters INTO the impaled target's position (never closer to hero inside 140px)
                    if (hLvl >= 2) {
                      for (const om of sim.monsters) {
                        if (om.uid !== m.uid && om.spawnTimer <= 0) {
                          const odx = m.x - om.x;
                          const ody = m.y - om.y;
                          const od = Math.hypot(odx, ody);
                          const omDistToHero = Math.hypot(om.x - hero.x, om.y - hero.y);
                          if (od <= 175 + om.radius && od > 1) {
                            if (distToHero >= 145 && omDistToHero >= 145) {
                              om.vx += (odx / od) * 165;
                              om.vy += (ody / od) * 165;
                            } else {
                              const omAway = Math.atan2(om.y - hero.y, om.x - hero.x);
                              om.vx += Math.cos(omAway) * 115;
                              om.vy += Math.sin(omAway) * 115;
                            }
                            if (om.kind !== 'juggernaut') {
                              om.stunTimer = Math.max(om.stunTimer || 0, 0.45 * (om.kind === 'golem' ? 0.45 : 1));
                            }
                            damageMonster(om, 24 + hLvl * 8, 0, 0, false, isGuestCoop, 'single');
                          } else if (distToSegment(om.x, om.y, hero.x, hero.y, m.x, m.y) <= om.radius + 16) {
                            damageMonster(om, 20 + hLvl * 6, Math.cos(awayAng) * 100, Math.sin(awayAng) * 100, false, isGuestCoop, 'single');
                          }
                        }
                      }
                    }
                    // Synergy: Colossus Breaker (Hammer + Harpoon) shatters armor (+35% dmg taken) & stun slam
                    if (effHammerLvl >= 2 && hLvl >= 2) {
                      m.armorBroken = true;
                      const stunRad = 88 * sim.buildMods.aoeMult;
                      sim.novas.push({ x: m.x, y: m.y, maxRadius: stunRad, life: 0.24, maxLife: 0.24, color: '#fbbf24' });
                      for (const om of sim.monsters) {
                        if (om.spawnTimer <= 0 && Math.hypot(om.x - m.x, om.y - m.y) <= stunRad + om.radius) {
                          om.armorBroken = true;
                          if (om.kind !== 'juggernaut') {
                            om.stunTimer = Math.max(om.stunTimer || 0, 0.8);
                          }
                          damageMonster(om, 42, 0, 0, true, isGuestCoop, 'aoe');
                        }
                      }
                    }
                    // Synergy: Executioner's Grasp (Harpoon + Slash) spawns a Gale shockwave & marks target
                    if (effSlashLvl >= 2 && hLvl >= 2) {
                      m.marked = true;
                      const galeRad = 96 * sim.buildMods.aoeMult;
                      sim.novas.push({ x: m.x, y: m.y, maxRadius: galeRad, life: 0.26, maxLife: 0.26, color: '#10b981' });
                      for (const om of sim.monsters) {
                        if (om.uid !== m.uid && om.spawnTimer <= 0 && Math.hypot(om.x - m.x, om.y - m.y) <= galeRad + om.radius) {
                          om.marked = true;
                          damageMonster(om, 34 + effSlashLvl * 6, 0, 0, true, isGuestCoop, 'aoe');
                        }
                      }
                    }
                    // Lv.4 Executioner Clamp: executes non-boss below 25% HP
                    if (hLvl >= 4 && !m.isBoss && m.hp > 0 && m.hp <= m.maxHp * 0.25) {
                      m.hp = 0;
                      sim.dmgTexts.push({ x: m.x, y: m.y - 34, vy: -40, text: 'EXECUTE!', color: '#f59e0b', life: 0.9, maxLife: 0.9, big: true });
                    }
                    // Lv.5 Colossus Winch: collision sonic boom around impaled target
                    if (hLvl >= 5) {
                      const boomRad = 150 * sim.buildMods.aoeMult;
                      sim.novas.push({ x: m.x, y: m.y, maxRadius: boomRad, life: 0.3, maxLife: 0.3, color: '#fbbf24' });
                      for (const om of sim.monsters) {
                        if (om.uid !== m.uid && om.spawnTimer <= 0 && Math.hypot(om.x - m.x, om.y - m.y) <= boomRad + om.radius) {
                          if (om.kind !== 'juggernaut') {
                            om.stunTimer = Math.max(om.stunTimer || 0, 0.9);
                          }
                          damageMonster(om, 48, 0, 0, true, isGuestCoop, 'aoe');
                        }
                      }
                    }
                  } else if (pr.kind === 'chrono_needle') {
                    const cLvl = effChronoLvl;
                    m.slowTimer = Math.max(m.slowTimer || 0, 1.4);
                    m.slowFactor = 0.68;
                    m.chronoNeedles = (m.chronoNeedles || 0) + 1;
                    if (m.chronoNeedles >= 3) {
                      m.chronoNeedles = 0;
                      const baseDet = 42 + cLvl * 12;
                      const detDmg = cLvl >= 4 ? Math.round(baseDet * 1.45) : baseDet;
                      damageMonster(m, detDmg, 0, 0, true, isGuestCoop, 'single');
                      if (cLvl >= 3 && m.kind !== 'juggernaut') {
                        const stunMult = m.kind === 'golem' ? 0.45 : 1;
                        m.stunTimer = Math.max(m.stunTimer || 0, (m.isBoss ? 0.25 : 0.55) * stunMult);
                      }
                      const burstRad = (cLvl >= 5 ? 95 : 58) * sim.buildMods.aoeMult;
                      sim.novas.push({ x: m.x, y: m.y, maxRadius: burstRad, life: 0.24, maxLife: 0.24, color: '#818cf8' });
                      if (cLvl >= 5) {
                        for (const om of sim.monsters) {
                          if (om.spawnTimer <= 0 && Math.hypot(om.x - m.x, om.y - m.y) <= burstRad + om.radius) {
                            const rdx = om.x - m.x;
                            const rdy = om.y - m.y;
                            const rd = Math.hypot(rdx, rdy) || 1;
                            const omStunMult = om.kind === 'juggernaut' ? 0 : om.kind === 'golem' ? 0.45 : 1;
                            om.stunTimer = Math.max(om.stunTimer || 0, (om.isBoss ? 0.22 : 0.48) * omStunMult);
                            om.shootCooldown = Math.max(om.shootCooldown, 1.4);
                            if (om.uid !== m.uid) {
                              damageMonster(om, 32, (rdx / rd) * 90, (rdy / rd) * 90, true, isGuestCoop, 'aoe');
                            } else {
                              om.vx += (rdx / rd) * 75;
                              om.vy += (rdy / rd) * 75;
                            }
                          }
                        }
                      }
                    }
                  }

                  // Synergy: Astral Rail-Storm (Bolt + Lightning) unleashes 2 chain arcs on bolt hit
                  if (pr.kind === 'bolt' && effBoltLvl >= 2 && effLightLvl >= 2) {
                    const arcPts: Array<{ x: number; y: number }> = [{ x: m.x, y: m.y }];
                    const arcHit = new Set<number>([m.uid]);
                    let ax = m.x;
                    let ay = m.y;
                    for (let ac = 0; ac < 2; ac++) {
                      let nextArc: MonsterEntity | null = null;
                      let bestArcD = 220;
                      for (const am of sim.monsters) {
                        if (am.spawnTimer > 0 || arcHit.has(am.uid)) continue;
                        const ad = Math.hypot(am.x - ax, am.y - ay);
                        if (ad < bestArcD) {
                          bestArcD = ad;
                          nextArc = am;
                        }
                      }
                      if (!nextArc) break;
                      arcHit.add(nextArc.uid);
                      arcPts.push({ x: nextArc.x, y: nextArc.y });
                      damageMonster(nextArc, 20 + effLightLvl * 6, 0, 0, true, isGuestCoop, 'aoe');
                      ax = nextArc.x;
                      ay = nextArc.y;
                    }
                    if (arcPts.length > 1) {
                      sim.bolts.push({ points: arcPts, life: 0.18, maxLife: 0.18 });
                    }
                  }

                  const crit = Boolean(m.marked);
                  damageMonster(
                    m,
                    pr.damage * (crit ? 1.5 : 1),
                    (pr.vx / (Math.hypot(pr.vx, pr.vy) || 1)) * 42,
                    (pr.vy / (Math.hypot(pr.vx, pr.vy) || 1)) * 42,
                    crit,
                    isGuestCoop,
                    pr.hitSource || 'neutral'
                  );

                  // Splash AoE damage if defined
                  if (pr.splashRadius) {
                    const effSplash = pr.splashRadius * sim.buildMods.aoeMult;
                    sim.novas.push({ x: pr.x, y: pr.y, maxRadius: effSplash, life: 0.25, maxLife: 0.25, color: '#38bdf8' });
                    for (const sm of sim.monsters) {
                      if (sm.uid !== m.uid && Math.hypot(sm.x - pr.x, sm.y - pr.y) < effSplash + sm.radius) {
                        damageMonster(sm, Math.round(pr.damage * 0.7), 0, 0, false, isGuestCoop, 'aoe');
                      }
                    }
                    // Lv.6 Bolt cluster shards
                    if (effBoltLvl >= 6) {
                      for (let cs = 0; cs < 2; cs++) {
                        const ca = Math.random() * Math.PI * 2;
                        sim.projectiles.push({
                          id: sim.nextProjId++,
                          x: pr.x,
                          y: pr.y,
                          vx: Math.cos(ca) * 380,
                          vy: Math.sin(ca) * 380,
                          radius: 5.5,
                          damage: 26,
                          life: 0.85,
                          fromEnemy: false,
                          color: '#bae6fd',
                          homing: true,
                          kind: 'cluster_shard',
                          hitSource: 'single',
                          hitUids: [],
                        });
                      }
                    }
                  }

                  if (pr.pierce && pr.pierce > 1) {
                    pr.pierce -= 1;
                  } else {
                    hitSomething = true;
                    break;
                  }
                }
              }
            }
            if (hitSomething) {
              sim.projectiles.splice(i, 1);
            }
          }
        }

        // ------------------------------------------------------------------
        // 6. MONSTERS UPDATE & AI CHASE (Authoritative on Host/Solo, Smooth on Guest)
        // ------------------------------------------------------------------
        for (let i = sim.monsters.length - 1; i >= 0; i--) {
          const m = sim.monsters[i];

          // Monster status effects DoT & timers
          if (m.bleedTimer && m.bleedTimer > 0) {
            m.bleedTimer -= dt;
            m.hp -= (m.bleedDmg || 14) * dt;
            if (Math.random() < 0.15) {
              sim.particles.push({ x: m.x, y: m.y, vx: 0, vy: -18, size: 3, color: '#ef4444', life: 0.3, maxLife: 0.3 });
            }
          }
          if (m.burnTimer && m.burnTimer > 0) {
            m.burnTimer -= dt;
            m.hp -= (m.burnDmg || 14) * dt;
            if (Math.random() < 0.16) {
              sim.particles.push({ x: m.x, y: m.y, vx: (Math.random() - 0.5) * 18, vy: -22, size: 3.2, color: '#f97316', life: 0.28, maxLife: 0.28 });
            }
          }
          // Harpoon Wrecking Ball: impaled monster crashes into nearby foes
          if (worldAuthority && m.yankTimer && m.yankTimer > 0) {
            m.yankTimer = Math.max(0, m.yankTimer - dt);
            for (const om of sim.monsters) {
              if (om.uid !== m.uid && om.spawnTimer <= 0 && om.flashTimer <= 0) {
                const wdx = om.x - m.x;
                const wdy = om.y - m.y;
                const wd = Math.hypot(wdx, wdy);
                if (wd <= m.radius + om.radius + 8) {
                  const len = wd || 1;
                  om.stunTimer = Math.max(om.stunTimer || 0, 0.35 * (om.kind === 'golem' ? 0.45 : 1));
                  damageMonster(om, 32 + sim.abilities.harpoon * 10, (wdx / len) * 125, (wdy / len) * 125, true, false);
                }
              }
            }
          }
          // Poison particles only while actively overlapping a poison puddle
          if (m.inPoisonZone && Math.random() < 0.18) {
            sim.particles.push({ x: m.x, y: m.y, vx: 0, vy: -18, size: 3, color: '#22c55e', life: 0.3, maxLife: 0.3 });
          }

          // Wild Card: Temporal Dilation Field slow
          if (sim.buildMods.temporalDilation) {
            const dHero = Math.hypot(m.x - hero.x, m.y - hero.y);
            if (dHero <= 225) {
              m.slowTimer = Math.max(m.slowTimer || 0, 0.25);
              m.slowFactor = Math.min(m.slowFactor ?? 1, 0.7);
            }
          }

          // Wild Card: Loot Goblin scurries and drops gold gems
          if (m.isLootGoblin) {
            m.goblinDropTimer = (m.goblinDropTimer || 1.4) - dt;
            if (m.goblinDropTimer <= 0) {
              m.goblinDropTimer = 1.4;
              sim.crystals.push({
                id: sim.nextCrystalId++,
                x: m.x,
                y: m.y,
                vx: (Math.random() - 0.5) * 60,
                vy: (Math.random() - 0.5) * 60,
                value: 35,
                kind: 'gold',
                life: 25,
              });
            }
          }

          if (m.slowTimer && m.slowTimer > 0) {
            m.slowTimer = Math.max(0, m.slowTimer - dt);
            if (m.slowTimer <= 0) m.slowFactor = undefined;
          }
          if (m.stunTimer && m.stunTimer > 0) m.stunTimer = Math.max(0, m.stunTimer - dt);
          if (m.kbImmunity && m.kbImmunity > 0) m.kbImmunity = Math.max(0, m.kbImmunity - dt);
          if (m.satHitCooldown && m.satHitCooldown > 0) m.satHitCooldown = Math.max(0, m.satHitCooldown - dt);

          if (worldAuthority && m.hp <= 0) {
            const localId = playerIdRef.current || 'hero';
            const killerId = m.lastHitByPlayerId || localId;
            if (killerId === localId || !isRealtimeNet) {
              hero.kills += 1;
            } else {
              hostKillGrantsRef.current[killerId] =
                (hostKillGrantsRef.current[killerId] || 0) + 1;
            }

            // Wild Card: Prismatic Chain Reaction (3 jumps + brief shock slow)
            if (sim.buildMods.prismaticChain) {
              const chainPts: Array<{ x: number; y: number }> = [{ x: m.x, y: m.y }];
              const hitSet = new Set<number>([m.uid]);
              let cx = m.x;
              let cy = m.y;
              const chainDmg = Math.round(30 + hero.level * 3.2);
              for (let c = 0; c < 3; c++) {
                let nextTarget: MonsterEntity | null = null;
                let bestDist = 270;
                for (const om of sim.monsters) {
                  if (om.spawnTimer > 0 || om.hp <= 0 || hitSet.has(om.uid)) continue;
                  const d = Math.hypot(om.x - cx, om.y - cy);
                  if (d < bestDist) {
                    bestDist = d;
                    nextTarget = om;
                  }
                }
                if (!nextTarget) break;
                hitSet.add(nextTarget.uid);
                chainPts.push({ x: nextTarget.x, y: nextTarget.y });
                nextTarget.slowTimer = Math.max(nextTarget.slowTimer || 0, 0.6);
                nextTarget.slowFactor = Math.min(nextTarget.slowFactor ?? 1, 0.75);
                damageMonster(nextTarget, chainDmg, 0, 0, false, isGuestCoop, 'aoe');
                cx = nextTarget.x;
                cy = nextTarget.y;
              }
              if (chainPts.length > 1) {
                sim.bolts.push({ points: chainPts, life: 0.2, maxLife: 0.2 });
              }
            }

            // Wild Card: Supernova Resonance (every 7th kill)
            if (sim.buildMods.supernovaResonance) {
              sim.supernovaKills = (sim.supernovaKills || 0) + 1;
              if (sim.supernovaKills % 7 === 0) {
                sim.supernovaBossTimer = 6.0;
                audioRef.current?.play('boss', mutedRef.current);
                sim.novas.push({ x: m.x, y: m.y, maxRadius: 220, life: 0.4, maxLife: 0.4, color: '#f97316' });
                if (!reducedMotionRef.current) {
                  sim.shakeTimer = Math.max(sim.shakeTimer, 0.16);
                  sim.shakePower = Math.max(sim.shakePower, 3.5);
                }
                const novaDmg = Math.round(95 + hero.level * 9);
                sim.dmgTexts.push({
                  x: m.x,
                  y: m.y - 40,
                  vy: -34,
                  text: `SUPERNOVA ${novaDmg}!`,
                  color: '#f97316',
                  life: 1.0,
                  maxLife: 1.0,
                  big: true,
                });
                for (const om of sim.monsters) {
                  if (om.uid !== m.uid && om.spawnTimer <= 0 && om.hp > 0 && Math.hypot(om.x - m.x, om.y - m.y) <= 220 + om.radius) {
                    const ka = Math.atan2(om.y - m.y, om.x - m.x);
                    damageMonster(om, novaDmg, Math.cos(ka) * 110, Math.sin(ka) * 110, true, isGuestCoop, 'aoe');
                  }
                }
              }
            }

            // Wild Card: Vampiric Blood Surge
            if (sim.buildMods.vampiricBlood) {
              const dropChance = m.isBoss ? 0.75 : m.isElite ? 0.35 : 0.14;
              if (Math.random() < dropChance) {
                sim.crystals.push({
                  id: sim.nextCrystalId++,
                  x: m.x,
                  y: m.y,
                  vx: (Math.random() - 0.5) * 70,
                  vy: (Math.random() - 0.5) * 70,
                  value: 3,
                  kind: 'blood',
                  life: 16,
                });
              }
            }

            // Wild Card: Loot Goblin Frenzy fountain + 5s Golden Frenzy (+25% DMG, +20% Spd)
            if (m.isLootGoblin) {
              sim.goldenFrenzyTimer = 5.0;
              audioRef.current?.play('evolution', mutedRef.current);
              sim.dmgTexts.push({
                x: m.x,
                y: m.y - 50,
                vy: -32,
                text: 'GOLDEN FRENZY (+25% DMG · 5s)!',
                color: '#fbbf24',
                life: 1.8,
                maxLife: 1.8,
                big: true,
              });
              for (let g = 0; g < 8; g++) {
                const ga = Math.random() * Math.PI * 2;
                const gs = 60 + Math.random() * 110;
                sim.crystals.push({
                  id: sim.nextCrystalId++,
                  x: m.x,
                  y: m.y,
                  vx: Math.cos(ga) * gs,
                  vy: Math.sin(ga) * gs,
                  value: 45,
                  kind: 'gold',
                  life: 30,
                });
              }
              for (let h = 0; h < 2; h++) {
                sim.crystals.push({
                  id: sim.nextCrystalId++,
                  x: m.x + (h === 0 ? -16 : 16),
                  y: m.y - 15,
                  vx: (Math.random() - 0.5) * 50,
                  vy: -50,
                  value: 12,
                  kind: 'heart',
                  life: 14,
                });
              }
            }

            // Combo Fever tracking & milestones
            sim.comboCount += 1;
            sim.comboTimer = 3.2;
            if (sim.comboCount > sim.maxCombo) sim.maxCombo = sim.comboCount;
            if (
              [15, 30, 50, 100].includes(sim.comboCount) ||
              (sim.comboCount > 100 && sim.comboCount % 50 === 0)
            ) {
              audioRef.current?.play('combo', mutedRef.current);
              sim.novas.push({ x: hero.x, y: hero.y, maxRadius: 180, life: 0.32, maxLife: 0.32, color: '#facc15' });
              sim.dmgTexts.push({
                x: hero.x,
                y: hero.y - 44,
                vy: -36,
                text: `COMBO x${sim.comboCount}!`,
                color: '#facc15',
                life: 1.15,
                maxLife: 1.15,
                big: true,
              });
            }

            // Bolt Lv.5 Arcane Siphon (haste burst + gated heal in non-Impossible & non-Omega)
            if (sim.abilities.bolt >= 5) {
              sim.boltHasteTimer = 1.8;
              if (difficultyRef.current !== 'impossible' && !sim.omegaOverdrive && sim.boltHealCooldown <= 0) {
                hero.hp = Math.min(hero.maxHp, hero.hp + 1);
                sim.boltHealCooldown = 0.9;
              }
            }

            // Nova Lv.3 Combustion Chain: burning foes burst on death
            if (sim.abilities.nova >= 3 && m.burnTimer && m.burnTimer > 0) {
              sim.novas.push({ x: m.x, y: m.y, maxRadius: 68, life: 0.24, maxLife: 0.24, color: '#fb923c' });
              for (const om of sim.monsters) {
                if (om.uid !== m.uid && om.spawnTimer <= 0 && Math.hypot(om.x - m.x, om.y - m.y) <= 68 + om.radius) {
                  damageMonster(om, 28, 0, 0, false, false);
                }
              }
            }

            // Lv.3 Poison: Plague Spreader corpse explosion (only if inside poison cloud on death)
            if (sim.abilities.poison >= 3 && m.inPoisonZone) {
              sim.groundZones.push({
                id: sim.nextUid++,
                x: m.x,
                y: m.y,
                radius: 65,
                life: 3.5,
                maxLife: 3.5,
                color: '#22c55e',
                kind: 'poison',
                dps: 26,
                tickTimer: 0,
                slowMult: sim.abilities.poison >= 4 ? 0.45 : 0.72,
                pullsInward: sim.abilities.poison >= 5,
              });
            }
            // Elite Volatile death explosion
            if (m.eliteTrait === 'volatile') {
              sim.hazards.push({
                id: sim.nextUid++,
                x: m.x,
                y: m.y,
                radius: 85,
                timer: 0.9,
                maxTimer: 0.9,
                impacted: false,
              });
            }

            const arch = MONSTER_ARCHETYPES[m.kind];
            for (let p = 0; p < (m.isBoss ? 22 : 9); p++) {
              const pa = Math.random() * Math.PI * 2;
              const ps = 60 + Math.random() * 140;
              sim.particles.push({
                x: m.x,
                y: m.y,
                vx: Math.cos(pa) * ps,
                vy: Math.sin(pa) * ps,
                size: m.isBoss ? 6 : 4,
                color: p % 2 === 0 ? arch.auraColor : arch.accentColor,
                life: 0.45,
                maxLife: 0.45,
              });
            }
            sim.crystals.push({
              id: sim.nextCrystalId++,
              x: m.x,
              y: m.y,
              vx: (Math.random() - 0.5) * 80,
              vy: (Math.random() - 0.5) * 80,
              value: m.xpValue,
              kind: m.isBoss ? 'gold' : m.kind === 'golem' || m.kind === 'drake' ? 'cyan' : 'emerald',
              life: 26,
            });
            // Prism Refractor Lv.4 Resonant Heat extra crystal drop
            if (m.prismHeated) {
              sim.crystals.push({
                id: sim.nextCrystalId++,
                x: m.x - 12,
                y: m.y + 10,
                vx: -40,
                vy: 40,
                value: Math.max(5, Math.round(m.xpValue * 0.6)),
                kind: 'cyan',
                life: 26,
              });
            }
            if (m.isBoss || Math.random() < 0.05) {
              sim.crystals.push({
                id: sim.nextCrystalId++,
                x: m.x + 14,
                y: m.y - 10,
                vx: 40,
                vy: -40,
                value: 12,
                kind: 'heart',
                life: 13,
              });
            }
            if (m.isBoss) {
              sim.chests.push({
                id: sim.nextUid++,
                x: m.x,
                y: m.y,
                kind: 'boss',
                life: 40,
                maxLife: 40,
              });
              if (Math.random() < 0.4) {
                const runeKinds: BattlefieldRuneEntity['kind'][] = ['overdrive', 'freeze', 'magnet', 'nuke'];
                sim.runes.push({
                  id: sim.nextUid++,
                  x: m.x,
                  y: m.y,
                  kind: runeKinds[Math.floor(Math.random() * runeKinds.length)],
                  life: 26,
                  maxLife: 26,
                });
              }
            }

            // Defeating ALL Final/Mega Bosses triggers VICTORY!
            const otherFinalBossAlive = sim.monsters.some(
              (other, otherIdx) => otherIdx !== i && other.isFinalBoss && other.hp > 0
            );
            if (m.isFinalBoss && !otherFinalBossAlive && !sim.victoryAchieved) {
              sim.victoryAchieved = true;
              sim.projectiles = sim.projectiles.filter((p) => !p.fromEnemy);
              grantHeroXp(250);
              for (let fc = 0; fc < 6; fc++) {
                const fa = (fc * Math.PI * 2) / 6;
                sim.crystals.push({
                  id: sim.nextCrystalId++,
                  x: m.x + Math.cos(fa) * 30,
                  y: m.y + Math.sin(fa) * 30,
                  vx: Math.cos(fa) * 90,
                  vy: Math.sin(fa) * 90,
                  value: 35,
                  kind: 'gold',
                  life: 30,
                });
              }
              for (let fp = 0; fp < 40; fp++) {
                const fa = Math.random() * Math.PI * 2;
                const fs = 120 + Math.random() * 260;
                sim.particles.push({
                  x: m.x,
                  y: m.y,
                  vx: Math.cos(fa) * fs,
                  vy: Math.sin(fa) * fs,
                  size: 6,
                  color: fp % 3 === 0 ? '#facc15' : fp % 3 === 1 ? '#34d399' : '#38bdf8',
                  life: 0.9,
                  maxLife: 0.9,
                });
              }
              audioRef.current?.play('victory', mutedRef.current);
              setHud((prev) => ({
                ...prev,
                hp: Math.max(0, Math.ceil(sim.hero.hp)),
                maxHp: sim.hero.maxHp,
                xp: sim.hero.xp,
                xpInLevel: sim.hero.xpInLevel,
                xpNextLevel: xpRequiredForLevel(sim.hero.level),
                level: sim.hero.level,
                kills: sim.hero.kills,
                wave: sim.wave,
                bossName: '',
                bossHp: 0,
                bossMaxHp: 0,
                bossCount: 0,
                overdrive: sim.overdrive,
                overdriveBanner: sim.overdriveBannerTimer > 0,
                omegaOverdrive: sim.omegaOverdrive,
                omegaBanner: sim.omegaBannerTimer > 0,
                upgradesCompleted: sim.upgradesCompleted,
                finalBossPowers: [],
                comboCount: sim.comboCount,
                maxCombo: sim.maxCombo,
                runTimeSec: Math.floor(sim.runTimeSec),
                healthLost: Math.round(sim.totalHealthLost),
                overdriveUpgradesTaken: sim.overdriveUpgradesTaken,
                megaBossPhase: sim.megaBossPhase,
                megaBossCount: 0,
                questionsAnswered: questionsAnsweredRef.current,
                deckLength: brawlDeckRef.current.length,
                chaosWeaponName: sim.chaosWeapon ? ABILITY_CATALOG[sim.chaosWeapon].name : '',
                quantumPhase: sim.buildMods.quantumFlux ? sim.quantumPhase : null,
              }));
              setOverlay('VICTORY');
              onReportProgressRef.current({
                xp: sim.hero.xp,
                level: sim.hero.level,
                kills: sim.hero.kills,
                wave: sim.wave,
                hp: Math.max(0, Math.ceil(sim.hero.hp)),
                maxHp: sim.hero.maxHp,
                weaponCount: Object.values(sim.abilities).filter((lvl) => lvl > 0).length,
                x: Math.round(sim.hero.x),
                y: Math.round(sim.hero.y),
                vx: 0,
                vy: 0,
                facing: sim.hero.facing,
                shielded: isCollab && cCount > 1,
                survivedSec: Math.floor(sim.runTimeSec),
                alive: true,
              });
            }

            sim.monsters.splice(i, 1);
            continue;
          }

          m.flashTimer = Math.max(0, m.flashTimer - dt);
          if (m.spawnTimer > 0) {
            m.spawnTimer = Math.max(0, m.spawnTimer - dt);
            continue;
          }

          if (isGuestCoop) {
            // Smooth 60fps framerate-independent dead-reckoning interpolation between Host snapshots
            if (m.targetX !== undefined && m.targetY !== undefined) {
              const syncAge = now - (m.lastSyncAt || now);
              const maxLeadMs = 320;
              if (syncAge < maxLeadMs) {
                const decay =
                  syncAge < 90
                    ? 1
                    : Math.max(0, 1 - (syncAge - 90) / (maxLeadMs - 90));
                m.targetX = clamp(
                  m.targetX + m.vx * dt * decay,
                  ARENA_MARGIN + m.radius,
                  WORLD_W - ARENA_MARGIN - m.radius
                );
                m.targetY = clamp(
                  m.targetY + m.vy * dt * decay,
                  ARENA_MARGIN + m.radius,
                  WORLD_H - ARENA_MARGIN - m.radius
                );
              }
              const mJumpDist = Math.hypot(m.targetX - m.x, m.targetY - m.y);
              if (mJumpDist > 380) {
                m.x = m.targetX;
                m.y = m.targetY;
              } else {
                const mAlpha = 1 - Math.exp(-15 * dt);
                m.x += (m.targetX - m.x) * mAlpha;
                m.y += (m.targetY - m.y) * mAlpha;
              }
            }
          } else {
            // Host / Solo: taunt to active Mirage Decoy within 320px, else chase nearest alive non-shielded player
            let targetX = hero.x;
            let targetY = hero.y;
            let targetDist =
              localShielded || isDefeated ? Infinity : Math.hypot(hero.x - m.x, hero.y - m.y);
            let targetedDecoy: DecoyEntity | null = null;

            for (const dec of sim.decoys) {
              const dd = Math.hypot(dec.x - m.x, dec.y - m.y);
              if (dd <= 320 && dd < targetDist + 90) {
                targetDist = dd;
                targetX = dec.x;
                targetY = dec.y;
                targetedDecoy = dec;
              }
            }

            if (!targetedDecoy) {
              for (const rh of remoteHeroesRef.current.values()) {
                if (rh.shielded || rh.hp <= 0) continue;
                const rd = Math.hypot(rh.x - m.x, rh.y - m.y);
                if (rd < targetDist) {
                  targetDist = rd;
                  targetX = rh.x;
                  targetY = rh.y;
                }
              }
            }

            if (targetDist === Infinity) {
              targetX = WORLD_W / 2 + Math.cos(now / 1000 + m.phaseOffset) * 180;
              targetY = WORLD_H / 2 + Math.sin(now / 1000 + m.phaseOffset) * 140;
            }

            if (m.isLootGoblin) {
              const gdx = m.x - hero.x;
              const gdy = m.y - hero.y;
              const gDist = Math.hypot(gdx, gdy) || 1;
              const orbitAng = Math.atan2(gdy, gdx) + (m.flankSign || 1) * 1.15;
              const desiredOrbit = gDist < 170 ? 280 : gDist > 330 ? 200 : 250;
              targetX = clamp(hero.x + Math.cos(orbitAng) * desiredOrbit, ARENA_MARGIN + 90, WORLD_W - ARENA_MARGIN - 90);
              targetY = clamp(hero.y + Math.sin(orbitAng) * desiredOrbit, ARENA_MARGIN + 90, WORLD_H - ARENA_MARGIN - 90);
            }

            const tdx = targetX - m.x;
            const tdy = targetY - m.y;
            const tdist = Math.hypot(tdx, tdy) || 1;
            const isStunned = m.kind !== 'juggernaut' && Boolean(m.stunTimer && m.stunTimer > 0);
            if (!isStunned) {
              m.facing = tdx >= 0 ? 1 : -1;
            }

            // Apply Berserk / Slow & cap Bat speeds below player speed in Impossible mode
            let effSpeed = m.speed;
            if (m.eliteTrait === 'berserk' && m.hp < m.maxHp * 0.55) {
              effSpeed *= 1.65;
            }
            if (m.slowTimer && m.slowTimer > 0) {
              effSpeed *= m.slowFactor ?? 0.5;
            }
            const isBatKind = m.kind === 'imp' || m.kind === 'swarmer' || m.kind === 'stalker';
            if (difficultyRef.current === 'impossible' && isBatKind && !m.isBoss) {
              effSpeed = Math.min(effSpeed, sim.heroCurrentMoveSpeed * 0.88);
            }

            // Distinct Tactical Movement Profiles:
            // - Tanks (golem, juggernaut): cut off forward escape routes ahead of hero velocity
            // - Flankers (imp, stalker): angled corner-cutting + sudden Rift/Shadow lunges
            // - Swarmers (swarmer): serpentine weave
            // - Artillery (drake): backpedal standoff kiting when player closes in
            // - Mega Bosses: sweeping orbital strafe around target so multi-bosses surround dynamically
            let moveAngle = Math.atan2(tdy, tdx);
            let steerSpeed = effSpeed;

            if (!isStunned && !targetedDecoy) {
              if (m.isMegaBoss && targetDist < 280) {
                const strafeAngle = (m.flankSign || 1) * (targetDist < 150 ? 0.95 : 0.52);
                moveAngle += strafeAngle;
              } else if ((m.kind === 'golem' || m.kind === 'juggernaut') && targetDist > 110) {
                const blockX = clamp(targetX + hero.vx * 0.45, ARENA_MARGIN + 60, WORLD_W - ARENA_MARGIN - 60);
                const blockY = clamp(targetY + hero.vy * 0.45, ARENA_MARGIN + 60, WORLD_H - ARENA_MARGIN - 60);
                moveAngle = Math.atan2(blockY - m.y, blockX - m.x);
              } else if ((m.kind === 'imp' || m.kind === 'stalker') && targetDist > 115 && targetDist < 360) {
                const leadX = targetX + hero.vx * 0.35;
                const leadY = targetY + hero.vy * 0.35;
                const flankOffset = m.kind === 'stalker' ? 1.08 : 0.78;
                moveAngle =
                  Math.atan2(leadY - m.y, leadX - m.x) +
                  (m.flankSign || 1) * flankOffset * Math.min(1, (targetDist - 115) / 140);
              } else if (m.kind === 'swarmer') {
                moveAngle += Math.sin(now / 135 + m.phaseOffset) * 0.42;
              } else if (m.kind === 'drake' && !m.isBoss) {
                if (targetDist < 175) {
                  moveAngle += Math.PI;
                  steerSpeed = effSpeed * 0.78;
                } else if (targetDist < 290) {
                  moveAngle += (m.flankSign || 1) * (Math.PI * 0.48);
                  steerSpeed = effSpeed * 0.65;
                }
              }
            }

            if (!isStunned && (m.kind === 'imp' || m.kind === 'stalker') && (!m.bossDashTimer || m.bossDashTimer <= 0)) {
              const minCd = m.kind === 'stalker' ? 1.2 : 1.6;
              m.impDashCooldown = (m.impDashCooldown ?? (minCd + Math.random() * 1.2)) - dt;
              const maxDashDist = m.kind === 'stalker' ? 320 : 265;
              if (m.impDashCooldown <= 0 && targetDist > 115 && targetDist < maxDashDist) {
                m.bossDashTimer = m.kind === 'stalker' ? 0.28 : 0.34;
                const dashMult = m.kind === 'stalker' ? 2.7 : 2.35;
                const rawDashSpeed = effSpeed * dashMult;
                const dashSpeed =
                  difficultyRef.current === 'impossible'
                    ? Math.min(rawDashSpeed, sim.heroCurrentMoveSpeed * 0.94)
                    : rawDashSpeed;
                m.bossDashVx = (tdx / tdist) * dashSpeed;
                m.bossDashVy = (tdy / tdist) * dashSpeed;
                m.impDashCooldown = (m.kind === 'stalker' ? 2.3 : 3.0) + Math.random() * 1.3;
              }
            }

            let chaseVx = isStunned ? 0 : Math.cos(moveAngle) * steerSpeed;
            let chaseVy = isStunned ? 0 : Math.sin(moveAngle) * steerSpeed;
            if (!isStunned && m.bossDashTimer && m.bossDashTimer > 0) {
              m.bossDashTimer -= dt;
              chaseVx = m.bossDashVx || chaseVx;
              chaseVy = m.bossDashVy || chaseVy;
            }

            m.vx *= Math.pow(0.004, dt);
            m.vy *= Math.pow(0.004, dt);
            m.x += (chaseVx + m.vx) * dt;
            m.y += (chaseVy + m.vy) * dt;

            // Monster contact damage against decoy
            if (targetedDecoy && Math.hypot(targetedDecoy.x - m.x, targetedDecoy.y - m.y) < m.radius + 22) {
              targetedDecoy.hp -= m.damage * 1.4 * dt;
            }

            // Elite Vortex trait gentle gravity pull
            if (!isStunned && m.eliteTrait === 'vortex' && heroCanAct && targetDist < 260 && targetDist > 40) {
              hero.x -= (tdx / tdist) * 42 * dt;
              hero.y -= (tdy / tdist) * 42 * dt;
            }

            // Soft monster separation (squared-distance fast reject eliminates ~97% of sqrt calls)
            for (let j = i - 1; j >= 0; j--) {
              const o = sim.monsters[j];
              if (o.spawnTimer > 0) continue;
              const sdx = m.x - o.x;
              const sdy = m.y - o.y;
              const minSep = (m.radius + o.radius) * 0.72;
              const sdSq = sdx * sdx + sdy * sdy;
              if (sdSq > 0 && sdSq < minSep * minSep) {
                const sd = Math.sqrt(sdSq);
                const push = (minSep - sd) * 0.5;
                const nx = sdx / sd;
                const ny = sdy / sd;
                m.x += nx * push;
                m.y += ny * push;
                o.x -= nx * push;
                o.y -= ny * push;
              }
            }

            // Pillar & arena bounds collision for monsters
            m.x = clamp(m.x, ARENA_MARGIN + m.radius, WORLD_W - ARENA_MARGIN - m.radius);
            m.y = clamp(m.y, ARENA_MARGIN + m.radius, WORLD_H - ARENA_MARGIN - m.radius);
            for (const pil of PILLARS) {
              const pdx = m.x - pil.x;
              const pdy = m.y - pil.y;
              const pdist = Math.hypot(pdx, pdy);
              const minP = m.radius + pil.r;
              if (pdist > 0 && pdist < minP) {
                m.x = pil.x + (pdx / pdist) * minP;
                m.y = pil.y + (pdy / pdist) * minP;
              }
            }

            // Mega / Final Boss unique attack patterns, minion summoning & difficulty-scaled powers
            if (!isStunned && m.isFinalBoss && m.finalBossPowers?.length) {
              const diff = difficultyRef.current;
              m.bossPowerCooldown = (m.bossPowerCooldown ?? 2.8) - dt;
              if (m.bossPowerCooldown <= 0) {
                m.bossPowerCooldown = m.isMegaBoss
                  ? diff === 'easy'
                    ? 3.8
                    : diff === 'medium'
                    ? 3.1
                    : diff === 'hard'
                    ? 2.5
                    : 2.0
                  : 3.1;
                const chosenPower =
                  m.finalBossPowers[Math.floor(Math.random() * m.finalBossPowers.length)];
                if (chosenPower === 'meteor_barrage') {
                  const meteorCount = diff === 'easy' ? 2 : diff === 'medium' ? 3 : diff === 'hard' ? 4 : 5;
                  for (let mh = 0; mh < meteorCount; mh++) {
                    sim.hazards.push({
                      id: sim.nextUid++,
                      x: clamp(targetX + (Math.random() - 0.5) * 260, ARENA_MARGIN + 50, WORLD_W - ARENA_MARGIN - 50),
                      y: clamp(targetY + (Math.random() - 0.5) * 220, ARENA_MARGIN + 50, WORLD_H - ARENA_MARGIN - 50),
                      radius: diff === 'easy' ? 54 : 64,
                      timer: diff === 'easy' ? 1.35 : 1.15,
                      maxTimer: diff === 'easy' ? 1.35 : 1.15,
                      impacted: false,
                    });
                  }
                } else if (chosenPower === 'void_vortex') {
                  sim.novas.push({ x: m.x, y: m.y, maxRadius: 240, life: 0.45, maxLife: 0.45, color: '#a855f7' });
                  if (heroCanAct && Math.hypot(hero.x - m.x, hero.y - m.y) < 360) {
                    const va = Math.atan2(m.y - hero.y, m.x - hero.x);
                    const pullStrength = diff === 'easy' ? 210 : diff === 'medium' ? 270 : 330;
                    hero.vx += Math.cos(va) * pullStrength;
                    hero.vy += Math.sin(va) * pullStrength;
                  }
                } else if (chosenPower === 'bullet_nova') {
                  const orbs = diff === 'easy' ? 8 : diff === 'medium' ? 10 : diff === 'hard' ? 14 : 16;
                  const orbSpd = diff === 'easy' ? 195 : diff === 'medium' ? 225 : 255;
                  for (let b = 0; b < orbs; b++) {
                    const ba = (b * Math.PI * 2) / orbs + now / 1000;
                    sim.projectiles.push({
                      id: sim.nextProjId++,
                      x: m.x,
                      y: m.y,
                      vx: Math.cos(ba) * orbSpd,
                      vy: Math.sin(ba) * orbSpd,
                      radius: 9,
                      damage: Math.max(8, Math.round(m.damage * 0.72)),
                      life: 2.8,
                      fromEnemy: true,
                      color: '#f43f5e',
                      homing: false,
                    });
                  }
                } else if (chosenPower === 'blink_dash') {
                  const da = Math.atan2(tdy, tdx);
                  const dashSpd = diff === 'easy' ? 360 : diff === 'medium' ? 430 : 500;
                  m.bossDashTimer = 0.52;
                  m.bossDashVx = Math.cos(da) * dashSpd;
                  m.bossDashVy = Math.sin(da) * dashSpd;
                  sim.novas.push({ x: m.x, y: m.y, maxRadius: 82, life: 0.25, maxLife: 0.25, color: '#fb923c' });
                } else if (chosenPower === 'minion_summon' && sim.monsters.length < 72) {
                  const summonCount = diff === 'easy' ? 2 : diff === 'medium' ? 3 : diff === 'hard' ? 4 : 5;
                  for (let sm = 0; sm < summonCount; sm++) {
                    spawnMonster(sim.wave, false, false);
                  }
                }
              }
            }

            // Ranged Drake / Boss attacks aimed at nearest unshielded target (paused while stunned)
            const arch = MONSTER_ARCHETYPES[m.kind];
            if (!isStunned && arch.rangedFire && targetDist < 520) {
              const rangedDt = sim.buildMods.temporalDilation && targetDist <= 225 ? dt * 0.65 : dt;
              m.shootCooldown -= rangedDt;
              if (m.shootCooldown <= 0) {
                m.shootCooldown = (m.isBoss ? 2.4 : 3.2) * scale.profile.rangedCooldownMult;
                const baseAngle = Math.atan2(tdy, tdx);
                const shots = m.isBoss
                  ? [-0.3, 0, 0.3]
                  : difficultyRef.current === 'hard' || difficultyRef.current === 'impossible'
                  ? [-0.14, 0.14]
                  : [0];
                const projSpeed = 265 * (0.95 + scale.speedMult * 0.14);
                const projDmg = Math.max(
                  8,
                  Math.round((m.isBoss ? 16 : 12) * (1 + (sim.wave - 1) * 0.06) * scale.damageMult)
                );
                for (const off of shots) {
                  const a = baseAngle + off;
                  sim.projectiles.push({
                    id: sim.nextProjId++,
                    x: m.x,
                    y: m.y,
                    vx: Math.cos(a) * projSpeed,
                    vy: Math.sin(a) * projSpeed,
                    radius: m.isBoss ? 9 : 7,
                    damage: projDmg,
                    life: 2.4,
                    fromEnemy: true,
                    color: m.isBoss ? '#f59e0b' : '#f97316',
                    homing: false,
                  });
                }
              }
            }
          }

          // Local hero contact damage (only when alive, unshielded, and monster isn't mid-harpoon yank)
          const hdx = hero.x - m.x;
          const hdy = hero.y - m.y;
          const hdist = Math.hypot(hdx, hdy) || 1;
          if (!isDefeated && !localShielded && hero.invulnTimer <= 0 && (!m.yankTimer || m.yankTimer <= 0) && hdist < hero.radius + m.radius - 4) {
            if (sim.abilities.magnet >= 5 && sim.aegisReady) {
              sim.aegisReady = false;
              sim.cooldowns.aegisTimer = 0;
              hero.invulnTimer = sim.omegaOverdrive ? 0.45 : 1.4;
              sim.dmgTexts.push({
                x: hero.x,
                y: hero.y - 28,
                vy: -35,
                text: 'AEGIS BLOCKED!',
                color: '#facc15',
                life: 0.8,
                maxLife: 0.8,
                big: true,
              });
            } else {
              const prevHp = hero.hp;
              hero.hp = Math.max(0, hero.hp - m.damage);
              sim.totalHealthLost += Math.max(0, Math.round(prevHp - hero.hp));
              hero.invulnTimer = sim.omegaOverdrive
                ? Math.min(0.45, scale.profile.invulnDuration)
                : scale.profile.invulnDuration;
              if (sim.abilities.magnet >= 3 && !sim.omegaOverdrive) {
                hero.invulnTimer = Math.max(hero.invulnTimer, 1.5);
                sim.adrenalineTimer = 1.5;
              }
              hero.vx += (hdx / hdist) * 210;
              hero.vy += (hdy / hdist) * 210;
              audioRef.current?.play('hurt', mutedRef.current);
              if (!reducedMotionRef.current) {
                sim.shakeTimer = 0.16;
                sim.shakePower = 6;
              }
            }
          }
        }

        // Check local hero defeat -> GAME OVER (or REVIVE_QUIZ option in Solo / Collab)
        if (hero.hp <= 0 && overlayRef.current !== 'GAME_OVER' && overlayRef.current !== 'REVIVE_QUIZ') {
          hero.hp = 0;
          hero.vx = 0;
          hero.vy = 0;
          const isCollabTeam = cCount > 1 && isCollab;
          const isCompeteMatch = cCount > 1 && !isCollab;
          const hasDeck = brawlDeckRef.current.length > 0;
          const unfinishedDeck = hasDeck && questionsAnsweredRef.current < brawlDeckRef.current.length;
          setReviveTargetCount(isCollabTeam ? 3 : 5);
          setReviveCorrectCount(0);
          setCanReviveRun(isCompeteMatch ? false : isCollabTeam ? hasDeck : unfinishedDeck);
          setSpectating(false);
          setActiveQuestion(null);
          setAnswerFeedback(null);
          audioRef.current?.play('gameover', mutedRef.current);
          setOverlay('GAME_OVER');
          sim.lastReportedAt = now;
          onReportProgressRef.current({
            xp: sim.hero.xp,
            level: sim.hero.level,
            kills: sim.hero.kills,
            wave: sim.wave,
            hp: 0,
            maxHp: sim.hero.maxHp,
            weaponCount: Object.values(sim.abilities).filter((lvl) => lvl > 0).length,
            x: Math.round(sim.hero.x),
            y: Math.round(sim.hero.y),
            vx: 0,
            vy: 0,
            facing: sim.hero.facing,
            shielded: false,
            survivedSec: Math.floor(sim.runTimeSec),
            alive: false,
          });
        }

        // ------------------------------------------------------------------
        // 7. XP CRYSTAL MAGNET & CO-OP ASSIST SHARING
        // ------------------------------------------------------------------
        const pickupRadius = heroCanAct ? 120 + sim.abilities.magnet * 42 : 0;
        for (let i = sim.crystals.length - 1; i >= 0; i--) {
          const cr = sim.crystals[i];
          if (worldAuthority) {
            cr.life -= dt;
            if (cr.life <= 0) {
              sim.crystals.splice(i, 1);
              continue;
            }
          }
          cr.vx *= Math.pow(0.03, dt);
          cr.vy *= Math.pow(0.03, dt);
          const dx = hero.x - cr.x;
          const dy = hero.y - cr.y;
          const d = Math.hypot(dx, dy) || 1;
          const crPullRad = cr.kind === 'blood' ? Math.max(pickupRadius, 340) : pickupRadius;
          if (heroCanAct && d < crPullRad) {
            const pull = (cr.kind === 'blood' ? 540 : 460) * (1 - d / crPullRad) + 220;
            cr.vx = (dx / d) * pull;
            cr.vy = (dy / d) * pull;
          }
          cr.x += cr.vx * dt;
          cr.y += cr.vy * dt;

          if (heroCanAct && d < hero.radius + 18) {
            audioRef.current?.play('gem', mutedRef.current);
            sim.crystals.splice(i, 1);

            // Lv.4 Life Harvest: restore 1 HP per crystal (Impossible & Omega get no crystal heal)
            if (
              sim.abilities.magnet >= 4 &&
              cr.kind !== 'heart' &&
              cr.kind !== 'blood' &&
              !sim.omegaOverdrive &&
              difficultyRef.current !== 'impossible'
            ) {
              hero.hp = Math.min(hero.maxHp, hero.hp + 1);
            }

            // Lv.6 Transcendent Dynamo: discharge electric shockwave
            if (sim.abilities.magnet >= 6) {
              sim.novas.push({ x: hero.x, y: hero.y, maxRadius: 130, life: 0.22, maxLife: 0.22, color: '#c084fc' });
              for (const m of sim.monsters) {
                if (Math.hypot(m.x - hero.x, m.y - hero.y) < 130 + m.radius) {
                  damageMonster(m, 18, 0, 0, false, isGuestCoop);
                }
              }
            }

            if (isGuestCoop) {
              // Suppress locally and tell Host to remove the crystal so rivals/squadmates can't double-pick
              locallyPickedCrystalIdsRef.current.set(cr.id, now + 900);
              pendingCrystalPickupsRef.current.push(cr.id);
              if (!isCollab) {
                // Compete mode: Guest immediately earns their own XP / Heart / Blood Surge independently!
                if (cr.kind === 'blood') {
                  sim.vampiricCritTimer = 2.0;
                  if (!sim.omegaOverdrive) {
                    hero.hp = Math.min(hero.maxHp, hero.hp + cr.value);
                  }
                  grantHeroXp(6);
                  sim.dmgTexts.push({
                    x: hero.x,
                    y: hero.y - 34,
                    vy: -34,
                    text: sim.omegaOverdrive ? '+35% CRIT' : `+${cr.value} HP · CRIT`,
                    color: '#f87171',
                    life: 0.75,
                    maxLife: 0.75,
                  });
                } else if (cr.kind === 'heart') {
                  const effHeal = sim.omegaOverdrive
                    ? sim.omegaElapsed > 8
                      ? 0
                      : Math.round(cr.value * 0.25)
                    : cr.value;
                  if (effHeal > 0) {
                    hero.hp = Math.min(hero.maxHp, hero.hp + effHeal);
                    sim.dmgTexts.push({
                      x: hero.x,
                      y: hero.y - 32,
                      vy: -36,
                      text: `+${effHeal} HP`,
                      color: '#4ade80',
                      life: 0.8,
                      maxLife: 0.8,
                    });
                  }
                } else {
                  grantHeroXp(cr.value);
                  sim.dmgTexts.push({
                    x: hero.x,
                    y: hero.y - 26,
                    vy: -34,
                    text: `+${cr.value} XP`,
                    color: '#34d399',
                    life: 0.65,
                    maxLife: 0.65,
                  });
                }
              } else if (cr.kind !== 'heart' && cr.kind !== 'blood') {
                sim.dmgTexts.push({
                  x: hero.x,
                  y: hero.y - 26,
                  vy: -34,
                  text: `+${cr.value} XP`,
                  color: '#34d399',
                  life: 0.65,
                  maxLife: 0.65,
                });
              }
            } else {
              if (cr.kind === 'blood') {
                sim.vampiricCritTimer = 2.0;
                if (!sim.omegaOverdrive) {
                  hero.hp = Math.min(hero.maxHp, hero.hp + cr.value);
                }
                grantHeroXp(6);
                sim.dmgTexts.push({
                  x: hero.x,
                  y: hero.y - 34,
                  vy: -34,
                  text: sim.omegaOverdrive ? '+30% CRIT' : `+${cr.value} HP · CRIT`,
                  color: '#f87171',
                  life: 0.75,
                  maxLife: 0.75,
                });
              } else if (cr.kind === 'heart') {
                const effHeal = sim.omegaOverdrive
                  ? sim.omegaElapsed > 8
                    ? 0
                    : Math.round(cr.value * 0.25)
                  : cr.value;
                if (effHeal > 0) {
                  hero.hp = Math.min(hero.maxHp, hero.hp + effHeal);
                  sim.dmgTexts.push({
                    x: hero.x,
                    y: hero.y - 32,
                    vy: -36,
                    text: `+${effHeal} HP`,
                    color: '#4ade80',
                    life: 0.8,
                    maxLife: 0.8,
                  });
                }
                if (isRealtimeCoop && effHeal > 0) {
                  const assistHeal = Math.max(4, Math.round(effHeal * 0.35));
                  for (const rhId of remoteHeroesRef.current.keys()) {
                    hostHealGrantsRef.current[rhId] =
                      (hostHealGrantsRef.current[rhId] || 0) + assistHeal;
                  }
                }
              } else {
                grantHeroXp(cr.value);
                if (!isRealtimeNet && isCollab && cCount > 1) {
                  const assistXp = Math.max(2, Math.round(cr.value * 0.5));
                  for (const rhId of remoteHeroesRef.current.keys()) {
                    hostXpGrantsRef.current[rhId] =
                      (hostXpGrantsRef.current[rhId] || 0) + assistXp;
                  }
                }
              }
            }
          }
        }

        // Level reached -> Answer Question first, then pick an Upgrade!
        if (isRealtimeCoop) {
          if (
            worldAuthority &&
            sim.pendingUpgrades > 0 &&
            !sim.teamQuizActive &&
            !sim.teamStarterHold &&
            !sim.upgradesCompleted &&
            !sim.victoryAchieved &&
            overlayRef.current !== 'STARTER_PICK' &&
            overlayRef.current !== 'GAME_OVER' &&
            overlayRef.current !== 'VICTORY'
          ) {
            sim.pendingUpgrades -= 1;
            sim.teamQuizEpoch += 1;
            sim.teamQuizActive = true;
            sim.forceWorldSync = true;
            if (!isDefeated && hero.hp > 0 && overlayRef.current === 'PLAYING') {
              sim.localTeamQuizEpoch = sim.teamQuizEpoch;
              openQuizModalRef.current(sim.teamQuizEpoch);
            }
          }
        } else if (
          !isDefeated &&
          hero.hp > 0 &&
          sim.pendingUpgrades > 0 &&
          sim.quizCooldownTimer <= 0 &&
          overlayRef.current === 'PLAYING'
        ) {
          sim.pendingUpgrades -= 1;
          openQuizModalRef.current();
        }

        // Merge excess XP crystals so massive waves don't accumulate hundreds of entities
        if (worldAuthority && sim.crystals.length > 130) {
          let mergedCount = 0;
          const keepTarget = 115;
          for (let ci = 0; ci < sim.crystals.length && sim.crystals.length > keepTarget; ci++) {
            const c = sim.crystals[ci];
            if (c.kind === 'emerald' || c.kind === 'cyan') {
              const recipient = sim.crystals[sim.crystals.length - 1];
              if (recipient && recipient !== c) {
                recipient.value += c.value;
              }
              sim.crystals.splice(ci, 1);
              ci -= 1;
              mergedCount += 1;
              if (mergedCount > 24) break;
            }
          }
        }
        if (sim.projectiles.length > 180) {
          const dropIdx = sim.projectiles.findIndex((p) => !p.fromEnemy);
          if (dropIdx >= 0) sim.projectiles.splice(dropIdx, 1);
        }

        // Decay transient VFX (cap damage texts to keep canvas crisp & 60fps)
        if (sim.dmgTexts.length > 26) {
          sim.dmgTexts.splice(0, sim.dmgTexts.length - 26);
        }
        for (let i = sim.slashes.length - 1; i >= 0; i--) {
          sim.slashes[i].life -= dt;
          if (sim.slashes[i].life <= 0) sim.slashes.splice(i, 1);
        }
        for (let i = sim.bolts.length - 1; i >= 0; i--) {
          sim.bolts[i].life -= dt;
          if (sim.bolts[i].life <= 0) sim.bolts.splice(i, 1);
        }
        for (let i = sim.novas.length - 1; i >= 0; i--) {
          sim.novas[i].life -= dt;
          if (sim.novas[i].life <= 0) sim.novas.splice(i, 1);
        }
        for (let i = sim.dmgTexts.length - 1; i >= 0; i--) {
          const dtItem = sim.dmgTexts[i];
          dtItem.life -= dt;
          dtItem.y += dtItem.vy * dt;
          if (dtItem.life <= 0) sim.dmgTexts.splice(i, 1);
        }
        for (let i = sim.particles.length - 1; i >= 0; i--) {
          const p = sim.particles[i];
          p.life -= dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.vx *= Math.pow(0.05, dt);
          p.vy *= Math.pow(0.05, dt);
          if (p.life <= 0) sim.particles.splice(i, 1);
        }
        for (let i = sim.afterImages.length - 1; i >= 0; i--) {
          sim.afterImages[i].life -= dt;
          if (sim.afterImages[i].life <= 0) sim.afterImages.splice(i, 1);
        }

        // Smooth camera follow clamped to expanded world bounds (follows alive teammate when spectating in Collab)
        let focusX = hero.x;
        let focusY = hero.y;
        if (isDefeated && cCount > 1 && isCollab) {
          for (const rh of remoteHeroesRef.current.values()) {
            if (rh.hp > 0) {
              focusX = rh.x;
              focusY = rh.y;
              break;
            }
          }
        }
        const halfW = Math.min(viewW / 2, WORLD_W / 2);
        const halfH = Math.min(viewH / 2, WORLD_H / 2);
        const targetCamX = clamp(focusX, halfW, WORLD_W - halfW);
        const targetCamY = clamp(focusY, halfH, WORLD_H - halfH);
        sim.cameraX += (targetCamX - sim.cameraX) * Math.min(1, dt * 8.5);
        sim.cameraY += (targetCamY - sim.cameraY) * Math.min(1, dt * 8.5);
      }

      // ------------------------------------------------------------------
      // 8. REAL-TIME MULTIPLAYER NETWORK BROADCASTS (Shared Collab Map Only)
      // ------------------------------------------------------------------
      if (isRealtimeCoop && channel) {
        const myId = playerIdRef.current || 'hero';
        const heroSpeed = Math.hypot(sim.hero.vx, sim.hero.vy);
        const heroSyncInterval = heroSpeed > 6 || sim.hero.dashTimer > 0 ? 22 : 95;
        if (sim.forceHeroSync || now - sim.lastHeroSyncAt >= heroSyncInterval) {
          sim.forceHeroSync = false;
          sim.lastHeroSyncAt = now;
          sim.heroSeq += 1;
          const abilitySig = Object.entries(sim.abilities)
            .filter(([, lvl]) => lvl > 0)
            .map(([k, v]) => `${k}:${v}`)
            .join(',');
          const includeAbilities =
            abilitySig !== sim.lastSentAbilitySig || now - sim.lastAbilitySentAt >= 1200;
          if (includeAbilities) {
            sim.lastSentAbilitySig = abilitySig;
            sim.lastAbilitySentAt = now;
          }
          channel.sendHero({
            playerId: myId,
            nickname: myNicknameRef.current,
            seq: sim.heroSeq,
            x: Math.round(sim.hero.x),
            y: Math.round(sim.hero.y),
            vx: Math.round(sim.hero.vx),
            vy: Math.round(sim.hero.vy),
            hp: Math.ceil(sim.hero.hp),
            maxHp: sim.hero.maxHp,
            level: sim.hero.level,
            xp: sim.hero.xp,
            kills: sim.hero.kills,
            facing: sim.hero.facing,
            aimAngle: Number(sim.hero.aimAngle.toFixed(2)),
            shielded: localShielded,
            dashing: sim.hero.dashTimer > 0,
            ...(includeAbilities ? { abilities: { ...sim.abilities } } : {}),
            starterReady: Boolean(sim.teamStarterReadyPlayers[myId]),
            teamReadyEpoch: sim.teamReadyPlayers[myId] || 0,
          });
        }

        const hasUrgentTeamReady = Boolean(
          pendingTeamReadyEpochRef.current || pendingStarterReadyRef.current
        );
        if (
          hasUrgentTeamReady ||
          (now - sim.lastActionSyncAt >= 22 &&
            (pendingGuestHitsRef.current.length > 0 ||
              pendingCrystalPickupsRef.current.length > 0 ||
              pendingSlashRef.current ||
              pendingBoltRef.current ||
              pendingNovaRef.current ||
              pendingLaserRef.current ||
              pendingHammerRef.current ||
              pendingHarpoonRef.current))
        ) {
          sim.lastActionSyncAt = now;
          channel.sendAction({
            playerId: myId,
            hits:
              isGuestCoop && pendingGuestHitsRef.current.length > 0
                ? pendingGuestHitsRef.current.splice(0, 32)
                : undefined,
            pickedCrystalIds:
              isGuestCoop && pendingCrystalPickupsRef.current.length > 0
                ? pendingCrystalPickupsRef.current.splice(0, 20)
                : undefined,
            slash: pendingSlashRef.current,
            bolt: pendingBoltRef.current,
            nova: pendingNovaRef.current,
            laser: pendingLaserRef.current,
            hammer: pendingHammerRef.current,
            harpoon: pendingHarpoonRef.current,
            teamReadyEpoch: pendingTeamReadyEpochRef.current,
            starterReady: pendingStarterReadyRef.current,
          });
          pendingSlashRef.current = undefined;
          pendingBoltRef.current = undefined;
          pendingNovaRef.current = undefined;
          pendingLaserRef.current = undefined;
          pendingHammerRef.current = undefined;
          pendingHarpoonRef.current = undefined;
          pendingTeamReadyEpochRef.current = undefined;
          pendingStarterReadyRef.current = undefined;
        }

        if (isHostRef.current && (sim.forceWorldSync || now - sim.lastWorldSyncAt >= 45)) {
          sim.forceWorldSync = false;
          sim.lastWorldSyncAt = now;
          const sortedMonsters = [...sim.monsters]
            .sort((a, b) => {
              const aPri = a.isFinalBoss ? 0 : a.isBoss ? 1 : 2;
              const bPri = b.isFinalBoss ? 0 : b.isBoss ? 1 : 2;
              if (aPri !== bPri) return aPri - bPri;
              return (
                Math.hypot(a.x - sim.hero.x, a.y - sim.hero.y) -
                Math.hypot(b.x - sim.hero.x, b.y - sim.hero.y)
              );
            })
            .slice(0, 64);

          channel.sendWorld({
            wave: sim.wave,
            waveTimer: Number(sim.waveTimer.toFixed(1)),
            overdrive: sim.overdrive,
            finalBossVictory: sim.victoryAchieved,
            megaBossPhase: sim.megaBossPhase,
            overdriveUpgradesTaken: sim.overdriveUpgradesTaken,
            brawlMode: brawlModeRef.current,
            ...(isCollab
              ? {
                  teamXp: sim.hero.xp,
                  teamXpInLevel: sim.hero.xpInLevel,
                  teamXpNextLevel: teamXpRequiredForLevel(sim.hero.level, cCount),
                  teamLevel: sim.hero.level,
                  teamQuizActive: sim.teamQuizActive,
                  teamQuizEpoch: sim.teamQuizEpoch,
                  teamResumeEpoch: sim.teamResumeEpoch,
                  teamStarterHold: sim.teamStarterHold,
                }
              : {}),
            monsters: sortedMonsters.map((m) => ({
              uid: m.uid,
              kind: m.kind,
              x: Math.round(m.x),
              y: Math.round(m.y),
              vx: Math.round(m.vx),
              vy: Math.round(m.vy),
              hp: Math.round(m.hp),
              maxHp: m.maxHp,
              speed: Math.round(m.speed),
              radius: m.radius,
              damage: m.damage,
              xpValue: m.xpValue,
              facing: m.facing,
              spawnTimer: Number(m.spawnTimer.toFixed(2)),
              ...(m.isBoss ? { isBoss: true } : {}),
              ...(m.isFinalBoss ? { isFinalBoss: true } : {}),
              ...(m.isMegaBoss ? { isMegaBoss: true } : {}),
              ...(m.isOmegaBoss ? { isOmegaBoss: true } : {}),
              ...(m.isElite ? { isElite: true } : {}),
              ...(m.eliteTrait ? { eliteTrait: m.eliteTrait } : {}),
              flashTimer: Number(m.flashTimer.toFixed(2)),
            })),
            crystals: sim.crystals.slice(0, 55).map((c) => ({
              id: c.id,
              x: Math.round(c.x),
              y: Math.round(c.y),
              value: c.value,
              kind: c.kind,
            })),
            enemyProjectiles: sim.projectiles
              .filter((p) => p.fromEnemy)
              .slice(0, 42)
              .map((p) => ({
                id: p.id,
                x: Math.round(p.x),
                y: Math.round(p.y),
                vx: Math.round(p.vx),
                vy: Math.round(p.vy),
                radius: p.radius,
                damage: p.damage,
                fromEnemy: true,
                color: p.color,
              })),
            xpGrants: { ...hostXpGrantsRef.current },
            healGrants: { ...hostHealGrantsRef.current },
            killGrants: { ...hostKillGrantsRef.current },
            coopPlayerCount: cCount,
            serverTs: Date.now(),
          });
        }
      }

      // Sync React HUD ~8Hz and skip re-renders when values are unchanged
      hudSyncTimer += dt;
      if (hudSyncTimer >= 0.125) {
        hudSyncTimer = 0;
        const bosses = sim.monsters.filter((m) => m.isBoss);
        const totalBossHp = bosses.reduce((acc, b) => acc + Math.max(0, Math.ceil(b.hp)), 0);
        const totalBossMaxHp = bosses.reduce((acc, b) => acc + b.maxHp, 0);
        const weaponCount = Object.values(sim.abilities).filter((lvl) => lvl > 0).length;
        const myId = playerIdRef.current;
        let aliveTeammates = 0;
        if (isCollab) {
          for (const rh of remoteHeroesRef.current.values()) {
            if (rh.hp > 0) aliveTeammates += 1;
          }
        } else {
          for (const p of roomPlayersRef.current) {
            if (!p.connected || p.id === myId) continue;
            const st = p.brawlStats;
            const peerAlive = st ? (st.alive ?? st.hp > 0) : true;
            if (peerAlive) aliveTeammates += 1;
          }
        }
        const megaBosses = bosses.filter((b) => b.isFinalBoss);
        const finalBoss = megaBosses[0];
        const comboXpPct =
          sim.comboCount >= 50 ? 35 : sim.comboCount >= 25 ? 20 : sim.comboCount >= 10 ? 10 : 0;
        const heroAlive = !isDefeated && sim.hero.hp > 0;
        const nextHp = Math.max(0, Math.ceil(sim.hero.hp));
        const nextXpNext =
          isCollab && cCount > 1
            ? teamXpRequiredForLevel(sim.hero.level, cCount)
            : xpRequiredForLevel(sim.hero.level);
        const nextWaveLeft = Math.ceil(sim.waveTimer);
        const nextDashRatio = Number(Math.min(1, sim.hero.dashCooldown / DASH_COOLDOWN_SEC).toFixed(2));
        const nextBossName = finalBoss
          ? megaBosses.length > 1
            ? `MEGA BOSSES (×${megaBosses.length})`
            : 'MEGA OVERLORD'
          : bosses.length > 0
          ? MONSTER_ARCHETYPES[bosses[0].kind].name
          : '';
        const nextPowers = finalBoss?.finalBossPowers || [];
        const nextShielded = localShielded && isCollab && cCount > 1;
        const nextFrenzy = sim.frenzyTimer > 0 ? Number(sim.frenzyTimer.toFixed(1)) : 0;
        const nextRunSec = Math.floor(sim.runTimeSec);
        const nextHealthLost = Math.round(sim.totalHealthLost);
        const nextChaosName = sim.chaosWeapon ? ABILITY_CATALOG[sim.chaosWeapon].name : '';
        const nextQuantum = sim.buildMods.quantumFlux ? sim.quantumPhase : null;
        const nextOverdriveBanner = sim.overdriveBannerTimer > 0;
        const nextOmegaBanner = sim.omegaBannerTimer > 0;

        const hudSig = [
          nextHp,
          sim.hero.maxHp,
          sim.hero.xp,
          sim.hero.xpInLevel,
          nextXpNext,
          sim.hero.level,
          sim.hero.kills,
          sim.wave,
          nextWaveLeft,
          nextDashRatio,
          nextBossName,
          totalBossHp,
          totalBossMaxHp,
          bosses.length,
          sim.overdrive,
          nextOverdriveBanner,
          sim.omegaOverdrive,
          nextOmegaBanner,
          sim.upgradesCompleted,
          nextPowers.join(','),
          nextShielded,
          Math.max(0, cCount - 1),
          aliveTeammates,
          sim.comboCount,
          sim.maxCombo,
          comboXpPct,
          nextFrenzy,
          nextRunSec,
          nextHealthLost,
          sim.overdriveUpgradesTaken,
          sim.megaBossPhase,
          questionsAnsweredRef.current,
          brawlDeckRef.current.length,
          nextChaosName,
          nextQuantum,
        ].join('|');

        if (hudSig !== lastHudSig) {
          lastHudSig = hudSig;
          setHud({
            hp: nextHp,
            maxHp: sim.hero.maxHp,
            xp: sim.hero.xp,
            xpInLevel: sim.hero.xpInLevel,
            xpNextLevel: nextXpNext,
            level: sim.hero.level,
            kills: sim.hero.kills,
            wave: sim.wave,
            waveTimeLeft: nextWaveLeft,
            dashCooldownRatio: nextDashRatio,
            bossName: nextBossName,
            bossHp: totalBossHp,
            bossMaxHp: totalBossMaxHp,
            bossCount: bosses.length,
            overdrive: sim.overdrive,
            overdriveBanner: nextOverdriveBanner,
            omegaOverdrive: sim.omegaOverdrive,
            omegaBanner: nextOmegaBanner,
            upgradesCompleted: sim.upgradesCompleted,
            finalBossPowers: nextPowers,
            shielded: nextShielded,
            teammateCount: Math.max(0, cCount - 1),
            aliveTeammateCount: aliveTeammates,
            comboCount: sim.comboCount,
            maxCombo: sim.maxCombo,
            comboXpPct,
            frenzyTimeLeft: nextFrenzy,
            runTimeSec: nextRunSec,
            healthLost: nextHealthLost,
            overdriveUpgradesTaken: sim.overdriveUpgradesTaken,
            megaBossPhase: sim.megaBossPhase,
            questionsAnswered: questionsAnsweredRef.current,
            deckLength: brawlDeckRef.current.length,
            chaosWeaponName: nextChaosName,
            quantumPhase: nextQuantum,
          });
        }

        const reportInterval = !isCollab && cCount > 1 ? 500 : 900;
        if (now - sim.lastReportedAt >= reportInterval || isDefeated) {
          if (now - sim.lastReportedAt >= 450) {
            sim.lastReportedAt = now;
            onReportProgressRef.current({
              xp: sim.hero.xp,
              level: sim.hero.level,
              kills: sim.hero.kills,
              wave: sim.wave,
              hp: nextHp,
              maxHp: sim.hero.maxHp,
              weaponCount,
              x: Math.round(sim.hero.x),
              y: Math.round(sim.hero.y),
              vx: Math.round(sim.hero.vx),
              vy: Math.round(sim.hero.vy),
              facing: sim.hero.facing,
              shielded: nextShielded,
              survivedSec: nextRunSec,
              alive: heroAlive,
            });
          }
        }
      }

      // ======================================================================
      // RENDER ARENA + CO-OP HEROES + MINI-MAP AT 60FPS
      // ======================================================================
      if (isHiddenTab) return;

      // Throttle background redraw when modal overlays cover paused solo/own-map canvas
      const curWorldBg = worldBgCanvasRef.current;
      const staticOverlayOpen = !simRunning && !isRealtimeCoop;
      if (
        staticOverlayOpen &&
        !resizedThisFrame &&
        curWorldBg === lastDrawnWorldBg &&
        now - lastStaticDrawAt < 180
      ) {
        return;
      }
      lastStaticDrawAt = now;
      lastDrawnWorldBg = curWorldBg;

      let ctx = canvasCtxRef.current;
      if (!ctx || ctx.canvas !== canvas) {
        ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
        canvasCtxRef.current = ctx;
      }
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#07130f';
      ctx.fillRect(0, 0, viewW, viewH);

      const shakeX =
        sim.shakeTimer > 0 ? (Math.random() - 0.5) * 2 * sim.shakePower : 0;
      const shakeY =
        sim.shakeTimer > 0 ? (Math.random() - 0.5) * 2 * sim.shakePower : 0;

      const camOffsetX = Math.round(viewW / 2 - sim.cameraX + shakeX);
      const camOffsetY = Math.round(viewH / 2 - sim.cameraY + shakeY);
      const visLeft = -camOffsetX;
      const visTop = -camOffsetY;
      const visRight = visLeft + viewW;
      const visBottom = visTop + viewH;
      const cullLeft = visLeft - 95;
      const cullTop = visTop - 95;
      const cullRight = visRight + 95;
      const cullBottom = visBottom + 95;

      ctx.save();
      ctx.translate(camOffsetX, camOffsetY);

      // 1. Pre-baked Arena Map + Boundary + 6 Stone Pillars (clipped strictly to camera viewport!)
      const pack = assetsRef.current;
      if (curWorldBg) {
        const cropLeft = Math.max(0, visLeft);
        const cropTop = Math.max(0, visTop);
        const cropRight = Math.min(WORLD_W, visRight);
        const cropBottom = Math.min(WORLD_H, visBottom);
        const cropW = cropRight - cropLeft;
        const cropH = cropBottom - cropTop;
        if (cropW > 0 && cropH > 0) {
          ctx.drawImage(
            curWorldBg,
            cropLeft * WORLD_BG_SCALE,
            cropTop * WORLD_BG_SCALE,
            cropW * WORLD_BG_SCALE,
            cropH * WORLD_BG_SCALE,
            cropLeft,
            cropTop,
            cropW,
            cropH
          );
        }
      }

      // Subtle glowing center arcane pulse & 12 rotating rune ticks (only when center is visible)
      const tSec = now / 1000;
      if (
        WORLD_W / 2 + 240 >= visLeft &&
        WORLD_W / 2 - 240 <= visRight &&
        WORLD_H / 2 + 240 >= visTop &&
        WORLD_H / 2 - 240 <= visBottom
      ) {
        const pulseAlpha = 0.14 + Math.sin(tSec * 2.4) * 0.06;
        ctx.save();
        ctx.strokeStyle = `rgba(34, 211, 238, ${pulseAlpha + 0.18})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(WORLD_W / 2, WORLD_H / 2, 210 + Math.sin(tSec * 2.4) * 5, 0, Math.PI * 2);
        ctx.stroke();

        ctx.translate(WORLD_W / 2, WORLD_H / 2);
        ctx.rotate(tSec * 0.22);
        ctx.fillStyle = `rgba(56, 189, 248, ${pulseAlpha + 0.22})`;
        for (let k = 0; k < 12; k++) {
          const a = (k * Math.PI) / 6;
          ctx.beginPath();
          ctx.arc(Math.cos(a) * 228, Math.sin(a) * 228, 4.2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Soft-cap transient VFX arrays so late-game builds stay crisp & readable
      const isCleanFx = cleanVfxRef.current;
      const maxParticlesCap = isCleanFx ? 35 : 85;
      if (sim.particles.length > maxParticlesCap) {
        sim.particles.splice(0, sim.particles.length - maxParticlesCap);
      }
      if (sim.novas.length > (isCleanFx ? 6 : 10)) {
        sim.novas.splice(0, sim.novas.length - (isCleanFx ? 6 : 10));
      }
      if (sim.bolts.length > (isCleanFx ? 7 : 14)) {
        sim.bolts.splice(0, sim.bolts.length - (isCleanFx ? 7 : 14));
      }
      if (sim.lasers.length > (isCleanFx ? 8 : 16)) {
        sim.lasers.splice(0, sim.lasers.length - (isCleanFx ? 8 : 16));
      }
      const nonSingularityZones = sim.groundZones.filter((z) => !(z.kind === 'static' && z.pullsInward));
      if (nonSingularityZones.length > 9) {
        const dropId = nonSingularityZones[0].id;
        const dropIdx = sim.groundZones.findIndex((z) => z.id === dropId);
        if (dropIdx >= 0) sim.groundZones.splice(dropIdx, 1);
      }

      // Adaptive late-game friendly VFX fade (0.45 when super busy -> 1.0 when calm)
      const friendlyProjCount = sim.projectiles.reduce((acc, p) => acc + (p.fromEnemy ? 0 : 1), 0);
      const fxBusyScore =
        friendlyProjCount / 42 + sim.lasers.length / 8 + sim.groundZones.length / 7;
      const fxAlphaMult =
        (isCleanFx ? 0.5 : 1.0) * clamp(1.06 - fxBusyScore * 0.24, 0.44, 1.0);

      // 2. Nova shockwaves (viewport culled)
      for (const nv of sim.novas) {
        if (nv.x + nv.maxRadius < visLeft || nv.x - nv.maxRadius > visRight || nv.y + nv.maxRadius < visTop || nv.y - nv.maxRadius > visBottom) continue;
        const prog = 1 - nv.life / nv.maxLife;
        const rad = nv.maxRadius * prog;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - prog) * 0.72 * fxAlphaMult;
        ctx.strokeStyle = nv.color;
        ctx.lineWidth = (6 * (1 - prog) + 1.5) * (isCleanFx ? 0.75 : 1);
        ctx.beginPath();
        ctx.arc(nv.x, nv.y, rad, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // 2B. Ground Zones (Poison clouds, Scorch pools, Black Holes, Static fields, Fissures)
      const singularitySprite = getSingularitySprite();
      for (const gz of sim.groundZones) {
        if (gz.x + gz.radius < visLeft || gz.x - gz.radius > visRight || gz.y + gz.radius < visTop || gz.y - gz.radius > visBottom) continue;
        if (gz.kind === 'static' && gz.pullsInward) {
          const fade = Math.min(1, gz.life / 0.5);
          ctx.save();
          ctx.globalAlpha = fade * (isCleanFx ? 0.34 : 0.48);
          if (singularitySprite) {
            ctx.drawImage(
              singularitySprite,
              gz.x - gz.radius,
              gz.y - gz.radius,
              gz.radius * 2,
              gz.radius * 2
            );
          } else {
            ctx.fillStyle = 'rgba(79, 70, 229, 0.3)';
            ctx.beginPath();
            ctx.arc(gz.x, gz.y, gz.radius, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.strokeStyle = '#818cf8';
          ctx.lineWidth = 2;
          ctx.setLineDash([12, 10]);
          ctx.beginPath();
          ctx.arc(gz.x, gz.y, gz.radius * 0.88, tSec * 2.0, tSec * 2.0 + Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(gz.x, gz.y, gz.radius * 0.44, -tSec * 3.2, -tSec * 3.2 + Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = '#020617';
          ctx.beginPath();
          ctx.arc(gz.x, gz.y, 20 + Math.sin(tSec * 10) * 2.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#c7d2fe';
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.restore();
          continue;
        }
        const fade = Math.min(1, gz.life / 0.5);
        ctx.save();
        ctx.globalAlpha = fade * 0.16 * fxAlphaMult;
        ctx.fillStyle = gz.color;
        ctx.beginPath();
        ctx.arc(gz.x, gz.y, gz.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = fade * 0.42 * fxAlphaMult;
        ctx.strokeStyle = gz.color;
        ctx.lineWidth = 1.8;
        ctx.setLineDash(gz.kind === 'scorch' || gz.detonateOnTouch ? [6, 5] : []);
        ctx.beginPath();
        ctx.arc(gz.x, gz.y, gz.radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        if (gz.detonateOnTouch) {
          ctx.globalAlpha = fade * 0.85;
          ctx.fillStyle = '#e0f2fe';
          ctx.beginPath();
          ctx.arc(gz.x, gz.y, 7 + Math.sin(tSec * 14 + gz.id) * 2, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // 2C. Hammer Earth Slams
      for (const hs of sim.hammers) {
        const prog = 1 - hs.life / hs.maxLife;
        ctx.save();
        ctx.globalAlpha = Math.max(0, 1 - prog) * 0.72 * fxAlphaMult;
        ctx.strokeStyle = '#eab308';
        ctx.lineWidth = 4.5 * (1 - prog) + 1.5;
        ctx.beginPath();
        ctx.arc(hs.x, hs.y, hs.radius * (0.3 + prog * 0.7), 0, Math.PI * 2);
        ctx.stroke();
        for (let sp = 0; sp < 6; sp++) {
          const sa = (sp * Math.PI) / 3;
          ctx.beginPath();
          ctx.moveTo(hs.x, hs.y);
          ctx.lineTo(hs.x + Math.cos(sa) * hs.radius * 0.78, hs.y + Math.sin(sa) * hs.radius * 0.78);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 2D. Laser Beams
      const laserWidthScale = sim.lasers.length > 6 ? 0.72 : 0.9;
      for (const lb of sim.lasers) {
        const alpha = (lb.life / lb.maxLife) * Math.max(0.45, fxAlphaMult * 0.85);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = lb.color;
        ctx.lineWidth = Math.max(3, lb.width * laserWidthScale);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(lb.x1, lb.y1);
        ctx.lineTo(lb.x2, lb.y2);
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = Math.max(1.8, lb.width * laserWidthScale * 0.34);
        ctx.beginPath();
        ctx.moveTo(lb.x1, lb.y1);
        ctx.lineTo(lb.x2, lb.y2);
        ctx.stroke();
        ctx.restore();
      }

      // 2E. Mirage Decoys
      for (const dec of sim.decoys) {
        ctx.save();
        ctx.fillStyle = dec.isSuper ? 'rgba(236, 72, 153, 0.65)' : 'rgba(236, 72, 153, 0.45)';
        ctx.beginPath();
        ctx.arc(dec.x, dec.y, dec.isSuper ? 26 : 22, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = dec.isSuper ? '#f9a8d4' : '#ec4899';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(dec.isSuper ? 'QUANTUM TWIN' : 'HOLO-DECOY', dec.x, dec.y - 30);
        ctx.restore();
      }

      // 2F. Kinetic Harpoon Steel Tethers
      for (const hpEff of sim.harpoons) {
        const alpha = hpEff.life / hpEff.maxLife;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = hpEff.color;
        ctx.lineWidth = 4;
        ctx.setLineDash([8, 4]);
        ctx.beginPath();
        ctx.moveTo(hpEff.heroX, hpEff.heroY);
        ctx.lineTo(hpEff.targetX, hpEff.targetY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      // 2G. Boss / Volatile Telegraphed Meteor Hazards
      for (const hz of sim.hazards) {
        const prog = 1 - hz.timer / hz.maxTimer;
        ctx.save();
        ctx.strokeStyle = '#f43f5e';
        ctx.fillStyle = 'rgba(244, 63, 94, 0.16)';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(hz.x, hz.y, hz.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = 'rgba(244, 63, 94, 0.42)';
        ctx.beginPath();
        ctx.arc(hz.x, hz.y, hz.radius * Math.max(0.05, prog), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 2H. Battlefield Power Runes
      for (const rn of sim.runes) {
        const bob = Math.sin(tSec * 5 + rn.id) * 4;
        const rColor =
          rn.kind === 'overdrive'
            ? '#f97316'
            : rn.kind === 'freeze'
            ? '#38bdf8'
            : rn.kind === 'magnet'
            ? '#a855f7'
            : '#facc15';
        ctx.save();
        ctx.translate(rn.x, rn.y + bob);
        ctx.fillStyle = `${rColor}33`;
        ctx.beginPath();
        ctx.arc(0, 0, 22, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = rColor;
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(rn.kind === 'overdrive' ? 'DMG +25% (6s)' : rn.kind.toUpperCase(), 0, -26);
        ctx.restore();
      }

      // 2I. Volatile Arcane Barrels
      for (const b of sim.barrels) {
        const pulse = 1 + Math.sin(tSec * 6 + b.pulsePhase) * 0.08;
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.fillStyle = 'rgba(249, 115, 22, 0.18)';
        ctx.beginPath();
        ctx.arc(0, 0, (b.radius + 8) * pulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#7c2d12';
        ctx.strokeStyle = '#fb923c';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.roundRect(-15, -18, 30, 36, 7);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        ctx.arc(0, 0, 6 * pulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fed7aa';
        ctx.font = 'bold 9px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('TNT', 0, -23);
        ctx.restore();
      }

      // 2J. Golden Treasure Chests
      for (const ch of sim.chests) {
        const bob = Math.sin(tSec * 4.5 + ch.id) * 4;
        const isBossChest = ch.kind === 'boss';
        ctx.save();
        ctx.translate(ch.x, ch.y + bob);
        ctx.fillStyle = isBossChest ? 'rgba(250, 204, 21, 0.25)' : 'rgba(251, 191, 36, 0.16)';
        ctx.beginPath();
        ctx.arc(0, 0, isBossChest ? 30 : 24, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = isBossChest ? '#b45309' : '#92400e';
        ctx.strokeStyle = '#facc15';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.roundRect(-16, -12, 32, 24, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fde047';
        ctx.fillRect(-16, -3, 32, 5);
        ctx.fillRect(-4, -5, 8, 9);
        ctx.fillStyle = '#fef08a';
        ctx.font = 'bold 10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(isBossChest ? 'BOSS CHEST' : 'CHEST', 0, -18);
        ctx.restore();
      }

      // 3. XP Crystals, Blood Orbs & Hearts (pre-baked sprites + viewport culled)
      const crystalSprites = getCrystalSprites();
      for (const cr of sim.crystals) {
        if (cr.x < cullLeft || cr.x > cullRight || cr.y < cullTop || cr.y > cullBottom) continue;
        const bob = Math.sin(tSec * 6 + cr.x) * 3;
        const cSprite = crystalSprites?.[cr.kind];
        if (cSprite) {
          ctx.drawImage(cSprite, cr.x - 16, cr.y + bob - 16);
        } else {
          ctx.fillStyle =
            cr.kind === 'gold'
              ? '#facc15'
              : cr.kind === 'cyan'
              ? '#22d3ee'
              : cr.kind === 'blood'
              ? '#ef4444'
              : cr.kind === 'heart'
              ? '#fb7185'
              : '#34d399';
          ctx.beginPath();
          ctx.arc(cr.x, cr.y + bob, 8, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 4. Monsters (viewport culled & sorted by Y for clean depth overlap)
      visibleMonstersBuf.length = 0;
      for (const m of sim.monsters) {
        const margin = m.radius + 36;
        if (m.x + margin >= visLeft && m.x - margin <= visRight && m.y + margin >= visTop && m.y - margin <= visBottom) {
          visibleMonstersBuf.push(m);
        }
      }
      visibleMonstersBuf.sort((a, b) => a.y - b.y);
      for (const m of visibleMonstersBuf) {
        const arch = MONSTER_ARCHETYPES[m.kind];
        if (m.spawnTimer > 0) {
          const ratio = 1 - m.spawnTimer / 0.45;
          ctx.save();
          ctx.strokeStyle = arch.auraColor;
          ctx.lineWidth = 3;
          ctx.globalAlpha = ratio;
          ctx.beginPath();
          ctx.arc(m.x, m.y, m.radius * (1.4 - ratio * 0.4), 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
          continue;
        }

        const hop = Math.abs(Math.sin(tSec * (m.kind === 'imp' ? 9 : 6) + m.phaseOffset)) * 5;
        const squash = 1 + Math.sin(tSec * 8 + m.phaseOffset) * 0.04;

        ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
        ctx.beginPath();
        ctx.ellipse(m.x, m.y + m.radius * 0.78, m.radius * 0.88, m.radius * 0.36, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = arch.auraColor;
        ctx.lineWidth = m.isBoss ? 3.5 : 2;
        ctx.globalAlpha = m.isBoss ? 0.85 : 0.48;
        ctx.beginPath();
        ctx.ellipse(m.x, m.y + m.radius * 0.72, m.radius * 0.96, m.radius * 0.42, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;

        const spritePair = pack?.sprites[m.kind];
        const drawSize = m.radius * 2.55;
        ctx.save();
        ctx.translate(m.x, m.y - hop);
        ctx.scale(m.facing * squash, 2 - squash);

        if (spritePair) {
          const canvasSprite = m.flashTimer > 0 ? spritePair.flash : spritePair.normal;
          ctx.drawImage(canvasSprite, -drawSize / 2, -drawSize / 2, drawSize, drawSize);
        } else {
          ctx.fillStyle = m.flashTimer > 0 ? '#ffffff' : arch.auraColor;
          ctx.beginPath();
          ctx.arc(0, 0, m.radius, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

        // Archetype tactical silhouettes + Stunned / Slowed / Armor Broken / Elite rings
        if (m.kind === 'juggernaut') {
          ctx.save();
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.arc(m.x, m.y - hop, m.radius + 2.5, Math.PI * 0.15, Math.PI * 0.85);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(m.x, m.y - hop, m.radius + 2.5, Math.PI * 1.15, Math.PI * 1.85);
          ctx.stroke();
          ctx.restore();
        } else if (m.kind === 'swarmer') {
          ctx.save();
          ctx.strokeStyle = 'rgba(244, 63, 94, 0.72)';
          ctx.lineWidth = 1.6;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.arc(m.x, m.y - hop, m.radius + 4, tSec * 7, tSec * 7 + Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else if (m.kind === 'stalker') {
          ctx.save();
          ctx.strokeStyle = 'rgba(219, 39, 119, 0.85)';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.arc(m.x, m.y - hop, m.radius + 4, tSec * 5, tSec * 5 + Math.PI * 0.7);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(m.x, m.y - hop, m.radius + 4, tSec * 5 + Math.PI, tSec * 5 + Math.PI * 1.7);
          ctx.stroke();
          ctx.restore();
        }

        if (m.armorBroken) {
          ctx.save();
          ctx.strokeStyle = '#fb7185';
          ctx.lineWidth = 2;
          ctx.setLineDash([5, 3]);
          ctx.beginPath();
          ctx.arc(m.x, m.y - hop, m.radius + 6, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        if (m.isLootGoblin) {
          ctx.save();
          ctx.strokeStyle = '#fbbf24';
          ctx.fillStyle = 'rgba(250, 204, 21, 0.22)';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(m.x, m.y - hop, m.radius + 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.font = 'bold 10px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillStyle = '#fde047';
          ctx.fillText('LOOT GOBLIN', m.x, m.y - m.radius - 16 - hop);
          ctx.restore();
        } else if (m.isOmegaBoss) {
          ctx.save();
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 5;
          ctx.beginPath();
          ctx.arc(m.x, m.y - hop, m.radius + 12 + Math.sin(tSec * 9) * 4, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = '#c084fc';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(m.x, m.y - hop, m.radius + 18, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        } else if (m.isFinalBoss) {
          ctx.save();
          ctx.strokeStyle = '#f43f5e';
          ctx.lineWidth = 4.5;
          ctx.beginPath();
          ctx.arc(m.x, m.y - hop, m.radius + 10 + Math.sin(tSec * 6) * 3, 0, Math.PI * 2);
          ctx.stroke();
          if (m.isMegaBoss) {
            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.arc(m.x, m.y - hop, m.radius + 17 + Math.cos(tSec * 5) * 2.5, 0, Math.PI * 2);
            ctx.stroke();
            ctx.font = 'bold 10px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillStyle = '#fde047';
            ctx.fillText('MEGA BOSS', m.x, m.y - m.radius - 26 - hop);
          }
          ctx.restore();
        } else if (m.isElite) {
          ctx.strokeStyle =
            m.eliteTrait === 'shield'
              ? '#38bdf8'
              : m.eliteTrait === 'berserk'
              ? '#ef4444'
              : m.eliteTrait === 'volatile'
              ? '#f97316'
              : '#a855f7';
          ctx.lineWidth = 2.8;
          ctx.beginPath();
          ctx.arc(m.x, m.y - hop, m.radius + 6, 0, Math.PI * 2);
          ctx.stroke();
        }
        if (m.stunTimer && m.stunTimer > 0 && m.kind !== 'juggernaut') {
          ctx.strokeStyle = '#fde047';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.ellipse(m.x, m.y - m.radius - 10 - hop, 14, 5, tSec * 4, 0, Math.PI * 2);
          ctx.stroke();
        } else if (m.slowTimer && m.slowTimer > 0) {
          ctx.strokeStyle = '#60a5fa';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(m.x, m.y - hop, m.radius + 3, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Compact HP bar above damaged monsters (including Elite shield bar & individual Boss bars)
        if (m.isBoss || m.isElite || m.hp < m.maxHp) {
          const bw = m.isBoss ? m.radius * 2.2 : m.radius * 1.7;
          const bh = m.isBoss ? 7 : 5;
          const bx = m.x - bw / 2;
          const by = m.y - m.radius * 1.28 - hop;
          ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
          ctx.fillRect(bx, by, bw, bh);
          ctx.fillStyle = m.isFinalBoss ? '#f43f5e' : m.isBoss ? '#f59e0b' : '#ef4444';
          ctx.fillRect(bx, by, bw * Math.max(0, m.hp / Math.max(1, m.maxHp)), bh);
          if (m.eliteShield && m.maxEliteShield && m.eliteShield > 0) {
            ctx.fillStyle = '#38bdf8';
            ctx.fillRect(bx, by - 4, bw * Math.max(0, m.eliteShield / m.maxEliteShield), 3);
          }
        }
      }

      // 5. Dash afterimages
      for (const ai of sim.afterImages) {
        ctx.save();
        ctx.globalAlpha = (ai.life / 0.22) * 0.42;
        ctx.fillStyle = ai.color || '#38bdf8';
        ctx.beginPath();
        ctx.arc(ai.x, ai.y, sim.hero.radius * 0.9, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 6A. Remote Multiplayer Heroes (Shared Collab Map Only — Against players fight on separate maps)
      const isCompeteRender = cCount > 1 && !isCollab;
      if (isCollab) {
      for (const rh of remoteHeroesRef.current.values()) {
        const pal = isCompeteRender
          ? { shell: '#881337', top: '#fb7185', bottom: '#e11d48', border: '#fecdd3' }
          : TEAMMATE_PALETTE[colorIndexForId(rh.playerId)];
        const rhDefeated = rh.hp <= 0;
        const bob = rhDefeated ? 0 : Math.sin(rh.walkPhase) * 2.2;

        ctx.fillStyle = 'rgba(0,0,0,0.42)';
        ctx.beginPath();
        ctx.ellipse(rh.x, rh.y + 20, 21, 9, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.save();
        ctx.translate(rh.x, rh.y - bob);
        if (rhDefeated) ctx.globalAlpha = 0.42;

        // Teammate Body
        ctx.fillStyle = rhDefeated ? '#334155' : pal.shell;
        ctx.beginPath();
        ctx.roundRect(-18, -19, 36, 36, 11);
        ctx.fill();

        const tGrad = ctx.createLinearGradient(0, -17, 0, 15);
        tGrad.addColorStop(0, rhDefeated ? '#64748b' : pal.top);
        tGrad.addColorStop(1, rhDefeated ? '#334155' : pal.bottom);
        ctx.fillStyle = tGrad;
        ctx.beginPath();
        ctx.roundRect(-16, -17, 32, 32, 9);
        ctx.fill();
        ctx.strokeStyle = rhDefeated ? '#94a3b8' : pal.border;
        ctx.lineWidth = 2.2;
        ctx.stroke();

        // Visor band & eyes
        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(-12, -17, 24, 5);
        const eyeShift = (rh.facing || 1) * 3;
        if (rhDefeated) {
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(-8 + eyeShift, -5);
          ctx.lineTo(-3 + eyeShift, 0);
          ctx.moveTo(-3 + eyeShift, -5);
          ctx.lineTo(-8 + eyeShift, 0);
          ctx.moveTo(3 + eyeShift, -5);
          ctx.lineTo(8 + eyeShift, 0);
          ctx.moveTo(8 + eyeShift, -5);
          ctx.lineTo(3 + eyeShift, 0);
          ctx.stroke();
        } else {
          ctx.fillStyle = '#0f172a';
          ctx.beginPath();
          ctx.arc(-5.5 + eyeShift, -3, 3.1, 0, Math.PI * 2);
          ctx.arc(5.5 + eyeShift, -3, 3.1, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(-6.3 + eyeShift, -4, 1.1, 0, Math.PI * 2);
          ctx.arc(4.7 + eyeShift, -4, 1.1, 0, Math.PI * 2);
          ctx.fill();
        }

        // Remote Level-Up Celebration Aura
        if (!rhDefeated && rh.levelUpFxTimer && rh.levelUpFxTimer > 0) {
          const prog = 1 - rh.levelUpFxTimer / 1.6;
          ctx.save();
          ctx.globalAlpha = Math.max(0, 1 - prog);
          ctx.strokeStyle = isCompeteRender ? '#fbbf24' : '#38bdf8';
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.arc(0, -1, 28 + prog * 34, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        // Sanctuary Shield Bubble when alive teammate is answering Quiz / drafting Upgrade
        if (!rhDefeated && rh.shielded) {
          ctx.strokeStyle = '#38bdf8';
          ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(0, -1, 32 + Math.sin(tSec * 5) * 2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();

        // Teammate Orbitals if alive & equipped
        const rOrbit = !rhDefeated ? rh.abilities?.orbit || 0 : 0;
        if (rOrbit > 0) {
          const orbCount = rOrbit + 1;
          const orbDist = 72 + rOrbit * 4;
          for (let o = 0; o < orbCount; o++) {
            const a = tSec * (2.6 + rOrbit * 0.35) + (o * Math.PI * 2) / orbCount;
            const ox = rh.x + Math.cos(a) * orbDist;
            const oy = rh.y + Math.sin(a) * orbDist;
            ctx.save();
            ctx.translate(ox, oy);
            ctx.rotate(a + tSec * 4);
            ctx.fillStyle = pal.top;
            ctx.beginPath();
            ctx.moveTo(0, -8);
            ctx.lineTo(7, 0);
            ctx.lineTo(0, 8);
            ctx.lineTo(-7, 0);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
          }
        }

        // Remote Player Nickname + Compact HP Bar
        const rolePrefix = isCompeteRender ? 'RIVAL · ' : '';
        const label = rhDefeated
          ? `${rolePrefix}${rh.nickname} (KO)`
          : `${rolePrefix}${rh.nickname} Lv.${rh.level}`;
        ctx.save();
        ctx.font = '700 11px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.strokeStyle = '#020617';
        ctx.lineWidth = 3;
        ctx.strokeText(label, rh.x, rh.y - 35);
        ctx.fillStyle = rhDefeated ? '#f87171' : pal.border;
        ctx.fillText(label, rh.x, rh.y - 35);

        const hpW = 42;
        const hpX = rh.x - hpW / 2;
        const hpY = rh.y - 30;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.fillRect(hpX, hpY, hpW, 4);
        ctx.fillStyle = rhDefeated ? '#ef4444' : rh.shielded ? '#38bdf8' : '#34d399';
        ctx.fillRect(
          hpX,
          hpY,
          hpW * clamp(rh.hp / Math.max(1, rh.maxHp), 0, 1),
          4
        );
        ctx.restore();
      }
      }

      // 6B. Local Hero Knight Avatar
      {
        const hero = sim.hero;
        const bob = isDefeated ? 0 : Math.sin(hero.walkPhase) * 2.5;
        const blinkOut = !isDefeated && hero.invulnTimer > 0 && Math.floor(tSec * 20) % 2 === 0;

        if (!isDefeated && sim.abilities.magnet > 0) {
          ctx.strokeStyle = 'rgba(168, 85, 247, 0.22)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(hero.x, hero.y, 120 + sim.abilities.magnet * 42, 0, Math.PI * 2);
          ctx.stroke();
        }

        if (!isDefeated && sim.comboCount >= 10) {
          ctx.strokeStyle = sim.comboCount >= 50 ? 'rgba(250, 204, 21, 0.55)' : 'rgba(56, 189, 248, 0.42)';
          ctx.lineWidth = sim.comboCount >= 50 ? 3 : 2;
          ctx.beginPath();
          ctx.arc(hero.x, hero.y, 28 + Math.sin(tSec * 7) * 2.5, 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        ctx.beginPath();
        ctx.ellipse(hero.x, hero.y + 20, 22, 10, 0, 0, Math.PI * 2);
        ctx.fill();

        if (!isDefeated && sim.vampiricCritTimer > 0) {
          ctx.save();
          ctx.strokeStyle = 'rgba(239, 68, 68, 0.72)';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(hero.x, hero.y, 33 + Math.sin(tSec * 12) * 3, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        ctx.save();
        ctx.translate(hero.x, hero.y - bob);
        if (!isDefeated && sim.buildMods.quantumFlux) {
          const qScale = sim.quantumPhase === 'colossus' ? 1.32 : 0.72;
          ctx.scale(qScale, qScale);
        }
        if (isDefeated) ctx.globalAlpha = 0.42;
        else if (blinkOut) ctx.globalAlpha = 0.5;

        if (!isDefeated) {
          // Movement direction chevron (shows direction Move-Aim weapons fire)
          ctx.save();
          ctx.rotate(hero.moveAngle);
          ctx.fillStyle = '#fde047';
          ctx.beginPath();
          ctx.moveTo(32, 0);
          ctx.lineTo(22, -6);
          ctx.lineTo(22, 6);
          ctx.closePath();
          ctx.fill();
          ctx.restore();

          // Cursor aim reticle (shows direction Cursor-Aim weapons fire)
          ctx.save();
          ctx.rotate(hero.aimAngle);
          ctx.strokeStyle = 'rgba(103, 232, 249, 0.82)';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(38, 0);
          ctx.lineTo(52, 0);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(57, 0, 3.4, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        // Stylized Champion Blook hero
        ctx.fillStyle = isDefeated ? '#334155' : '#065f46';
        ctx.beginPath();
        ctx.roundRect(-19, -20, 38, 38, 12);
        ctx.fill();

        const bodyGrad = ctx.createLinearGradient(0, -18, 0, 16);
        bodyGrad.addColorStop(0, isDefeated ? '#64748b' : '#34d399');
        bodyGrad.addColorStop(1, isDefeated ? '#334155' : '#059669');
        ctx.fillStyle = bodyGrad;
        ctx.beginPath();
        ctx.roundRect(-17, -18, 34, 34, 10);
        ctx.fill();
        ctx.strokeStyle = isDefeated ? '#f87171' : '#ecfdf5';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        ctx.fillStyle = isDefeated ? '#94a3b8' : '#fbbf24';
        ctx.fillRect(-13, -18, 26, 6);
        const eyeShift = hero.facing * 3;
        if (isDefeated) {
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(-9 + eyeShift, -6);
          ctx.lineTo(-3 + eyeShift, 0);
          ctx.moveTo(-3 + eyeShift, -6);
          ctx.lineTo(-9 + eyeShift, 0);
          ctx.moveTo(3 + eyeShift, -6);
          ctx.lineTo(9 + eyeShift, 0);
          ctx.moveTo(9 + eyeShift, -6);
          ctx.lineTo(3 + eyeShift, 0);
          ctx.stroke();
        } else {
          ctx.fillStyle = '#0f172a';
          ctx.beginPath();
          ctx.arc(-6 + eyeShift, -3, 3.3, 0, Math.PI * 2);
          ctx.arc(6 + eyeShift, -3, 3.3, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(-7 + eyeShift, -4, 1.2, 0, Math.PI * 2);
          ctx.arc(5 + eyeShift, -4, 1.2, 0, Math.PI * 2);
          ctx.fill();
        }

        // Sanctuary Shield visual when shielded in shared Collab co-op
        if (!isDefeated && localShielded && isCollab && cCount > 1) {
          ctx.strokeStyle = '#38bdf8';
          ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(0, -1, 34 + Math.sin(tSec * 5) * 2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }

        ctx.restore();

        // Frost Orbitals spinning around hero (synced with physics count, radius & Chaos Roulette)
        const renderOrbitLvl =
          sim.chaosWeapon === 'orbit' ? Math.max(sim.abilities.orbit, 4) : sim.abilities.orbit;
        if (!isDefeated && renderOrbitLvl > 0) {
          const orbitLvl = renderOrbitLvl;
          const orbCount = orbitLvl >= 5 ? 5 : orbitLvl >= 3 ? 3 : 2;
          const effAoeRender =
            sim.buildMods.aoeMult *
            (sim.buildMods.quantumFlux ? (sim.quantumPhase === 'colossus' ? 1.7 : 0.7) : 1);
          const orbDist = (74 + orbitLvl * 6) * Math.max(0.85, Math.min(1.4, effAoeRender));
          for (let o = 0; o < orbCount; o++) {
            const a = sim.orbitAngle + (o * Math.PI * 2) / orbCount;
            const ox = hero.x + Math.cos(a) * orbDist;
            const oy = hero.y + Math.sin(a) * orbDist;
            ctx.save();
            ctx.translate(ox, oy);
            ctx.rotate(a + tSec * 4);
            ctx.fillStyle = orbitLvl >= 5 ? '#38bdf8' : '#60a5fa';
            ctx.beginPath();
            ctx.moveTo(0, -11);
            ctx.lineTo(9, 0);
            ctx.lineTo(0, 11);
            ctx.lineTo(-9, 0);
            ctx.closePath();
            ctx.fill();
            ctx.strokeStyle = '#e0f2fe';
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.restore();
          }
        }

        // Prism Refractor crystal prisms orbiting hero (synced with Chaos Roulette)
        const renderPrismLvl =
          sim.chaosWeapon === 'prism' ? Math.max(sim.abilities.prism, 4) : sim.abilities.prism;
        if (!isDefeated && renderPrismLvl > 0 && sim.prisms.length > 0) {
          for (const prm of sim.prisms) {
            const px = hero.x + Math.cos(prm.orbitAngle) * prm.orbitDist;
            const py = hero.y + Math.sin(prm.orbitAngle) * prm.orbitDist;
            ctx.save();
            ctx.translate(px, py);
            ctx.rotate(tSec * 2.5 + prm.id);
            ctx.fillStyle = '#14b8a6';
            ctx.beginPath();
            ctx.moveTo(0, -10);
            ctx.lineTo(8, 0);
            ctx.lineTo(0, 10);
            ctx.lineTo(-8, 0);
            ctx.closePath();
            ctx.fill();
            ctx.strokeStyle = '#ccfbf1';
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.restore();
          }
        }

        // Sentinel Drones hovering beside hero (synced with Chaos Roulette)
        const renderDronesLvl =
          sim.chaosWeapon === 'drones' ? Math.max(sim.abilities.drones, 4) : sim.abilities.drones;
        if (!isDefeated && renderDronesLvl > 0) {
          const dCount = renderDronesLvl >= 5 ? 3 : renderDronesLvl >= 2 ? 2 : 1;
          for (let d = 0; d < dCount; d++) {
            const da = tSec * 2.8 + (d * Math.PI * 2) / dCount;
            const dx = hero.x + Math.cos(da) * 58;
            const dy = hero.y + Math.sin(da) * 58;
            ctx.save();
            ctx.translate(dx, dy);
            ctx.fillStyle = '#0f172a';
            ctx.beginPath();
            ctx.arc(0, 0, 9, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#06b6d4';
            ctx.beginPath();
            ctx.arc(0, 0, 7, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#e0f2fe';
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(2, -1, 2.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }

        // Aegis Barrier golden shield bubble
        if (!isDefeated && sim.aegisReady && sim.abilities.magnet >= 5) {
          ctx.save();
          ctx.strokeStyle = '#facc15';
          ctx.fillStyle = 'rgba(250, 204, 21, 0.18)';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(hero.x, hero.y, 34 + Math.sin(tSec * 4) * 2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }

        // Wild Card: Temporal Dilation Field visual clock aura (subtle, non-obstructive)
        if (!isDefeated && sim.buildMods.temporalDilation) {
          ctx.save();
          ctx.strokeStyle = isCleanFx ? 'rgba(56, 189, 248, 0.16)' : 'rgba(56, 189, 248, 0.26)';
          ctx.fillStyle = 'rgba(56, 189, 248, 0.025)';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([8, 8]);
          ctx.beginPath();
          ctx.arc(hero.x, hero.y, 225, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          ctx.setLineDash([]);
          for (let k = 0; k < 12; k++) {
            const ka = (k * Math.PI * 2) / 12 + tSec * 0.15;
            ctx.fillStyle = 'rgba(56, 189, 248, 0.32)';
            ctx.beginPath();
            ctx.arc(hero.x + Math.cos(ka) * 221, hero.y + Math.sin(ka) * 221, 2.2, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }

        // Wild Card: Spectral Doppelganger clones
        if (!isDefeated && sim.buildMods.spectralMirror) {
          const cloneOffsets = [
            { x: -44, y: -24 },
            { x: 44, y: 24 },
          ];
          for (const off of cloneOffsets) {
            const cx = hero.x + off.x;
            const cy = hero.y + off.y + Math.sin(tSec * 4 + off.x) * 3;
            ctx.save();
            ctx.globalAlpha = 0.48;
            ctx.fillStyle = '#f472b6';
            ctx.beginPath();
            ctx.arc(cx, cy, 12, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#fdf2f8';
            ctx.beginPath();
            ctx.arc(cx, cy, 7, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }

        // Wild Card: Orbital Plasma Satellites
        if (!isDefeated && sim.buildMods.orbitalSatellites) {
          const satCount = 4;
          const satDist = 96;
          for (let s = 0; s < satCount; s++) {
            const sa = (sim.satelliteAngle || 0) + (s * Math.PI * 2) / satCount;
            const sx = hero.x + Math.cos(sa) * satDist;
            const sy = hero.y + Math.sin(sa) * satDist;
            ctx.save();
            ctx.translate(sx, sy);
            ctx.fillStyle = '#3b82f6';
            ctx.beginPath();
            ctx.arc(0, 0, 8, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#93c5fd';
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.fillStyle = '#eff6ff';
            ctx.beginPath();
            ctx.arc(0, 0, 3.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }

        // Wild Card: Hyper-Drive electric glow (fast layered rings, zero GPU shadowBlur)
        if (!isDefeated && sim.hyperDriveActive > 0) {
          const hdRad = 38 + Math.sin(tSec * 16) * 3;
          ctx.save();
          ctx.strokeStyle = 'rgba(34, 197, 94, 0.28)';
          ctx.lineWidth = 8;
          ctx.beginPath();
          ctx.arc(hero.x, hero.y, hdRad, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = '#22c55e';
          ctx.lineWidth = 3;
          ctx.stroke();
          ctx.restore();
        }
      }

      // 7. Crescent Slash Arcs (viewport culled)
      for (const sl of sim.slashes) {
        if (sl.x + sl.radius < visLeft || sl.x - sl.radius > visRight || sl.y + sl.radius < visTop || sl.y - sl.radius > visBottom) continue;
        const alpha = (sl.life / sl.maxLife) * Math.max(0.42, fxAlphaMult * 0.82);
        ctx.save();
        ctx.translate(sl.x, sl.y);
        ctx.rotate(sl.angle);
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = sl.color;
        ctx.lineWidth = 10 * (sl.life / sl.maxLife) + 3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, 0, sl.radius * 0.85, -Math.PI * 0.55, Math.PI * 0.55);
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.8 * (sl.life / sl.maxLife);
        ctx.beginPath();
        ctx.arc(0, 0, sl.radius * 0.88, -Math.PI * 0.45, Math.PI * 0.45);
        ctx.stroke();
        ctx.restore();
      }

      // 8. Projectiles — Friendly first (with adaptive fade), Enemy bullets ON TOP for crisp readability (viewport culled, zero shadowBlur)
      const useBulletGlow = !isCleanFx && friendlyProjCount <= 18;
      for (let pass = 0; pass < 2; pass++) {
        const drawEnemyPass = pass === 1;
        for (const pr of sim.projectiles) {
          if (Boolean(pr.fromEnemy) !== drawEnemyPass) continue;
          if (pr.x < cullLeft || pr.x > cullRight || pr.y < cullTop || pr.y > cullBottom) continue;
          ctx.save();
          if (!pr.fromEnemy) {
            ctx.globalAlpha = pr.fromClone
              ? Math.max(0.32, fxAlphaMult * 0.52)
              : Math.max(0.55, fxAlphaMult * 0.92);
          }
          if (pr.kind === 'shuriken') {
            ctx.translate(pr.x, pr.y);
            ctx.rotate(pr.spinAngle || 0);
            ctx.fillStyle = pr.color;
            ctx.beginPath();
            for (let sp = 0; sp < 4; sp++) {
              const spa = (sp * Math.PI) / 2;
              ctx.lineTo(Math.cos(spa) * 10, Math.sin(spa) * 10);
              ctx.lineTo(Math.cos(spa + Math.PI / 4) * 3.8, Math.sin(spa + Math.PI / 4) * 3.8);
            }
            ctx.closePath();
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.1;
            ctx.stroke();
          } else if (pr.kind === 'sawblade') {
            ctx.translate(pr.x, pr.y);
            ctx.rotate(pr.spinAngle || 0);
            const r = pr.radius;
            for (let st = 0; st < 8; st++) {
              const sta = (st * Math.PI) / 4;
              ctx.fillStyle = '#a5f3fc';
              ctx.beginPath();
              ctx.moveTo(Math.cos(sta) * (r * 0.82), Math.sin(sta) * (r * 0.82));
              ctx.lineTo(Math.cos(sta + 0.18) * (r + 5), Math.sin(sta + 0.18) * (r + 5));
              ctx.lineTo(Math.cos(sta + 0.45) * (r * 0.85), Math.sin(sta + 0.45) * (r * 0.85));
              ctx.closePath();
              ctx.fill();
            }
            ctx.fillStyle = pr.color;
            ctx.strokeStyle = '#ecfeff';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(0, 0, r * 0.86, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = '#0f172a';
            ctx.beginPath();
            ctx.arc(0, 0, r * 0.34, 0, Math.PI * 2);
            ctx.fill();
          } else if (pr.kind === 'wind_blade') {
            ctx.translate(pr.x, pr.y);
            ctx.rotate(Math.atan2(pr.vy, pr.vx));
            ctx.strokeStyle = '#34d399';
            ctx.lineWidth = 4;
            ctx.beginPath();
            ctx.arc(0, 0, 13, -Math.PI * 0.4, Math.PI * 0.4);
            ctx.stroke();
          } else if (pr.kind === 'harpoon_spear') {
            ctx.translate(pr.x, pr.y);
            ctx.rotate(Math.atan2(pr.vy, pr.vx));
            ctx.fillStyle = '#f59e0b';
            ctx.beginPath();
            ctx.moveTo(15, 0);
            ctx.lineTo(-8, -6);
            ctx.lineTo(-4, 0);
            ctx.lineTo(-8, 6);
            ctx.closePath();
            ctx.fill();
            ctx.strokeStyle = '#fef3c7';
            ctx.lineWidth = 1.4;
            ctx.stroke();
          } else if (pr.kind === 'chrono_needle') {
            ctx.translate(pr.x, pr.y);
            ctx.rotate(Math.atan2(pr.vy, pr.vx));
            ctx.strokeStyle = pr.color;
            ctx.lineWidth = 3.2;
            ctx.beginPath();
            ctx.moveTo(-11, 0);
            ctx.lineTo(13, 0);
            ctx.stroke();
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(9, 0, 2.2, 0, Math.PI * 2);
            ctx.fill();
          } else if (pr.kind === 'micro_rocket') {
            ctx.translate(pr.x, pr.y);
            ctx.rotate(Math.atan2(pr.vy, pr.vx));
            ctx.fillStyle = '#fb923c';
            ctx.beginPath();
            ctx.moveTo(10, 0);
            ctx.lineTo(-7, -4);
            ctx.lineTo(-7, 4);
            ctx.closePath();
            ctx.fill();
          } else if (pr.fromEnemy) {
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 2.6;
            ctx.fillStyle = pr.color;
            ctx.beginPath();
            ctx.arc(pr.x, pr.y, pr.radius + 0.8, 0, Math.PI * 2);
            ctx.stroke();
            ctx.fill();
            ctx.strokeStyle = '#fef2f2';
            ctx.lineWidth = 1.2;
            ctx.stroke();
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(pr.x, pr.y, pr.radius * 0.42, 0, Math.PI * 2);
            ctx.fill();
          } else {
            if (useBulletGlow) {
              ctx.fillStyle = pr.color;
              const prevA = ctx.globalAlpha;
              ctx.globalAlpha = prevA * 0.28;
              ctx.beginPath();
              ctx.arc(pr.x, pr.y, pr.radius * 1.55, 0, Math.PI * 2);
              ctx.fill();
              ctx.globalAlpha = prevA;
            }
            ctx.fillStyle = pr.color;
            ctx.beginPath();
            ctx.arc(pr.x, pr.y, pr.radius, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(pr.x, pr.y, pr.radius * 0.42, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }

      // 9. Chain Lightning Bolts
      for (const lb of sim.bolts) {
        ctx.save();
        ctx.globalAlpha = (lb.life / lb.maxLife) * Math.max(0.45, fxAlphaMult * 0.85);
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = sim.bolts.length > 6 ? 2.2 : 3.0;
        ctx.beginPath();
        lb.points.forEach((pt, idx) => {
          if (idx === 0) ctx.moveTo(pt.x, pt.y);
          else {
            const prev = lb.points[idx - 1];
            const midX = (prev.x + pt.x) / 2 + (Math.random() - 0.5) * 18;
            const midY = (prev.y + pt.y) / 2 + (Math.random() - 0.5) * 18;
            ctx.lineTo(midX, midY);
            ctx.lineTo(pt.x, pt.y);
          }
        });
        ctx.stroke();
        ctx.restore();
      }

      // 10. Particles & Ambient Motes (viewport culled, zero per-particle save/restore)
      for (const p of sim.particles) {
        if (p.x < cullLeft || p.x > cullRight || p.y < cullTop || p.y > cullBottom) continue;
        ctx.globalAlpha = (p.life / p.maxLife) * (isCleanFx ? 0.45 : 0.78);
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (!isCleanFx) {
        for (const mt of sim.ambientMotes) {
          const mx = mt.x + Math.sin(tSec * 0.8 + mt.phase) * 18;
          const my = mt.y + Math.cos(tSec * 0.6 + mt.phase) * 18;
          if (mx < visLeft || mx > visRight || my < visTop || my > visBottom) continue;
          ctx.fillStyle = `rgba(167, 243, 208, ${0.14 + Math.sin(tSec * 2 + mt.phase) * 0.08})`;
          ctx.beginPath();
          ctx.arc(mx, my, 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 11. Floating Damage Numbers (batched font & culled, zero save/restore inside loop)
      if (sim.dmgTexts.length > 0) {
        ctx.textAlign = 'center';
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.88)';
        let lastBig: boolean | null = null;
        for (const dtTxt of sim.dmgTexts) {
          if (dtTxt.x < cullLeft || dtTxt.x > cullRight || dtTxt.y < cullTop || dtTxt.y > cullBottom) continue;
          const textFade = dtTxt.life / dtTxt.maxLife;
          const isBig = Boolean(dtTxt.big);
          ctx.globalAlpha = isBig ? textFade * 0.94 : textFade * 0.72;
          if (lastBig !== isBig) {
            lastBig = isBig;
            ctx.font = isBig ? '800 15px system-ui, sans-serif' : '700 12px system-ui, sans-serif';
            ctx.lineWidth = isBig ? 3 : 2.4;
          }
          ctx.strokeText(dtTxt.text, dtTxt.x, dtTxt.y);
          ctx.fillStyle = dtTxt.color;
          ctx.fillText(dtTxt.text, dtTxt.x, dtTxt.y);
        }
        ctx.globalAlpha = 1;
      }

      ctx.restore(); // Restore from world camera transform -> Screen-space overlays

      // 12. Mini-Map Radar (Top-Right of Arena Canvas)
      if (viewW >= 540 && viewH >= 380) {
        const mmW = viewW < 920 ? 132 : 168;
        const mmH = Math.round((mmW * WORLD_H) / WORLD_W);
        const mmX = viewW - mmW - 14;
        const mmY = 14;
        const sx = mmW / WORLD_W;
        const sy = mmH / WORLD_H;

        ctx.save();
        ctx.fillStyle = 'rgba(2, 6, 23, 0.78)';
        ctx.strokeStyle = 'rgba(51, 65, 85, 0.9)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(mmX, mmY, mmW, mmH, 8);
        ctx.fill();
        ctx.stroke();

        // Arena inner border
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.25)';
        ctx.lineWidth = 1;
        ctx.strokeRect(
          mmX + ARENA_MARGIN * sx,
          mmY + ARENA_MARGIN * sy,
          (WORLD_W - ARENA_MARGIN * 2) * sx,
          (WORLD_H - ARENA_MARGIN * 2) * sy
        );

        // Pillars
        ctx.fillStyle = '#64748b';
        for (const pil of PILLARS) {
          ctx.beginPath();
          ctx.arc(mmX + pil.x * sx, mmY + pil.y * sy, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }

        // Camera viewport rectangle
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.28)';
        ctx.strokeRect(
          clamp(mmX + (sim.cameraX - viewW / 2) * sx, mmX, mmX + mmW),
          clamp(mmY + (sim.cameraY - viewH / 2) * sy, mmY, mmY + mmH),
          Math.min(mmW, viewW * sx),
          Math.min(mmH, viewH * sy)
        );

        // Monsters & Bosses
        for (const m of sim.monsters) {
          if (m.spawnTimer > 0) continue;
          const mx = mmX + m.x * sx;
          const my = mmY + m.y * sy;
          if (m.isBoss) {
            ctx.fillStyle = '#f59e0b';
            ctx.beginPath();
            ctx.arc(mx, my, 4.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#fef3c7';
            ctx.lineWidth = 1;
            ctx.stroke();
          } else {
            ctx.fillStyle = 'rgba(248, 113, 113, 0.85)';
            ctx.fillRect(mx - 1, my - 1, 2.2, 2.2);
          }
        }

        // Remote Heroes (Allies in Shared Collab Map Only)
        if (isCollab) {
          for (const rh of remoteHeroesRef.current.values()) {
            const pal = TEAMMATE_PALETTE[colorIndexForId(rh.playerId)];
            ctx.fillStyle = rh.hp <= 0 ? '#64748b' : pal.top;
            ctx.beginPath();
            ctx.arc(mmX + rh.x * sx, mmY + rh.y * sy, 3.4, 0, Math.PI * 2);
            ctx.fill();
            if (rh.hp > 0 && rh.shielded) {
              ctx.strokeStyle = '#38bdf8';
              ctx.lineWidth = 1;
              ctx.stroke();
            }
          }
        }

        // Self Hero
        ctx.fillStyle = isDefeated ? '#ef4444' : '#34d399';
        ctx.beginPath();
        ctx.arc(mmX + sim.hero.x * sx, mmY + sim.hero.y * sy, 3.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        ctx.restore();
      }

      // 13. Off-Screen Boss Directional Indicators
      for (const m of sim.monsters) {
        if (!m.isBoss || m.hp <= 0) continue;
        const sx = m.x + camOffsetX;
        const sy = m.y + camOffsetY;
        const pad = 34;
        if (sx >= pad && sx <= viewW - pad && sy >= pad && sy <= viewH - pad) continue;

        const cx = viewW / 2;
        const cy = viewH / 2;
        const angle = Math.atan2(sy - cy, sx - cx);
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const halfW = cx - pad;
        const halfH = cy - pad;
        const tX = Math.abs(cos) > 1e-4 ? halfW / Math.abs(cos) : Infinity;
        const tY = Math.abs(sin) > 1e-4 ? halfH / Math.abs(sin) : Infinity;
        const edgeDist = Math.min(tX, tY);
        const ix = cx + cos * edgeDist;
        const iy = cy + sin * edgeDist;
        const distMeters = Math.max(1, Math.round(Math.hypot(m.x - sim.hero.x, m.y - sim.hero.y) / 36));

        ctx.save();
        ctx.translate(ix, iy);
        ctx.save();
        ctx.rotate(angle);
        ctx.fillStyle = m.isFinalBoss ? '#fb7185' : '#f59e0b';
        ctx.strokeStyle = '#fef3c7';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(14, 0);
        ctx.lineTo(-9, -9);
        ctx.lineTo(-5, 0);
        ctx.lineTo(-9, 9);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        ctx.font = '800 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.strokeStyle = '#020617';
        ctx.lineWidth = 3;
        const label = `BOSS ${distMeters}m`;
        const labelY = iy < viewH * 0.25 ? 20 : -15;
        ctx.strokeText(label, 0, labelY);
        ctx.fillStyle = '#fde68a';
        ctx.fillText(label, 0, labelY);
        ctx.restore();
      }

      // 14. Off-Screen Friend Compass Indicators (Shared Collab Map Only)
      if (isCollab) {
        for (const rh of remoteHeroesRef.current.values()) {
          const sx = rh.x + camOffsetX;
          const sy = rh.y + camOffsetY;
          const pad = 32;
          if (sx >= pad && sx <= viewW - pad && sy >= pad && sy <= viewH - pad) continue;

          const cx = viewW / 2;
          const cy = viewH / 2;
          const angle = Math.atan2(sy - cy, sx - cx);
          const cos = Math.cos(angle);
          const sin = Math.sin(angle);
          const halfW = cx - pad;
          const halfH = cy - pad;
          const tX = Math.abs(cos) > 1e-4 ? halfW / Math.abs(cos) : Infinity;
          const tY = Math.abs(sin) > 1e-4 ? halfH / Math.abs(sin) : Infinity;
          const edgeDist = Math.min(tX, tY);
          const ix = cx + cos * edgeDist;
          const iy = cy + sin * edgeDist;
          const distMeters = Math.max(1, Math.round(Math.hypot(rh.x - sim.hero.x, rh.y - sim.hero.y) / 36));
          const pal = isCompeteRender
            ? { top: '#fb7185' }
            : TEAMMATE_PALETTE[colorIndexForId(rh.playerId)];
          const badgeColor = rh.hp <= 0 ? '#94a3b8' : pal.top;

          ctx.save();
          ctx.translate(ix, iy);
          ctx.save();
          ctx.rotate(angle);
          ctx.fillStyle = badgeColor;
          ctx.strokeStyle = rh.shielded ? '#38bdf8' : '#020617';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(12, 0);
          ctx.lineTo(-8, -7.5);
          ctx.lineTo(-4.5, 0);
          ctx.lineTo(-8, 7.5);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();

          const shortName = rh.nickname.slice(0, 10);
          const label = rh.hp <= 0 ? `KO · ${shortName}` : `${shortName} ${distMeters}m`;
          ctx.font = '800 10px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.strokeStyle = '#020617';
          ctx.lineWidth = 3;
          const labelY = iy < viewH * 0.25 ? 19 : -14;
          ctx.strokeText(label, 0, labelY);
          ctx.fillStyle = rh.hp <= 0 ? '#cbd5e1' : rh.shielded ? '#bae6fd' : badgeColor;
          ctx.fillText(label, 0, labelY);
          ctx.restore();
        }
      }

      ctx.restore();
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const sortedPlayers = useMemo(() => {
    return [...room.players].sort((a, b) => {
      if (brawlMode === 'compete') {
        const aAlive = a.brawlStats ? (a.brawlStats.alive ?? a.brawlStats.hp > 0) : true;
        const bAlive = b.brawlStats ? (b.brawlStats.alive ?? b.brawlStats.hp > 0) : true;
        if (aAlive !== bAlive) return aAlive ? -1 : 1;
        const aTime = a.brawlStats?.survivedSec ?? 0;
        const bTime = b.brawlStats?.survivedSec ?? 0;
        if (bTime !== aTime) return bTime - aTime;
        const aXp = a.brawlStats?.xp ?? 0;
        const bXp = b.brawlStats?.xp ?? 0;
        if (bXp !== aXp) return bXp - aXp;
        return b.score - a.score;
      }
      const aXp = a.brawlStats?.xp ?? a.score;
      const bXp = b.brawlStats?.xp ?? b.score;
      return b.score - a.score || bXp - aXp;
    });
  }, [room.players, brawlMode]);

  const formatMmSs = (sec: number) => {
    const clean = Math.max(0, Math.floor(sec));
    return `${String(Math.floor(clean / 60)).padStart(2, '0')}:${String(clean % 60).padStart(2, '0')}`;
  };

  const hpPct = Math.max(0, Math.min(100, Math.round((hud.hp / Math.max(1, hud.maxHp)) * 100)));
  const xpPct = Math.max(
    0,
    Math.min(100, Math.round((hud.xpInLevel / Math.max(1, hud.xpNextLevel)) * 100))
  );
  const diffProfile = BRAWL_DIFFICULTIES[difficulty];

  const isCompeteMode = coopScale.playerCount > 1 && brawlMode === 'compete';
  const isCollabMultiplayer = coopScale.playerCount > 1 && brawlMode === 'collab';
  const mePlayer = room.players.find((p) => p.id === playerId) || null;
  const topRival =
    sortedPlayers.find((p) => p.id !== playerId && p.connected) ||
    sortedPlayers.find((p) => p.id !== playerId) ||
    null;

  return (
    <div
      ref={arenaRootRef}
      className={
        isTheaterMode && isActiveTab
          ? 'fixed inset-0 z-40 flex flex-col overflow-hidden bg-slate-950 text-slate-100 select-none'
          : 'flex h-full flex-col overflow-hidden bg-slate-950 text-slate-100 select-none'
      }
    >
      {/* Top Game HUD Bar — Compact single-wrap bar tuned for 1024px–1920px+ screens */}
      <div className="flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5 border-b border-slate-800 bg-slate-900/95 px-2.5 py-1.5 sm:px-4 sm:py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-400">
              <Swords className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-extrabold tracking-wide text-white">
                <span className="hidden sm:inline">MONSTER BRAWL</span>
                <span className="font-mono-num rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-amber-300">
                  {room.code}
                </span>
                <span
                  className="font-mono-num rounded border px-1.5 py-0.5 text-[10px] font-extrabold uppercase"
                  style={{
                    color: diffProfile.badgeColor,
                    borderColor: `${diffProfile.badgeColor}66`,
                    backgroundColor: `${diffProfile.badgeColor}1a`,
                  }}
                >
                  {diffProfile.label}
                </span>
                {coopScale.playerCount > 1 && (
                  <span
                    className={`font-mono-num rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                      isCompeteMode
                        ? 'border-rose-500/45 bg-rose-500/15 text-rose-300'
                        : 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300'
                    }`}
                  >
                    {isCompeteMode
                      ? `${coopScale.playerCount}P Against · Own Map`
                      : `${coopScale.playerCount}P Collab · ${coopScale.coopHpMult.toFixed(2)}x HP`}
                  </span>
                )}
                {hud.omegaOverdrive ? (
                  <span className="font-mono-num animate-pulse rounded border border-red-400/80 bg-red-600/30 px-1.5 py-0.5 text-[10px] font-black uppercase text-red-200">
                    OMEGA OVERDRIVE
                  </span>
                ) : hud.megaBossPhase ? (
                  <span className="font-mono-num animate-pulse rounded border border-amber-400/80 bg-amber-500/25 px-1.5 py-0.5 text-[10px] font-black uppercase text-amber-200">
                    MEGA BOSS FINALE
                  </span>
                ) : hud.overdrive ? (
                  <span className="font-mono-num animate-pulse rounded border border-rose-500/60 bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-black uppercase text-rose-300">
                    OVERDRIVE · {Math.min(5, hud.overdriveUpgradesTaken)}/5 UPGRADES
                  </span>
                ) : (
                  <span className="font-mono-num rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                    Overdrive Lv.{Math.min(25, hud.level)}/25
                  </span>
                )}
                {hud.frenzyTimeLeft > 0 && (
                  <span className="font-mono-num animate-pulse rounded border border-orange-400/60 bg-orange-500/20 px-1.5 py-0.5 text-[10px] font-black uppercase text-orange-200">
                    DMG +18% · {hud.frenzyTimeLeft.toFixed(1)}s
                  </span>
                )}
                {hud.chaosWeaponName && (
                  <span className="font-mono-num animate-pulse rounded border border-fuchsia-400/60 bg-fuchsia-500/20 px-1.5 py-0.5 text-[10px] font-black uppercase text-fuchsia-200">
                    CHAOS: {hud.chaosWeaponName}
                  </span>
                )}
                {hud.quantumPhase && (
                  <span className="font-mono-num rounded border border-violet-400/60 bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-black uppercase text-violet-200">
                    {hud.quantumPhase === 'colossus' ? 'COLOSSUS (+AoE/+DMG)' : 'MICRO (+Spd/+Rate)'}
                  </span>
                )}
                {hud.comboCount >= 3 && (
                  <span
                    className={`font-mono-num rounded border px-1.5 py-0.5 text-[10px] font-black uppercase ${
                      hud.comboCount >= 50
                        ? 'animate-pulse border-amber-400/70 bg-amber-400/25 text-amber-200'
                        : 'border-sky-400/50 bg-sky-500/20 text-sky-200'
                    }`}
                  >
                    COMBO x{hud.comboCount}
                    {hud.comboXpPct > 0 ? ` (+${hud.comboXpPct}% XP${hud.comboCount >= 50 ? ' · +10% DMG' : ''})` : ''}
                  </span>
                )}
              </div>
              <div className="font-mono-num truncate text-[10px] text-slate-400 sm:text-[11px]">
                Wave {hud.wave} · {hud.waveTimeLeft}s · {hud.kills} defeated
                {hud.deckLength > 0 ? ` · ${Math.min(hud.questionsAnswered, hud.deckLength)}/${hud.deckLength} Qs` : ''}
              </div>
            </div>
          </div>

          {/* Health Meter */}
          <div className="w-28 shrink-0 sm:w-36">
            <div className="font-mono-num flex items-center justify-between text-[10px] font-bold sm:text-[11px]">
              <span className="flex items-center gap-1 text-rose-400">
                <Heart className="h-3 w-3 fill-current" aria-hidden="true" />
                {hud.hp}/{hud.maxHp}
              </span>
              <span className="text-slate-400">{hpPct}%</span>
            </div>
            <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full transition-[width] duration-150 ${
                  hpPct <= 30 ? 'bg-rose-500' : 'bg-emerald-400'
                }`}
                style={{ width: `${hpPct}%` }}
              />
            </div>
          </div>

          {/* Level & XP Progress to Next Question + Upgrade */}
          <div className="w-32 shrink-0 sm:w-44">
            <div className="font-mono-num flex items-center justify-between text-[10px] font-bold sm:text-[11px]">
              <span className="text-amber-300">
                {isCollabMultiplayer ? `TEAM LV.${hud.level}` : `LV.${hud.level}`}
              </span>
              <span className="truncate pl-1 text-cyan-300">
                {hud.xpInLevel}/{hud.xpNextLevel} XP
              </span>
            </div>
            <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full bg-cyan-400 transition-[width] duration-150"
                style={{ width: `${xpPct}%` }}
              />
            </div>
          </div>

          {/* Live 2P Head-to-Head Survival & XP VS Strip in Against Mode */}
          {isCompeteMode && topRival && (() => {
            const myAlive = hud.hp > 0 && overlay !== 'GAME_OVER';
            const myTime = hud.runTimeSec;
            const myXp = hud.xp;
            const rivalAlive = topRival.brawlStats ? (topRival.brawlStats.alive ?? topRival.brawlStats.hp > 0) : true;
            const rivalTime = topRival.brawlStats?.survivedSec ?? 0;
            const rivalXp = topRival.brawlStats?.xp ?? 0;
            const myRankAhead =
              myAlive !== rivalAlive
                ? myAlive
                  ? 1
                  : -1
                : myTime !== rivalTime
                ? myTime > rivalTime
                  ? 1
                  : -1
                : myXp > rivalXp
                ? 1
                : myXp < rivalXp
                ? -1
                : 0;
            return (
              <div className="flex shrink-0 items-center gap-2 rounded-xl border border-rose-500/40 bg-slate-950/90 px-2.5 py-1 text-[11px]">
                <div className="font-mono-num flex items-center gap-1 font-bold text-emerald-300">
                  <span>YOU</span>
                  <span>{formatMmSs(myTime)}</span>
                  <span className="text-cyan-300">{myXp.toLocaleString()} XP</span>
                </div>
                <span className="font-mono-num text-[10px] font-black text-rose-400">VS</span>
                <div className="font-mono-num flex items-center gap-1 font-bold text-rose-300">
                  <span className="max-w-[72px] truncate">{topRival.nickname}</span>
                  <span>{rivalAlive ? formatMmSs(rivalTime) : `${formatMmSs(rivalTime)} KO`}</span>
                  <span className="text-amber-300">{rivalXp.toLocaleString()} XP</span>
                </div>
                <span
                  className={`font-mono-num rounded px-1.5 py-0.5 text-[10px] font-black uppercase ${
                    myRankAhead > 0
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : myRankAhead < 0
                      ? 'bg-rose-500/20 text-rose-300'
                      : 'bg-amber-500/20 text-amber-300'
                  }`}
                >
                  {myRankAhead > 0 ? 'LEADING' : myRankAhead < 0 ? 'BEHIND' : 'TIED'}
                </span>
              </div>
            );
          })()}
        </div>

        {/* Action Controls */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            title={paused ? 'Resume [P]' : 'Pause [P]'}
            className="flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700/90 bg-slate-800/90 px-2.5 py-1.5 text-xs font-semibold text-slate-200 whitespace-nowrap transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-px hover:border-slate-500 hover:bg-slate-700 active:translate-y-0 active:scale-[0.98]"
          >
            {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            <span className="hidden lg:inline">{paused ? 'Resume' : 'Pause'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowLeaderboard((v) => !v)}
            title="Toggle Players Standings"
            className="flex cursor-pointer items-center gap-1 rounded-lg border border-slate-700/90 bg-slate-800/90 px-2.5 py-1.5 text-xs font-semibold text-slate-200 whitespace-nowrap transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-px hover:border-slate-500 hover:bg-slate-700 active:translate-y-0 active:scale-[0.98]"
          >
            <Users className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
            <span className="hidden xl:inline">Players</span>
            <span className="font-mono-num">({room.players.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setCleanVfx((v) => !v)}
            title={cleanVfx ? 'Switch to Normal Effects' : 'Reduce Friendly Visual Effects'}
            aria-label={cleanVfx ? 'Disable clean effects mode' : 'Enable clean effects mode'}
            className={`flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-px active:translate-y-0 active:scale-[0.98] ${
              cleanVfx
                ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25'
                : 'border-slate-700/90 bg-slate-800/90 text-slate-300 hover:border-slate-500 hover:bg-slate-700'
            }`}
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden xl:inline">{cleanVfx ? 'Clean VFX' : 'VFX'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleMute}
            aria-label={muted ? 'Unmute game audio' : 'Mute game audio'}
            title={muted ? 'Unmute Audio' : 'Mute Audio'}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-slate-700/90 bg-slate-800/90 text-slate-200 transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-px hover:border-slate-500 hover:bg-slate-700 active:translate-y-0 active:scale-[0.98]"
          >
            {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? 'Exit Fullscreen [F]' : 'Fullscreen [F]'}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            className={`flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-px active:translate-y-0 active:scale-[0.98] ${
              isFullscreen
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                : 'border-slate-700/90 bg-slate-800/90 text-slate-200 hover:border-slate-500 hover:bg-slate-700'
            }`}
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span className="hidden xl:inline">{isFullscreen ? 'Exit FS' : 'Full [F]'}</span>
          </button>

          {!isFullscreen && (
            <button
              type="button"
              onClick={() => setIsTheaterMode((v) => !v)}
              title={isTheaterMode ? 'Show App Sidebar' : 'Fill Browser Viewport'}
              className="hidden cursor-pointer items-center gap-1 rounded-lg border border-slate-700/90 bg-slate-800/90 px-2.5 py-1.5 text-xs font-semibold text-slate-300 whitespace-nowrap transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-px hover:border-slate-500 hover:bg-slate-700 active:translate-y-0 active:scale-[0.98] sm:flex"
            >
              <span>{isTheaterMode ? 'Dock' : 'Expand'}</span>
            </button>
          )}

          {isHost && (
            <button
              type="button"
              onClick={onFinishMatch}
              title="End Match & Show Podium"
              className="flex cursor-pointer items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1.5 text-xs font-bold text-slate-950 whitespace-nowrap shadow-sm transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-px hover:bg-emerald-400 active:translate-y-0 active:scale-[0.98]"
            >
              <Trophy className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">End &amp; Podium</span>
            </button>
          )}

          <button
            type="button"
            onClick={onLeaveRoom}
            title="Leave Room"
            className="flex cursor-pointer items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1.5 text-xs font-semibold text-rose-300 whitespace-nowrap transition-all duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-px hover:bg-rose-500/25 active:translate-y-0 active:scale-[0.98]"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden md:inline">Leave</span>
          </button>
        </div>
      </div>

      {/* Main Playfield + Collapsible Multiplayer Rail */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={containerRef}
          className="relative flex-1 overflow-hidden bg-slate-950"
          onPointerDown={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            pointerRef.current.pointerDown = true;
            pointerRef.current.active = true;
            pointerRef.current.joyOriginX = e.clientX - rect.left;
            pointerRef.current.joyOriginY = e.clientY - rect.top;
            pointerRef.current.screenX = pointerRef.current.joyOriginX;
            pointerRef.current.screenY = pointerRef.current.joyOriginY;
          }}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const sx = e.clientX - rect.left;
            const sy = e.clientY - rect.top;
            pointerRef.current.active = true;
            pointerRef.current.screenX = sx;
            pointerRef.current.screenY = sy;
            if (pointerRef.current.pointerDown) {
              pointerRef.current.joyDx = sx - pointerRef.current.joyOriginX;
              pointerRef.current.joyDy = sy - pointerRef.current.joyOriginY;
            } else {
              pointerRef.current.lastMovedAt = performance.now();
            }
          }}
          onPointerUp={() => {
            pointerRef.current.pointerDown = false;
            pointerRef.current.joyDx = 0;
            pointerRef.current.joyDy = 0;
          }}
          onPointerCancel={() => {
            pointerRef.current.pointerDown = false;
            pointerRef.current.joyDx = 0;
            pointerRef.current.joyDy = 0;
          }}
        >
          <canvas ref={canvasRef} className="block h-full w-full touch-none" />

          {!assetsReady && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/75 text-sm font-semibold text-emerald-300">
              Loading Monster Brawl Arena &amp; Sprites…
            </div>
          )}

          {/* Boss Health Bar & Overdrive / Omega Overdrive Banners at Top-Center */}
          {hud.omegaBanner ? (
            <div className="pointer-events-none absolute top-14 left-1/2 z-20 w-[min(560px,90%)] -translate-x-1/2 animate-bounce rounded-xl border border-red-400/80 bg-red-950/95 px-4 py-2 text-center shadow-2xl">
              <div className="font-display text-xs font-black tracking-wider text-red-200 sm:text-sm">
                OMEGA OVERDRIVE — MASSIVE BOSS PACKS &amp; EXPONENTIAL HEALTH UNLEASHED!
              </div>
            </div>
          ) : hud.overdriveBanner ? (
            <div className="pointer-events-none absolute top-14 left-1/2 z-20 w-[min(560px,90%)] -translate-x-1/2 animate-bounce rounded-xl border border-rose-500/70 bg-rose-950/90 px-4 py-2 text-center shadow-2xl">
              <div className="font-display text-xs font-black tracking-wider text-rose-300 sm:text-sm">
                {hud.megaBossPhase
                  ? 'MEGA BOSS FINALE — ALL NORMAL SPAWNS CLEARED, DEFEAT THE MEGA BOSS!'
                  : 'ENTER OVERDRIVE — COMPLETE 5 LEVEL UPGRADES TO SUMMON THE MEGA BOSS!'}
              </div>
            </div>
          ) : null}

          {hud.bossName && hud.bossMaxHp > 0 && (
            <div className="pointer-events-none absolute top-3 left-1/2 z-10 w-[min(380px,calc(100%-210px))] -translate-x-1/2 rounded-xl border border-amber-400/50 bg-slate-950/90 px-3 py-1.5 shadow-lg sm:px-4 sm:py-2">
              <div className="font-mono-num flex items-center justify-between gap-2 text-[11px] font-extrabold text-amber-300 sm:text-xs">
                <span className="flex min-w-0 items-center gap-1.5 truncate">
                  <Flame className="h-3.5 w-3.5 shrink-0 text-orange-400" aria-hidden="true" />
                  <span className="truncate">
                    {hud.finalBossPowers.length > 0 ? 'FINAL BOSS' : `BOSS${hud.bossCount > 1 ? ` ×${hud.bossCount}` : ''}`}: {hud.bossName}
                  </span>
                </span>
                <span className="shrink-0">
                  {hud.bossHp} / {hud.bossMaxHp}
                </span>
              </div>
              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-800 sm:h-2.5">
                <div
                  className="h-full bg-gradient-to-r from-amber-500 to-rose-500 transition-[width] duration-100"
                  style={{ width: `${Math.round((hud.bossHp / hud.bossMaxHp) * 100)}%` }}
                />
              </div>
              {hud.finalBossPowers.length > 0 && (
                <div className="font-mono-num mt-1 flex flex-wrap gap-1 text-[10px] font-bold text-rose-300">
                  <span>Powers:</span>
                  {hud.finalBossPowers.map((pw) => (
                    <span key={pw} className="rounded bg-rose-500/20 px-1.5 py-0.2 uppercase">
                      {pw.replace('_', ' ')}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Bottom-Left Controls Hint & Active Arsenal (kept clear of bottom-right Dash button) */}
          <div className="pointer-events-none absolute bottom-3 left-3 z-10 flex max-w-[calc(100%-10.5rem)] flex-col items-start gap-1.5">
            <div className="hidden rounded-xl border border-slate-700/80 bg-slate-950/85 px-2.5 py-1.5 text-[10px] text-slate-300 backdrop-blur-sm md:block">
              <span className="font-bold text-emerald-300">Move:</span> WASD/Drag ·{' '}
              <span className="font-bold text-sky-300">Aim:</span> Cursor ·{' '}
              <span className="font-bold text-cyan-300">Dash:</span> Space ·{' '}
              <span className="font-bold text-amber-300">Fullscreen:</span> F
              {isCollabMultiplayer
                ? ' · Collective Team XP'
                : isCompeteMode
                ? ' · Own-Map Survival + XP'
                : ''}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(abilitiesState) as AbilityId[])
                .filter((id) => abilitiesState[id] > 0)
                .map((id) => {
                  const def = ABILITY_CATALOG[id];
                  const lvl = abilitiesState[id];
                  const currentPerk = def.perks[lvl] || def.perks[def.maxLevel];
                  const isEvo = lvl >= def.maxLevel;
                  return (
                    <div
                      key={id}
                      className="font-mono-num flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950/90 px-2 py-1 text-[11px] font-bold shadow-xs"
                      style={{ color: def.color }}
                      title={`${def.name} Lv.${lvl}: ${currentPerk ? currentPerk.title + ' - ' + currentPerk.desc : def.tagline}`}
                    >
                      <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: def.color }} />
                      <span>{def.name.split(' ')[0]} Lv.{lvl}</span>
                      {currentPerk && (
                        <span className="hidden max-w-[96px] truncate text-[10px] font-normal text-slate-300 lg:inline">
                          · {currentPerk.title}
                        </span>
                      )}
                      {isEvo && (
                        <span className="rounded bg-amber-400/20 px-1 text-[9px] font-black text-amber-300">
                          EVO
                        </span>
                      )}
                    </div>
                  );
                })}
              {getActiveSynergies(abilitiesState).map((syn) => (
                <div
                  key={syn.id}
                  className="font-mono-num flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-black shadow-xs"
                  style={{
                    color: syn.color,
                    borderColor: `${syn.color}88`,
                    backgroundColor: `${syn.color}1f`,
                  }}
                  title={syn.desc}
                >
                  <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>SYNERGY: {syn.name}</span>
                </div>
              ))}
              {activeTradeoffs.map((tid) => {
                const mod = TRADEOFF_UPGRADES[tid];
                return (
                  <div
                    key={tid}
                    className="font-mono-num flex items-center gap-1 rounded-lg border border-amber-500/50 bg-amber-500/15 px-2 py-1 text-[10px] font-bold text-amber-200 shadow-xs"
                    title={`${mod.upside} / ${mod.drawback}`}
                  >
                    <span>PACT: {mod.name}</span>
                  </div>
                );
              })}
              {activeWildcards.map((wid) => {
                const w = WILDCARD_UPGRADES[wid];
                return (
                  <div
                    key={wid}
                    className="font-mono-num flex items-center gap-1 rounded-lg border border-fuchsia-400/60 bg-fuchsia-500/20 px-2 py-1 text-[10px] font-black text-fuchsia-200 shadow-xs"
                    title={w.chaosDesc}
                  >
                    <Zap className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>WILD: {w.name}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Bottom-Right Touch Dash Button */}
          <button
            type="button"
            onClick={handleTriggerDash}
            disabled={hud.dashCooldownRatio > 0}
            className="font-mono-num absolute right-3 bottom-3 z-10 flex h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-cyan-400/50 bg-slate-900/90 px-3 text-xs font-extrabold text-cyan-300 shadow-lg backdrop-blur hover:bg-slate-800 disabled:opacity-50 sm:right-4 sm:bottom-4 sm:h-11 sm:px-4"
          >
            <Shield className="h-4 w-4" aria-hidden="true" />
            <span>
              {hud.dashCooldownRatio > 0
                ? `Dash ${(hud.dashCooldownRatio * DASH_COOLDOWN_SEC).toFixed(1)}s`
                : 'Dash [Space]'}
            </span>
          </button>

          {/* PAUSED BANNER */}
          {paused && overlay === 'PLAYING' && (
            <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950/70 p-3 backdrop-blur-xs">
              <div className="rounded-2xl border border-slate-700 bg-slate-900 p-5 text-center shadow-2xl">
                <div className="font-display text-xl font-extrabold text-white">Arena Paused</div>
                <p className="mt-1 text-xs text-slate-400">
                  Press P or click Resume to jump back in (Esc opens Study Notes).
                </p>
                <div className="mt-4 flex justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPaused(false)}
                    className="cursor-pointer rounded-lg bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950"
                  >
                    Resume Battle
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* STARTER PICK OR LEVEL-UP 3-CARD ABILITY / PACT / WILD CARD DRAFT */}
          {(overlay === 'STARTER_PICK' || overlay === 'LEVEL_UP') && (
            <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/80 p-3 backdrop-blur-sm sm:p-4">
              <div className="max-h-[92dvh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-amber-400/40 bg-slate-900 p-4 shadow-2xl sm:p-5">
                <div className="text-center">
                  <div className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-amber-300">
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {overlay === 'STARTER_PICK'
                        ? `Prepare for Monster Brawl (${diffProfile.label})`
                        : `Level ${hud.level} Upgrade Unlocked`}
                    </span>
                  </div>
                  <h2 className="font-display mt-1 text-xl font-extrabold text-white">
                    {overlay === 'STARTER_PICK'
                      ? 'Choose Your Starting Weapon (Press 1, 2, or 3)'
                      : 'Pick an Upgrade, Trade-Off Pact, or Wild Card (Press 1, 2, or 3)'}
                  </h2>
                  <p className="mt-1 text-xs text-slate-400">
                    {overlay === 'STARTER_PICK'
                      ? 'Balance Single-Target Boss Slayers and Crowd-Control Horde Breakers to survive incoming waves.'
                      : 'Weigh Single-Target vs Crowd Control, bold Trade-Off Pacts, and chaotic Wild Cards.'}
                  </p>
                  {coopScale.playerCount > 1 && (
                    <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-300">
                      <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {isCollabMultiplayer && coopChannel?.isRealtimeServer
                          ? 'Arena paused — battle resumes once every teammate is ready!'
                          : isCompeteMode
                          ? 'Sanctuary Shield active — your rival is still fighting!'
                          : 'Sanctuary Shield active while teammates keep fighting!'}
                      </span>
                    </div>
                  )}
                </div>

                <div className="mt-5 grid gap-3 sm:grid-cols-3">
                  {upgradeOptions.map((opt, idx) => {
                    if (opt.kind === 'tradeoff') {
                      const mod = TRADEOFF_UPGRADES[opt.modId];
                      return (
                        <button
                          key={`tradeoff:${mod.id}`}
                          type="button"
                          onClick={() => applyUpgradeOption(opt)}
                          className="group flex cursor-pointer flex-col justify-between rounded-xl border border-amber-500/60 bg-gradient-to-b from-amber-950/35 to-slate-950/95 p-4 text-left shadow-[0_0_18px_rgba(245,158,11,0.14)] transition-all hover:-translate-y-0.5 hover:border-amber-300"
                        >
                          <div>
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-mono-num rounded bg-amber-500/20 px-1.5 py-0.5 text-[11px] font-extrabold text-amber-300">
                                [{idx + 1}] TRADE-OFF PACT
                              </span>
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-300">
                                {mod.roleTag}
                              </span>
                            </div>
                            <div className="font-display mt-2.5 text-base font-extrabold text-white group-hover:text-amber-200">
                              {mod.name}
                            </div>
                            <div className="mt-3 space-y-2">
                              <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-2">
                                <div className="text-[10px] font-black uppercase tracking-wider text-emerald-300">
                                  Upside
                                </div>
                                <div className="mt-0.5 text-xs font-bold text-emerald-100">
                                  {mod.upside}
                                </div>
                              </div>
                              <div className="rounded-lg border border-rose-500/45 bg-rose-500/10 px-2.5 py-2">
                                <div className="text-[10px] font-black uppercase tracking-wider text-rose-300">
                                  Drawback Cost
                                </div>
                                <div className="mt-0.5 text-xs font-bold text-rose-200">
                                  {mod.drawback}
                                </div>
                              </div>
                            </div>
                          </div>
                          <div className="mt-4 flex items-center justify-between border-t border-slate-800/80 pt-2.5 text-xs font-bold text-amber-300">
                            <span>Accept Pact [Press {idx + 1}]</span>
                            <span className="text-[11px] text-slate-400">Permanent</span>
                          </div>
                        </button>
                      );
                    }

                    if (opt.kind === 'wildcard') {
                      const wild = WILDCARD_UPGRADES[opt.wildId];
                      return (
                        <button
                          key={`wild:${wild.id}`}
                          type="button"
                          onClick={() => applyUpgradeOption(opt)}
                          className="group flex cursor-pointer flex-col justify-between rounded-xl border border-fuchsia-400/75 bg-gradient-to-b from-fuchsia-950/45 via-violet-950/30 to-slate-950/95 p-4 text-left shadow-[0_0_24px_rgba(217,70,239,0.22)] transition-all hover:-translate-y-0.5 hover:border-fuchsia-300"
                        >
                          <div>
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-mono-num rounded bg-fuchsia-500/25 px-1.5 py-0.5 text-[11px] font-black text-fuchsia-200">
                                [{idx + 1}] WILD CARD
                              </span>
                              <span className="flex items-center gap-1 rounded-full bg-cyan-400/20 px-2 py-0.5 text-[9px] font-black uppercase tracking-wider text-cyan-200">
                                <Zap className="h-3 w-3" /> CHAOS
                              </span>
                            </div>
                            <div className="font-display mt-2.5 text-base font-extrabold text-white group-hover:text-fuchsia-200">
                              {wild.name}
                            </div>
                            <div className="mt-1 text-[10px] font-black uppercase tracking-wider text-fuchsia-300">
                              {wild.flair}
                            </div>
                            <div className="mt-3 rounded-lg border border-fuchsia-500/40 bg-slate-900/90 p-3">
                              <p className="text-xs leading-relaxed font-semibold text-fuchsia-100">
                                {wild.chaosDesc}
                              </p>
                            </div>
                          </div>
                          <div className="mt-4 flex items-center justify-between border-t border-fuchsia-900/50 pt-2.5 text-xs font-bold text-fuchsia-300">
                            <span>Unleash Chaos [Press {idx + 1}]</span>
                            <span className="text-[11px] text-cyan-300">Wild Mod</span>
                          </div>
                        </button>
                      );
                    }

                    const id = opt.abilityId;
                    const def = ABILITY_CATALOG[id];
                    const curLvl = abilitiesState[id] || 0;
                    const nextLvl = curLvl + 1;
                    const perk = def.perks[nextLvl] || def.perks[def.maxLevel];
                    const isEvolution = Boolean(perk?.isEvolution || nextLvl >= def.maxLevel);
                    const matchingSynergy = WEAPON_SYNERGIES.find((syn) => {
                      if (!syn.pair.includes(id)) return false;
                      const partner = syn.pair[0] === id ? syn.pair[1] : syn.pair[0];
                      return (abilitiesState[partner] || 0) >= 1;
                    });
                    const synergyPartner = matchingSynergy
                      ? matchingSynergy.pair[0] === id
                        ? matchingSynergy.pair[1]
                        : matchingSynergy.pair[0]
                      : null;
                    const activatesNow = Boolean(
                      matchingSynergy &&
                        synergyPartner &&
                        nextLvl >= 2 &&
                        (abilitiesState[synergyPartner] || 0) >= 2 &&
                        curLvl < 2
                    );
                    const roleLabel =
                      def.role === 'single'
                        ? 'SINGLE-TARGET'
                        : def.role === 'aoe'
                        ? 'CROWD CONTROL'
                        : 'UTILITY';
                    const roleClass =
                      def.role === 'single'
                        ? 'bg-rose-500/20 text-rose-200 border-rose-500/40'
                        : def.role === 'aoe'
                        ? 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40'
                        : 'bg-purple-500/20 text-purple-200 border-purple-500/40';

                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => applyUpgradeOption(opt)}
                        className={`group flex cursor-pointer flex-col justify-between rounded-xl border p-4 text-left transition-all hover:-translate-y-0.5 ${
                          isEvolution
                            ? 'border-amber-400/80 bg-gradient-to-b from-amber-950/30 to-slate-950/95 shadow-[0_0_20px_rgba(251,191,36,0.16)] hover:border-amber-300'
                            : 'border-slate-700/80 bg-slate-950/90 hover:border-slate-500'
                        }`}
                      >
                        <div>
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span
                              className="font-mono-num rounded px-1.5 py-0.5 text-[11px] font-extrabold"
                              style={{ backgroundColor: def.accentBg, color: def.color }}
                            >
                              [{idx + 1}] {curLvl === 0 ? 'NEW WEAPON' : `Lv.${curLvl} → ${nextLvl}`}
                            </span>
                            <div className="flex items-center gap-1">
                              {def.aimType !== 'utility' && (
                                <span
                                  className={`rounded border px-1.5 py-0.5 text-[9px] font-black uppercase ${
                                    def.aimType === 'cursor'
                                      ? 'border-cyan-500/40 bg-cyan-500/20 text-cyan-200'
                                      : def.aimType === 'movement'
                                      ? 'border-lime-500/40 bg-lime-500/20 text-lime-200'
                                      : 'border-slate-600/60 bg-slate-800 text-slate-300'
                                  }`}
                                >
                                  {def.aimType === 'cursor'
                                    ? 'CURSOR AIM'
                                    : def.aimType === 'movement'
                                    ? 'MOVE AIM'
                                    : 'AUTO-AIM'}
                                </span>
                              )}
                              {isEvolution ? (
                                <span className="flex items-center gap-1 rounded-full bg-amber-400/20 px-2 py-0.5 text-[10px] font-black uppercase tracking-wider text-amber-300">
                                  <Sparkles className="h-3 w-3" /> EVO
                                </span>
                              ) : (
                                <span className={`rounded border px-1.5 py-0.5 text-[9px] font-black uppercase ${roleClass}`}>
                                  {roleLabel}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="font-display mt-2.5 text-base font-extrabold text-white group-hover:text-amber-200">
                            {def.name}
                          </div>
                          <p className="mt-1 text-[11px] leading-tight text-slate-400">
                            {def.tagline}
                          </p>

                          {/* Perk / New Ability unlocked at this level */}
                          {perk && (
                            <div className="mt-3 rounded-lg border border-slate-700/80 bg-slate-900/90 p-2.5">
                              <div className="flex items-center gap-1.5 text-xs font-bold text-amber-300">
                                <Zap className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                                <span>★ {perk.title}</span>
                              </div>
                              <p className="mt-1 text-[11px] leading-relaxed text-slate-200">
                                {perk.desc}
                              </p>
                            </div>
                          )}

                          {matchingSynergy && synergyPartner && (
                            <div
                              className="mt-2 rounded-lg border px-2.5 py-1.5 text-[10px] font-bold"
                              style={{
                                color: matchingSynergy.color,
                                borderColor: `${matchingSynergy.color}66`,
                                backgroundColor: `${matchingSynergy.color}15`,
                              }}
                            >
                              <div className="flex items-center gap-1">
                                <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                                <span>
                                  {activatesNow ? 'UNLOCKS SYNERGY' : `Synergy w/ ${ABILITY_CATALOG[synergyPartner].name.split(' ')[0]}`}: {matchingSynergy.name}
                                </span>
                              </div>
                            </div>
                          )}
                        </div>

                        <div
                          className="mt-4 flex items-center justify-between border-t border-slate-800/80 pt-2.5 text-xs font-bold"
                          style={{ color: def.color }}
                        >
                          <span>
                            {overlay === 'STARTER_PICK'
                              ? `Equip [Press ${idx + 1}]`
                              : `Upgrade [Press ${idx + 1}]`}
                          </span>
                          <span className="text-[11px] text-slate-400">
                            Max Lv.{def.maxLevel}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* LEVEL-UP QUESTION GATE */}
          {overlay === 'LEVEL_UP_QUIZ' && activeQuestion && (
            <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/85 p-3 backdrop-blur-sm sm:p-4">
              <div className="max-h-[92dvh] w-full max-w-4xl overflow-y-auto rounded-3xl border border-emerald-400/45 bg-slate-900 p-4 shadow-2xl sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold sm:text-sm">
                  <span className="flex items-center gap-2 uppercase tracking-wider text-amber-300">
                    <Zap className="h-4 w-4" aria-hidden="true" />
                    {isCollabMultiplayer
                      ? `Team Level ${hud.level} Reached! Everybody Answers Together`
                      : `Level ${hud.level} Reached! Answer to Unlock Upgrade`}
                  </span>
                  <span className="flex flex-wrap items-center justify-end gap-2 text-slate-400">
                    <span className="font-mono-num text-emerald-300/90">
                      {getAdaptiveStageLabel(activePresentation.stage, questionFormat === 'adaptive')} ({activePresentation.score}/100)
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{renderRichInline(activeQuestion.section, { hideHighlights: true })}</span>
                  </span>
                </div>

                {coopScale.playerCount > 1 && (
                  <div className="mt-2.5 flex items-center gap-1.5 text-xs font-semibold text-cyan-300">
                    <Shield className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {isCollabMultiplayer && coopChannel?.isRealtimeServer
                        ? 'Collective XP filled — monsters are paused while the team answers together.'
                        : isCompeteMode
                        ? 'Separate Map — your arena and survival timer pause cleanly while you answer.'
                        : 'Sanctuary Shield active — your hero is protected while you answer.'}
                    </span>
                  </div>
                )}

                <div className="mt-3 rounded-2xl border border-slate-700 bg-slate-950 p-4 sm:p-5">
                  <h3 className="font-display text-lg font-bold leading-snug text-white sm:text-2xl">
                    {renderRichInline(activeQuestion.question, { hideHighlights: true })}
                  </h3>
                </div>

                {!answerFeedback ? (
                  activePresentation.mode === 'mcq' && activeQuestion.choices?.length ? (
                    <div className="mt-4 space-y-3">
                      <div className="text-xs font-semibold text-slate-400">
                        Select an answer (Press keys 1–4):
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2 sm:gap-4">
                        {activeQuestion.choices.map((choice, idx) => {
                          const optionNum = idx + 1;
                          const optionStyles = [
                            'border-rose-500/40 hover:border-rose-400 hover:bg-rose-500/15',
                            'border-sky-500/40 hover:border-sky-400 hover:bg-sky-500/15',
                            'border-amber-500/40 hover:border-amber-400 hover:bg-amber-500/15',
                            'border-emerald-500/40 hover:border-emerald-400 hover:bg-emerald-500/15',
                          ][idx % 4];
                          return (
                            <button
                              key={`${idx}:${choice}`}
                              type="button"
                              disabled={submittingAnswer}
                              onClick={() =>
                                void submitAnswerChoice(choice, { answerMode: 'mcq', stageTested: 1 })
                              }
                              className={`flex cursor-pointer items-center gap-3 rounded-2xl border bg-slate-950 px-3.5 py-3 text-left text-sm font-semibold text-white transition-colors disabled:opacity-50 sm:px-5 sm:py-4 sm:text-base ${optionStyles}`}
                            >
                              <span className="font-mono-num flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-800 text-sm font-extrabold text-slate-200 sm:h-10 sm:w-10">
                                {optionNum}
                              </span>
                              <span className="flex-1 text-sm leading-snug sm:text-base">{renderRichInline(choice, { hideHighlights: true })}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : activePresentation.mode === 'blank' && activePresentation.challenge ? (
                    <form
                      onSubmit={(e: FormEvent) => {
                        e.preventDefault();
                        const ch = activePresentation.challenge;
                        if (!ch) return;
                        const parts = ch.blanks.map((_, i) => (blankInputs[i] || '').trim());
                        if (parts.some((p) => !p)) return;
                        void submitAnswerChoice(parts.join(' / '), {
                          answerMode: 'blank',
                          blankParts: parts,
                          stageTested: 2,
                        });
                      }}
                      className="mt-4 space-y-4"
                    >
                      <div className="text-xs font-semibold text-slate-400">
                        Fill in the missing term{activePresentation.challenge.blanks.length > 1 ? 's' : ''} and press Enter:
                      </div>
                      <div className="rounded-2xl border border-slate-700 bg-slate-950 px-4 py-4 text-base leading-relaxed text-slate-100 sm:px-5 sm:text-lg">
                        {activePresentation.challenge.segments.map((seg, sIdx) =>
                          seg.isBlank && typeof seg.blankIndex === 'number' ? (
                            <input
                              key={`b-${sIdx}`}
                              type="text"
                              autoFocus={seg.blankIndex === 0}
                              value={blankInputs[seg.blankIndex] || ''}
                              onChange={(e) => {
                                const bIdx = seg.blankIndex as number;
                                const val = e.target.value;
                                setBlankInputs((prev) => {
                                  const next = [...prev];
                                  next[bIdx] = val;
                                  return next;
                                });
                              }}
                              placeholder={seg.text}
                              size={Math.max(8, Math.min(26, seg.text.length + 4))}
                              className="mx-1 my-1 inline-block rounded-lg border border-amber-400/70 bg-slate-900 px-2.5 py-1 text-base font-semibold text-white outline-none focus:border-emerald-400 sm:text-lg"
                            />
                          ) : (
                            <span key={`t-${sIdx}`}>{seg.text}</span>
                          )
                        )}
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="submit"
                          disabled={
                            submittingAnswer ||
                            activePresentation.challenge.blanks.some((_, i) => !(blankInputs[i] || '').trim())
                          }
                          className="cursor-pointer rounded-xl bg-emerald-500 px-6 py-3 text-sm font-bold text-slate-950 disabled:opacity-50"
                        >
                          {submittingAnswer ? 'Checking…' : 'Submit Answer'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <form
                      onSubmit={(e: FormEvent) => {
                        e.preventDefault();
                        void submitAnswerChoice(typedAnswer, {
                          answerMode: 'typed',
                          stageTested: Math.max(3, activePresentation.stage) as AdaptiveStage,
                        });
                      }}
                      className="mt-5 space-y-4"
                    >
                      <input
                        type="text"
                        autoFocus
                        value={typedAnswer}
                        onChange={(e) => setTypedAnswer(e.target.value)}
                        placeholder="Type your answer and press Enter…"
                        className="w-full rounded-2xl border border-slate-700 bg-slate-950 px-5 py-4 text-base text-white outline-none focus:border-emerald-400 sm:text-lg"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="submit"
                          disabled={submittingAnswer || !typedAnswer.trim()}
                          className="cursor-pointer rounded-xl bg-emerald-500 px-6 py-3 text-sm font-bold text-slate-950 disabled:opacity-50"
                        >
                          {submittingAnswer ? 'Checking…' : 'Submit Answer'}
                        </button>
                      </div>
                    </form>
                  )
                ) : (
                  <div className="mt-5 space-y-4">
                    <div
                      className={`rounded-2xl border p-5 text-base ${
                        answerFeedback.correct
                          ? 'border-emerald-500 bg-emerald-500/15 text-emerald-200'
                          : 'border-rose-500 bg-rose-500/15 text-rose-200'
                      }`}
                    >
                      <div className="font-extrabold">
                        {answerFeedback.correct
                          ? (() => {
                              const qHeal = getQuizHealAmount(difficulty);
                              const healLabel = qHeal > 0 ? `+${qHeal} HP` : '0 HP Heal (Impossible)';
                              return `Correct! Upgrade unlocked (${healLabel} · Streak ${answerFeedback.streak})`;
                            })()
                          : `Incorrect`}
                      </div>
                      {answerFeedback.masteryDelta && (
                        <div className="font-mono-num mt-1.5 text-xs font-semibold text-slate-200">
                          Mastery: {answerFeedback.masteryDelta.prevScore} → {answerFeedback.masteryDelta.nextScore}{' '}
                          ({answerFeedback.masteryDelta.delta >= 0 ? '+' : ''}
                          {answerFeedback.masteryDelta.delta}) ·{' '}
                          {getAdaptiveStageLabel(answerFeedback.masteryDelta.nextStage, questionFormat === 'adaptive')}
                        </div>
                      )}
                      {answerFeedback.officialAnswer && (
                        <div className="mt-2 rounded-xl border border-white/15 bg-slate-950/60 px-3.5 py-2.5 text-sm font-medium text-slate-100">
                          <span className="font-extrabold text-amber-300">Official Answer: </span>
                          <span>{renderRichInline(answerFeedback.officialAnswer, { hideHighlights: true })}</span>
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap justify-end gap-3">
                      {!answerFeedback.correct ? (
                        <>
                          <button
                            type="button"
                            onClick={continueAfterQuiz}
                            className="cursor-pointer rounded-xl border border-slate-700 px-5 py-3 text-sm font-semibold text-slate-300 hover:bg-slate-800"
                          >
                            Skip Upgrade
                          </button>
                          <button
                            type="button"
                            autoFocus
                            onClick={retryLevelUpQuestion}
                            className="cursor-pointer rounded-xl bg-amber-400 px-6 py-3 text-sm font-extrabold text-slate-950 hover:bg-amber-300"
                          >
                            Try Next Question [Enter]
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          autoFocus
                          onClick={continueAfterQuiz}
                          className="cursor-pointer rounded-xl bg-emerald-500 px-6 py-3 text-sm font-extrabold text-slate-950 hover:bg-emerald-400"
                        >
                          Pick Your Upgrade → [Enter]
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TEAM SYNCHRONIZATION WAIT MODAL */}
          {overlay === 'TEAM_WAIT' && (() => {
            const simSnap = simRef.current;
            const currentEpoch = Math.max(simSnap.teamQuizEpoch, simSnap.localTeamQuizEpoch);
            const connectedPeers = room.players.filter((p) => p.connected);
            const readyCount = connectedPeers.filter((p) => {
              if (teamWaitKind === 'starter') {
                return Boolean(simSnap.teamStarterReadyPlayers[p.id]);
              }
              if (p.id === playerId) return true;
              const rh = remoteHeroesRef.current.get(p.id);
              if (rh && rh.hp <= 0) return true;
              return (simSnap.teamReadyPlayers[p.id] || 0) >= currentEpoch;
            }).length;

            return (
              <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/85 p-3 backdrop-blur-sm sm:p-4">
                <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-3xl border border-cyan-400/45 bg-slate-900 p-4 shadow-2xl sm:p-5">
                  <div className="flex items-center justify-between gap-2 text-xs font-extrabold uppercase tracking-wider text-cyan-300">
                    <span className="flex items-center gap-1.5">
                      <Users className="h-4 w-4" aria-hidden="true" />
                      {teamWaitKind === 'starter' ? 'Choose Starting Weapons' : 'Collective Team Quiz'}
                    </span>
                    <span className="font-mono-num rounded bg-cyan-500/15 px-2 py-0.5 text-cyan-200">
                      {readyCount}/{connectedPeers.length} Ready
                    </span>
                  </div>

                  <h2 className="font-display mt-2 text-2xl font-extrabold text-white">
                    Waiting for Teammates…
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-300">
                    {teamWaitKind === 'starter'
                      ? 'The arena is paused until everyone picks their starting weapon so your squad starts together.'
                      : 'Combat is paused while teammates finish answering the group question and picking their upgrade.'}
                  </p>

                  <div className="mt-4 space-y-2">
                    {connectedPeers.map((p) => {
                      const rh = p.id === playerId ? null : remoteHeroesRef.current.get(p.id);
                      const isKo = p.id !== playerId && Boolean(rh && rh.hp <= 0);
                      const isDone =
                        teamWaitKind === 'starter'
                          ? Boolean(simSnap.teamStarterReadyPlayers[p.id])
                          : p.id === playerId ||
                            isKo ||
                            (simSnap.teamReadyPlayers[p.id] || 0) >= currentEpoch;

                      return (
                        <div
                          key={p.id}
                          className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-sm ${
                            isDone
                              ? 'border-emerald-500/45 bg-emerald-500/10 text-emerald-100'
                              : 'border-amber-500/40 bg-slate-950/90 text-slate-200'
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            {isDone ? (
                              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                            ) : (
                              <Clock className="h-4 w-4 shrink-0 animate-pulse text-amber-400" aria-hidden="true" />
                            )}
                            <span className="font-bold">
                              {p.nickname}
                              {p.id === playerId ? ' (You)' : ''}
                            </span>
                          </div>
                          <span
                            className={`font-mono-num text-xs font-extrabold ${
                              isKo
                                ? 'text-rose-300'
                                : isDone
                                ? 'text-emerald-300'
                                : 'text-amber-300'
                            }`}
                          >
                            {isKo
                              ? 'KO (Spectating)'
                              : isDone
                              ? 'Ready'
                              : teamWaitKind === 'starter'
                              ? 'Picking Weapon…'
                              : 'Answering Quiz…'}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {isHost && (
                    <div className="mt-5 flex justify-end border-t border-slate-800 pt-4">
                      <button
                        type="button"
                        onClick={handleHostForceResumeTeam}
                        className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-amber-300"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Resume Battle Now</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* REVIVE QUESTION TRIAL */}
          {overlay === 'REVIVE_QUIZ' && activeQuestion && (
            <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/90 p-3 backdrop-blur-sm sm:p-4">
              <div className="max-h-[92dvh] w-full max-w-4xl overflow-y-auto rounded-3xl border border-emerald-400/50 bg-slate-900 p-4 shadow-2xl sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold sm:text-sm">
                  <span className="flex items-center gap-2 uppercase tracking-wider text-emerald-300">
                    <Heart className="h-4 w-4" aria-hidden="true" />
                    {isCollabMultiplayer ? 'Team Revive Trial' : 'Second Wind Revive'}
                  </span>
                  <span className="font-mono-num rounded-lg bg-emerald-500/20 px-2.5 py-1 text-emerald-300">
                    {reviveCorrectCount} / {reviveTargetCount} Correct
                  </span>
                </div>

                <div className="mt-2.5 h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full bg-emerald-400 transition-[width] duration-200"
                    style={{
                      width: `${Math.min(100, Math.round((reviveCorrectCount / Math.max(1, reviveTargetCount)) * 100))}%`,
                    }}
                  />
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                  <span>
                    Answer {reviveTargetCount} questions correctly to return to the arena at 70% HP.
                  </span>
                  <span className="flex shrink-0 items-center gap-2 pl-2">
                    <span className="font-mono-num text-emerald-300/90">
                      {getAdaptiveStageLabel(activePresentation.stage, questionFormat === 'adaptive')} ({activePresentation.score}/100)
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{renderRichInline(activeQuestion.section, { hideHighlights: true })}</span>
                  </span>
                </div>

                <div className="mt-3 rounded-2xl border border-slate-700 bg-slate-950 p-4 sm:p-5">
                  <h3 className="font-display text-lg font-bold leading-snug text-white sm:text-2xl">
                    {renderRichInline(activeQuestion.question, { hideHighlights: true })}
                  </h3>
                </div>

                {!answerFeedback ? (
                  activePresentation.mode === 'mcq' && activeQuestion.choices?.length ? (
                    <div className="mt-4 space-y-3">
                      <div className="text-xs font-semibold text-slate-400">
                        Select an answer (Press keys 1–4):
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2 sm:gap-4">
                        {activeQuestion.choices.map((choice, idx) => {
                          const optionNum = idx + 1;
                          const optionStyles = [
                            'border-rose-500/40 hover:border-rose-400 hover:bg-rose-500/15',
                            'border-sky-500/40 hover:border-sky-400 hover:bg-sky-500/15',
                            'border-amber-500/40 hover:border-amber-400 hover:bg-amber-500/15',
                            'border-emerald-500/40 hover:border-emerald-400 hover:bg-emerald-500/15',
                          ][idx % 4];
                          return (
                            <button
                              key={`${idx}:${choice}`}
                              type="button"
                              disabled={submittingAnswer}
                              onClick={() =>
                                void submitAnswerChoice(choice, { answerMode: 'mcq', stageTested: 1 })
                              }
                              className={`flex cursor-pointer items-center gap-3 rounded-2xl border bg-slate-950 px-3.5 py-3 text-left text-sm font-semibold text-white transition-colors disabled:opacity-50 sm:px-5 sm:py-4 sm:text-base ${optionStyles}`}
                            >
                              <span className="font-mono-num flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-800 text-sm font-extrabold text-slate-200 sm:h-10 sm:w-10">
                                {optionNum}
                              </span>
                              <span className="flex-1 text-sm leading-snug sm:text-base">{renderRichInline(choice, { hideHighlights: true })}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : activePresentation.mode === 'blank' && activePresentation.challenge ? (
                    <form
                      onSubmit={(e: FormEvent) => {
                        e.preventDefault();
                        const ch = activePresentation.challenge;
                        if (!ch) return;
                        const parts = ch.blanks.map((_, i) => (blankInputs[i] || '').trim());
                        if (parts.some((p) => !p)) return;
                        void submitAnswerChoice(parts.join(' / '), {
                          answerMode: 'blank',
                          blankParts: parts,
                          stageTested: 2,
                        });
                      }}
                      className="mt-4 space-y-4"
                    >
                      <div className="text-xs font-semibold text-slate-400">
                        Fill in the missing term{activePresentation.challenge.blanks.length > 1 ? 's' : ''} and press Enter:
                      </div>
                      <div className="rounded-2xl border border-slate-700 bg-slate-950 px-4 py-4 text-base leading-relaxed text-slate-100 sm:px-5 sm:text-lg">
                        {activePresentation.challenge.segments.map((seg, sIdx) =>
                          seg.isBlank && typeof seg.blankIndex === 'number' ? (
                            <input
                              key={`rb-${sIdx}`}
                              type="text"
                              autoFocus={seg.blankIndex === 0}
                              value={blankInputs[seg.blankIndex] || ''}
                              onChange={(e) => {
                                const bIdx = seg.blankIndex as number;
                                const val = e.target.value;
                                setBlankInputs((prev) => {
                                  const next = [...prev];
                                  next[bIdx] = val;
                                  return next;
                                });
                              }}
                              placeholder={seg.text}
                              size={Math.max(8, Math.min(26, seg.text.length + 4))}
                              className="mx-1 my-1 inline-block rounded-lg border border-amber-400/70 bg-slate-900 px-2.5 py-1 text-base font-semibold text-white outline-none focus:border-emerald-400 sm:text-lg"
                            />
                          ) : (
                            <span key={`rt-${sIdx}`}>{seg.text}</span>
                          )
                        )}
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="submit"
                          disabled={
                            submittingAnswer ||
                            activePresentation.challenge.blanks.some((_, i) => !(blankInputs[i] || '').trim())
                          }
                          className="cursor-pointer rounded-xl bg-emerald-500 px-6 py-3 text-sm font-bold text-slate-950 disabled:opacity-50"
                        >
                          {submittingAnswer ? 'Checking…' : 'Submit Answer'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <form
                      onSubmit={(e: FormEvent) => {
                        e.preventDefault();
                        void submitAnswerChoice(typedAnswer, {
                          answerMode: 'typed',
                          stageTested: Math.max(3, activePresentation.stage) as AdaptiveStage,
                        });
                      }}
                      className="mt-5 space-y-4"
                    >
                      <input
                        type="text"
                        autoFocus
                        value={typedAnswer}
                        onChange={(e) => setTypedAnswer(e.target.value)}
                        placeholder="Type your answer and press Enter…"
                        className="w-full rounded-2xl border border-slate-700 bg-slate-950 px-5 py-4 text-base text-white outline-none focus:border-emerald-400 sm:text-lg"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="submit"
                          disabled={submittingAnswer || !typedAnswer.trim()}
                          className="cursor-pointer rounded-xl bg-emerald-500 px-6 py-3 text-sm font-bold text-slate-950 disabled:opacity-50"
                        >
                          {submittingAnswer ? 'Checking…' : 'Submit Answer'}
                        </button>
                      </div>
                    </form>
                  )
                ) : (
                  <div className="mt-5 space-y-4">
                    <div
                      className={`rounded-2xl border p-5 text-base ${
                        answerFeedback.correct
                          ? 'border-emerald-500 bg-emerald-500/15 text-emerald-200'
                          : 'border-rose-500 bg-rose-500/15 text-rose-200'
                      }`}
                    >
                      <div className="font-extrabold">
                        {answerFeedback.correct
                          ? reviveCorrectCount >= reviveTargetCount
                            ? `Revive Trial Complete (${reviveTargetCount}/${reviveTargetCount})!`
                            : `Correct! (${reviveCorrectCount}/${reviveTargetCount} toward Revive)`
                          : 'Incorrect'}
                      </div>
                      {answerFeedback.masteryDelta && (
                        <div className="font-mono-num mt-1.5 text-xs font-semibold text-slate-200">
                          Mastery: {answerFeedback.masteryDelta.prevScore} → {answerFeedback.masteryDelta.nextScore}{' '}
                          ({answerFeedback.masteryDelta.delta >= 0 ? '+' : ''}
                          {answerFeedback.masteryDelta.delta}) ·{' '}
                          {getAdaptiveStageLabel(answerFeedback.masteryDelta.nextStage, questionFormat === 'adaptive')}
                        </div>
                      )}
                      {answerFeedback.officialAnswer && (
                        <div className="mt-2 rounded-xl border border-white/15 bg-slate-950/60 px-3.5 py-2.5 text-sm font-medium text-slate-100">
                          <span className="font-extrabold text-amber-300">Official Answer: </span>
                          <span>{renderRichInline(answerFeedback.officialAnswer, { hideHighlights: true })}</span>
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveQuestion(null);
                          setAnswerFeedback(null);
                          setOverlay('GAME_OVER');
                        }}
                        className="cursor-pointer rounded-xl border border-slate-700 px-5 py-3 text-sm font-semibold text-slate-300 hover:bg-slate-800"
                      >
                        Cancel
                      </button>
                      {reviveCorrectCount >= reviveTargetCount ? (
                        <button
                          type="button"
                          autoFocus
                          onClick={completeRevive}
                          className="cursor-pointer rounded-xl bg-emerald-500 px-6 py-3 text-sm font-extrabold text-slate-950 hover:bg-emerald-400"
                        >
                          Revive &amp; Return to Battle! [Enter]
                        </button>
                      ) : (
                        <button
                          type="button"
                          autoFocus
                          onClick={nextReviveQuestion}
                          className="cursor-pointer rounded-xl bg-amber-400 px-6 py-3 text-sm font-extrabold text-slate-950 hover:bg-amber-300"
                        >
                          Next Question → [Enter]
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {!answerFeedback && (
                  <div className="mt-5 flex justify-start">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveQuestion(null);
                        setAnswerFeedback(null);
                        setOverlay('GAME_OVER');
                      }}
                      className="cursor-pointer rounded-xl border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                    >
                      Back to Summary
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* VICTORY SCREEN AFTER MEGA BOSS DEFEAT */}
          {overlay === 'VICTORY' && (() => {
            const hasUnfinishedQuestions =
              brawlDeck.length > 0 && hud.questionsAnswered < brawlDeck.length;
            const myTime = hud.runTimeSec;
            const myXp = hud.xp;
            const rivalAlive = topRival?.brawlStats
              ? (topRival.brawlStats.alive ?? topRival.brawlStats.hp > 0)
              : false;
            const rivalTime = topRival?.brawlStats?.survivedSec ?? 0;
            const rivalXp = topRival?.brawlStats?.xp ?? 0;
            const myLeads =
              isCompeteMode && topRival
                ? !rivalAlive
                  ? 1
                  : myTime !== rivalTime
                  ? myTime > rivalTime
                    ? 1
                    : -1
                  : myXp > rivalXp
                  ? 1
                  : myXp < rivalXp
                  ? -1
                  : 0
                : 0;
            const competeOutcome =
              isCompeteMode && topRival
                ? myLeads > 0
                  ? '1ST PLACE SURVIVOR!'
                  : myLeads < 0
                  ? 'RIVAL AHEAD IN SURVIVAL / XP'
                  : 'TIED AT THE TOP!'
                : null;
            return (
              <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/85 p-3 backdrop-blur-sm sm:p-4">
                <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-amber-400/60 bg-gradient-to-b from-slate-900 via-slate-900 to-emerald-950/40 p-4 text-center shadow-[0_0_45px_rgba(250,204,21,0.2)] sm:p-5">
                  <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-amber-400/50 bg-amber-400/20 text-amber-300 shadow-lg">
                    <Crown className="h-9 w-9" aria-hidden="true" />
                  </div>
                  <div className="mt-3 text-xs font-extrabold uppercase tracking-widest text-emerald-400">
                    {isCompeteMode ? 'Own-Map Survival & XP Finale' : 'Mega Boss Defeated'}
                  </div>
                  <h2 className="font-display mt-1 text-3xl font-black tracking-tight text-white">
                    {competeOutcome || 'VICTORY!'}
                  </h2>
                  <p className="mt-1.5 text-xs text-slate-300">
                    {hasUnfinishedQuestions
                      ? `You conquered Overdrive in ${diffProfile.label} mode! Keep answering questions in Endless Overdrive or celebrate on the podium.`
                      : `You conquered Overdrive in ${diffProfile.label} mode and completed the deck!`}
                  </p>

                  {isCompeteMode && topRival && (
                    <div className="mt-4 grid grid-cols-2 gap-2.5 text-left">
                      <div className="rounded-xl border border-emerald-500/45 bg-emerald-500/10 p-3">
                        <div className="text-[10px] font-black uppercase tracking-wider text-emerald-300">
                          You ({mePlayer?.nickname || myNickname}) · Alive
                        </div>
                        <div className="font-mono-num mt-0.5 text-lg font-black text-white">
                          {formatMmSs(myTime)} · {myXp.toLocaleString()} XP
                        </div>
                        <div className="font-mono-num text-[11px] text-slate-300">
                          {hud.kills} kills · Lv.{hud.level}
                        </div>
                      </div>
                      <div className="rounded-xl border border-rose-500/45 bg-rose-500/10 p-3">
                        <div className="text-[10px] font-black uppercase tracking-wider text-rose-300">
                          {topRival.nickname} · {rivalAlive ? 'Alive' : 'KO'}
                        </div>
                        <div className="font-mono-num mt-0.5 text-lg font-black text-white">
                          {formatMmSs(rivalTime)} · {rivalXp.toLocaleString()} XP
                        </div>
                        <div className="font-mono-num text-[11px] text-slate-300">
                          {topRival.brawlStats?.kills ?? 0} kills · Lv.{topRival.brawlStats?.level ?? 1}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="mt-5 grid grid-cols-2 gap-2.5 text-left sm:grid-cols-4">
                    <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                      <div className="text-[11px] font-semibold text-slate-400">Time Spent</div>
                      <div className="font-mono-num mt-0.5 text-base font-extrabold text-white">
                        {String(Math.floor(hud.runTimeSec / 60)).padStart(2, '0')}:
                        {String(hud.runTimeSec % 60).padStart(2, '0')}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                      <div className="text-[11px] font-semibold text-slate-400">Health Lost</div>
                      <div className="font-mono-num mt-0.5 text-base font-extrabold text-rose-400">
                        {hud.healthLost} HP
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                      <div className="text-[11px] font-semibold text-slate-400">Defeated</div>
                      <div className="font-mono-num mt-0.5 text-base font-extrabold text-amber-300">
                        {hud.kills}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                      <div className="text-[11px] font-semibold text-slate-400">Level</div>
                      <div className="font-mono-num mt-0.5 text-base font-extrabold text-emerald-300">
                        Lv.{hud.level}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                      <div className="text-[11px] font-semibold text-slate-400">Wave</div>
                      <div className="font-mono-num mt-0.5 text-base font-extrabold text-amber-200">
                        Wave {hud.wave}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                      <div className="text-[11px] font-semibold text-slate-400">Questions</div>
                      <div className="font-mono-num mt-0.5 text-base font-extrabold text-indigo-300">
                        {hud.deckLength > 0
                          ? `${Math.min(hud.questionsAnswered, hud.deckLength)}/${hud.deckLength}`
                          : hud.questionsAnswered}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                      <div className="text-[11px] font-semibold text-slate-400">Max Combo</div>
                      <div className="font-mono-num mt-0.5 text-base font-extrabold text-sky-300">
                        x{hud.maxCombo}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                      <div className="text-[11px] font-semibold text-slate-400">Total XP</div>
                      <div className="font-mono-num mt-0.5 text-base font-extrabold text-cyan-300">
                        {hud.xp.toLocaleString()}
                      </div>
                    </div>
                  </div>

                  {getActiveSynergies(abilitiesState).length > 0 && (
                    <div className="mt-3 flex flex-wrap justify-center gap-1.5">
                      {getActiveSynergies(abilitiesState).map((syn) => (
                        <span
                          key={syn.id}
                          className="font-mono-num inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-bold"
                          style={{
                            color: syn.color,
                            borderColor: `${syn.color}77`,
                            backgroundColor: `${syn.color}1a`,
                          }}
                        >
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                          {syn.name}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="mt-6 flex flex-wrap justify-center gap-2.5">
                    {hasUnfinishedQuestions && (
                      <button
                        type="button"
                        onClick={handleContinueEndless}
                        className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-amber-400 px-5 py-2.5 text-xs font-extrabold text-slate-950 shadow-lg hover:bg-amber-300"
                      >
                        <Flame className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Continue Endless Overdrive</span>
                      </button>
                    )}

                    {coopScale.playerCount === 1 && (
                      <button
                        type="button"
                        onClick={handleRestartSoloRun}
                        className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-emerald-400"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Play Again</span>
                      </button>
                    )}

                    {isHost && (
                      <button
                        type="button"
                        onClick={onFinishMatch}
                        className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-emerald-400/50 bg-emerald-500/20 px-4 py-2.5 text-xs font-bold text-emerald-200 hover:bg-emerald-500/30"
                      >
                        <Trophy className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>End &amp; Podium</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={onLeaveRoom}
                      className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-2.5 text-xs font-bold text-rose-300 hover:bg-rose-500/25"
                    >
                      <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Leave Room</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* GAME OVER SCREEN (or Spectating Banner in Co-op) */}
          {overlay === 'GAME_OVER' && !spectating && (
            <div className="absolute inset-0 z-30 flex items-center justify-center bg-slate-950/85 p-3 backdrop-blur-sm sm:p-4">
              <div className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-rose-500/50 bg-slate-900 p-4 text-center shadow-2xl sm:p-5">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-500/20 text-rose-400">
                  <Skull className="h-8 w-8" aria-hidden="true" />
                </div>
                <div className="mt-3 text-xs font-extrabold uppercase tracking-widest text-rose-400">
                  {isCompeteMode
                    ? hud.aliveTeammateCount > 0
                      ? 'Eliminated — Rival Still Standing'
                      : 'Match Halted — Both Rivals KO'
                    : coopScale.playerCount > 1 && hud.aliveTeammateCount === 0
                    ? 'Squad Wiped'
                    : 'Health Depleted'}
                </div>
                <h2 className="font-display mt-1 text-3xl font-black tracking-tight text-white">
                  GAME OVER
                </h2>
                <p className="mt-1.5 text-xs text-slate-400">
                  {isCompeteMode && topRival ? (() => {
                    const rivalAlive = topRival.brawlStats
                      ? (topRival.brawlStats.alive ?? topRival.brawlStats.hp > 0)
                      : true;
                    const rivalTime = topRival.brawlStats?.survivedSec ?? 0;
                    const rivalXp = topRival.brawlStats?.xp ?? 0;
                    return rivalAlive
                      ? `${topRival.nickname} is still surviving on their map (${formatMmSs(rivalTime)} · ${rivalXp.toLocaleString()} XP).`
                      : `Final tally: You ${formatMmSs(hud.runTimeSec)} (${hud.xp.toLocaleString()} XP) vs ${topRival.nickname} ${formatMmSs(rivalTime)} (${rivalXp.toLocaleString()} XP).`;
                  })()
                    : coopScale.playerCount > 1 && hud.aliveTeammateCount > 0
                    ? `${hud.aliveTeammateCount} teammate${hud.aliveTeammateCount > 1 ? 's' : ''} still fighting in the arena.`
                    : `You fell on Wave ${hud.wave} (${diffProfile.label} mode).`}
                </p>

                {isCompeteMode && topRival && (() => {
                  const rivalAlive = topRival.brawlStats
                    ? (topRival.brawlStats.alive ?? topRival.brawlStats.hp > 0)
                    : true;
                  const rivalTime = topRival.brawlStats?.survivedSec ?? 0;
                  const rivalXp = topRival.brawlStats?.xp ?? 0;
                  return (
                    <div className="mt-4 grid grid-cols-2 gap-2.5 text-left">
                      <div className="rounded-xl border border-slate-700 bg-slate-950/90 p-3">
                        <div className="text-[10px] font-black uppercase tracking-wider text-rose-300">
                          You ({mePlayer?.nickname || myNickname}) · KO
                        </div>
                        <div className="font-mono-num mt-0.5 text-base font-black text-white">
                          {formatMmSs(hud.runTimeSec)} · {hud.xp.toLocaleString()} XP
                        </div>
                        <div className="font-mono-num text-[11px] text-slate-400">
                          Wave {hud.wave} · Lv.{hud.level}
                        </div>
                      </div>
                      <div
                        className={`rounded-xl border p-3 ${
                          rivalAlive
                            ? 'border-emerald-500/45 bg-emerald-500/10'
                            : 'border-slate-700 bg-slate-950/90'
                        }`}
                      >
                        <div className="text-[10px] font-black uppercase tracking-wider text-cyan-300">
                          {topRival.nickname} · {rivalAlive ? 'Still Alive' : 'KO'}
                        </div>
                        <div className="font-mono-num mt-0.5 text-base font-black text-white">
                          {formatMmSs(rivalTime)} · {rivalXp.toLocaleString()} XP
                        </div>
                        <div className="font-mono-num text-[11px] text-slate-400">
                          Wave {topRival.brawlStats?.wave ?? 1} · Lv.{topRival.brawlStats?.level ?? 1}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                <div className="mt-5 grid grid-cols-2 gap-2.5 text-left sm:grid-cols-3">
                  <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                    <div className="text-[11px] font-semibold text-slate-400">Time Survived</div>
                    <div className="font-mono-num mt-0.5 text-base font-extrabold text-white">
                      {formatMmSs(hud.runTimeSec)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                    <div className="text-[11px] font-semibold text-slate-400">Health Lost</div>
                    <div className="font-mono-num mt-0.5 text-base font-extrabold text-rose-400">
                      {hud.healthLost} HP
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                    <div className="text-[11px] font-semibold text-slate-400">Wave Reached</div>
                    <div className="font-mono-num mt-0.5 text-base font-extrabold text-amber-300">
                      Wave {hud.wave}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                    <div className="text-[11px] font-semibold text-slate-400">Defeated</div>
                    <div className="font-mono-num mt-0.5 text-base font-extrabold text-rose-300">
                      {hud.kills}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                    <div className="text-[11px] font-semibold text-slate-400">Level Reached</div>
                    <div className="font-mono-num mt-0.5 text-base font-extrabold text-emerald-300">
                      Lv.{hud.level}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-3">
                    <div className="text-[11px] font-semibold text-slate-400">Total XP</div>
                    <div className="font-mono-num mt-0.5 text-base font-extrabold text-cyan-300">
                      {hud.xp.toLocaleString()}
                    </div>
                  </div>
                </div>

                <div className="mt-6 flex flex-wrap justify-center gap-2.5">
                  {canReviveRun && (
                    <button
                      type="button"
                      onClick={startReviveTrial}
                      className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-500 px-5 py-2.5 text-xs font-extrabold text-slate-950 shadow-lg hover:bg-emerald-400"
                    >
                      <Heart className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {isCollabMultiplayer
                          ? 'Revive Now (Answer 3 Correct)'
                          : 'Revive Trial (Answer 5 Correct)'}
                      </span>
                    </button>
                  )}

                  {coopScale.playerCount === 1 && (
                    <button
                      type="button"
                      onClick={handleRestartSoloRun}
                      className={`flex cursor-pointer items-center gap-1.5 rounded-xl px-5 py-2.5 text-xs font-extrabold ${
                        canReviveRun
                          ? 'border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700'
                          : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                      }`}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Play Again</span>
                    </button>
                  )}

                  {isCollabMultiplayer && hud.aliveTeammateCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setSpectating(true)}
                      className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-cyan-500 px-4 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-cyan-400"
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Spectate Squad</span>
                    </button>
                  )}

                  {isHost && (
                    <button
                      type="button"
                      onClick={onFinishMatch}
                      className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-amber-300"
                    >
                      <Trophy className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>End &amp; Podium</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={onLeaveRoom}
                    className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-2.5 text-xs font-bold text-rose-300 hover:bg-rose-500/25"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Leave Room</span>
                  </button>
                </div>

                {coopScale.playerCount === 1 && !canReviveRun && brawlDeck.length > 0 && (
                  <p className="mt-3 text-[11px] font-medium text-slate-400">
                    All flashcards completed — Revive unavailable.
                  </p>
                )}
              </div>
            </div>
          )}

          {overlay === 'GAME_OVER' && spectating && (
            <div className="absolute top-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-3 rounded-xl border border-rose-500/50 bg-slate-950/90 px-4 py-2 text-xs shadow-lg backdrop-blur-sm">
              <Skull className="h-4 w-4 text-rose-400" aria-hidden="true" />
              <span className="font-bold text-rose-300">
                GAME OVER · {isCompeteMode ? 'Spectating Rival' : 'Spectating Squad'}
              </span>
              {canReviveRun && (
                <button
                  type="button"
                  onClick={startReviveTrial}
                  className="cursor-pointer rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-extrabold text-slate-950 hover:bg-emerald-400"
                >
                  Revive ({reviveTargetCount} Qs)
                </button>
              )}
              <button
                type="button"
                onClick={() => setSpectating(false)}
                className="cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"
              >
                Summary
              </button>
            </div>
          )}
        </div>

        {/* Collapsible Live Multiplayer Standings Drawer */}
        {showLeaderboard && (
          <aside className="flex w-64 shrink-0 flex-col border-l border-slate-800 bg-slate-900/95 p-3">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <span className="font-display flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-slate-200">
                <Trophy className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                {isCompeteMode ? 'Against Standings' : 'Co-op Squad'}
              </span>
              <span className="font-mono-num text-[11px] text-slate-400">
                {connectedCount} online
              </span>
            </div>

            {coopScale.playerCount > 1 && (
              <div
                className={`mt-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                  isCompeteMode
                    ? 'border-rose-500/35 bg-rose-500/10 text-rose-200'
                    : 'border-cyan-500/30 bg-cyan-500/10 text-cyan-200'
                }`}
              >
                {isCompeteMode
                  ? `Against (${coopScale.playerCount}P): Separate maps · Longest survival + most XP wins`
                  : `Scaled for ${coopScale.playerCount} players: ${coopScale.coopHpMult.toFixed(2)}x HP · ${coopScale.coopSpawnMult.toFixed(2)}x Spawns`}
              </div>
            )}

            <div className="mt-2.5 flex-1 space-y-2 overflow-y-auto pr-0.5">
              {sortedPlayers.map((p, idx) => {
                const isMe = p.id === playerId;
                const st = p.brawlStats;
                const playerKo = Boolean(st && ((st.alive === false) || st.hp <= 0));
                const hpRatio = st
                  ? Math.max(0, Math.min(100, Math.round((st.hp / Math.max(1, st.maxHp)) * 100)))
                  : 100;
                const survTime = isMe ? hud.runTimeSec : st?.survivedSec ?? 0;
                const shownXp = isMe ? hud.xp : st?.xp ?? 0;
                return (
                  <div
                    key={p.id}
                    className={`rounded-xl border p-2.5 text-xs ${
                      playerKo
                        ? 'border-rose-500/40 bg-rose-950/20 opacity-80'
                        : isMe
                        ? 'border-emerald-400/60 bg-emerald-500/10'
                        : 'border-slate-800 bg-slate-950/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 truncate font-bold text-white">
                        <span>#{idx + 1} {p.nickname}</span>
                        {playerKo ? (
                          <Skull className="h-3 w-3 shrink-0 text-rose-400" aria-label="Defeated" />
                        ) : st?.shielded ? (
                          <Shield className="h-3 w-3 shrink-0 text-cyan-400" aria-label="Shielded" />
                        ) : null}
                      </span>
                      <span className="font-mono-num shrink-0 font-extrabold text-amber-300">
                        {isCompeteMode ? formatMmSs(survTime) : p.score.toLocaleString()}
                      </span>
                    </div>
                    <div className="font-mono-num mt-1 flex items-center justify-between text-[11px] text-slate-400">
                      <span>
                        {isCompeteMode
                          ? `${playerKo ? 'KO' : 'Alive'} · ${shownXp.toLocaleString()} XP`
                          : `${playerKo ? 'KO' : `Lv.${st?.level ?? 1}`} · Wave ${st?.wave ?? 1}`}
                      </span>
                      <span>
                        {isCompeteMode
                          ? `Lv.${st?.level ?? 1} · W${st?.wave ?? 1}`
                          : `${st?.kills ?? 0} kills · ${p.correctCount} Qs`}
                      </span>
                    </div>
                    {st && (
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className={`h-full transition-[width] duration-150 ${
                            playerKo
                              ? 'bg-rose-500'
                              : st.shielded
                              ? 'bg-cyan-400'
                              : hpRatio <= 30
                              ? 'bg-rose-500'
                              : 'bg-emerald-400'
                          }`}
                          style={{ width: `${hpRatio}%` }}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
