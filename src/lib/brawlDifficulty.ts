import type { BrawlDifficulty } from '../types';

export interface BrawlDifficultyProfile {
  id: BrawlDifficulty;
  label: string;
  shortTag: string;
  description: string;
  badgeColor: string;
  hpMult: number;
  speedMult: number;
  damageMult: number;
  playerDamageMult: number;
  spawnRateMult: number;
  maxMonstersBase: number;
  maxMonstersPerWave: number;
  bossWaveInterval: number;
  xpGainMult: number;
  rangedCooldownMult: number;
  invulnDuration: number;
  unlockImpWave: number;
  unlockSwarmerWave: number;
  unlockGolemWave: number;
  unlockStalkerWave: number;
  unlockDrakeWave: number;
  unlockJuggernautWave: number;
  dualBossFromWave: number;
}

export const BRAWL_DIFFICULTY_ORDER: BrawlDifficulty[] = [
  'easy',
  'medium',
  'hard',
  'impossible',
];

export const BRAWL_DIFFICULTIES: Record<BrawlDifficulty, BrawlDifficultyProfile> = {
  easy: {
    id: 'easy',
    label: 'Easy',
    shortTag: 'Relaxed',
    description: 'Gentle monster speed, very low monster HP & damage, +55% weapon power & generous recovery.',
    badgeColor: '#10b981',
    hpMult: 0.55,
    speedMult: 0.62,
    damageMult: 0.45,
    playerDamageMult: 1.55,
    spawnRateMult: 0.60,
    maxMonstersBase: 7,
    maxMonstersPerWave: 2,
    bossWaveInterval: 4,
    xpGainMult: 1.2,
    rangedCooldownMult: 1.35,
    invulnDuration: 1.05,
    unlockImpWave: 3,
    unlockSwarmerWave: 3,
    unlockGolemWave: 4,
    unlockStalkerWave: 5,
    unlockDrakeWave: 5,
    unlockJuggernautWave: 6,
    dualBossFromWave: 99,
  },
  medium: {
    id: 'medium',
    label: 'Medium',
    shortTag: 'Standard',
    description: 'Slow monster pace, approachable damage & +35% weapon power — formerly Easy difficulty.',
    badgeColor: '#38bdf8',
    hpMult: 0.75,
    speedMult: 0.75,
    damageMult: 0.60,
    playerDamageMult: 1.35,
    spawnRateMult: 0.72,
    maxMonstersBase: 8,
    maxMonstersPerWave: 2,
    bossWaveInterval: 4,
    xpGainMult: 1.1,
    rangedCooldownMult: 1.25,
    invulnDuration: 0.9,
    unlockImpWave: 3,
    unlockSwarmerWave: 3,
    unlockGolemWave: 4,
    unlockStalkerWave: 5,
    unlockDrakeWave: 5,
    unlockJuggernautWave: 6,
    dualBossFromWave: 99,
  },
  hard: {
    id: 'hard',
    label: 'Hard',
    shortTag: 'Tactical Skill',
    description: 'Balanced tactical pressure & +25% weapon power — formerly Medium difficulty.',
    badgeColor: '#f59e0b',
    hpMult: 0.85,
    speedMult: 0.82,
    damageMult: 0.72,
    playerDamageMult: 1.25,
    spawnRateMult: 0.82,
    maxMonstersBase: 10,
    maxMonstersPerWave: 3,
    bossWaveInterval: 3,
    xpGainMult: 1.0,
    rangedCooldownMult: 1.15,
    invulnDuration: 0.8,
    unlockImpWave: 2,
    unlockSwarmerWave: 2,
    unlockGolemWave: 3,
    unlockStalkerWave: 4,
    unlockDrakeWave: 4,
    unlockJuggernautWave: 5,
    dualBossFromWave: 99,
  },
  impossible: {
    id: 'impossible',
    label: 'Impossible',
    shortTag: 'Flawless Play',
    description: 'High-stakes arena pressure — formerly Hard difficulty.',
    badgeColor: '#ef4444',
    hpMult: 2.30,
    speedMult: 1.24,
    damageMult: 1.70,
    playerDamageMult: 0.95,
    spawnRateMult: 1.70,
    maxMonstersBase: 17,
    maxMonstersPerWave: 5,
    bossWaveInterval: 3,
    xpGainMult: 0.9,
    rangedCooldownMult: 0.68,
    invulnDuration: 0.50,
    unlockImpWave: 1,
    unlockSwarmerWave: 1,
    unlockGolemWave: 2,
    unlockStalkerWave: 2,
    unlockDrakeWave: 2,
    unlockJuggernautWave: 3,
    dualBossFromWave: 7,
  },
};

export interface EffectiveBrawlScaling {
  profile: BrawlDifficultyProfile;
  playerCount: number;
  coopHpMult: number;
  coopSpawnMult: number;
  coopDamageMult: number;
  hpMult: number;
  speedMult: number;
  damageMult: number;
  playerDamageMult: number;
  spawnRateMult: number;
  maxMonstersBase: number;
  maxMonstersPerWave: number;
}

export function normalizeBrawlDifficulty(raw: unknown): BrawlDifficulty {
  if (raw === 'easy' || raw === 'medium' || raw === 'hard' || raw === 'impossible') {
    return raw;
  }
  return 'medium';
}

export function computeBrawlScale(
  difficulty: BrawlDifficulty,
  connectedPlayerCount: number
): EffectiveBrawlScaling {
  const profile = BRAWL_DIFFICULTIES[difficulty] || BRAWL_DIFFICULTIES.medium;
  const playerCount = Math.max(1, connectedPlayerCount);
  const coopHpMult = 1 + (playerCount - 1) * 0.55;
  const coopSpawnMult = 1 + (playerCount - 1) * 0.45;
  const coopDamageMult = 1 + (playerCount - 1) * 0.16;

  return {
    profile,
    playerCount,
    coopHpMult,
    coopSpawnMult,
    coopDamageMult,
    hpMult: profile.hpMult * coopHpMult,
    speedMult: profile.speedMult * (1 + Math.min(0.16, (playerCount - 1) * 0.03)),
    damageMult: profile.damageMult * coopDamageMult,
    playerDamageMult: profile.playerDamageMult,
    spawnRateMult: profile.spawnRateMult * coopSpawnMult,
    maxMonstersBase: profile.maxMonstersBase + (playerCount - 1) * 6,
    maxMonstersPerWave: profile.maxMonstersPerWave + Math.floor((playerCount - 1) * 1.5),
  };
}
