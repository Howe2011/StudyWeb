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
    shortTag: 'Standard',
    description: 'Classic Monster Brawl pacing with +5 HP heal per correct answer.',
    badgeColor: '#10b981',
    hpMult: 1.0,
    speedMult: 1.0,
    damageMult: 1.0,
    spawnRateMult: 1.0,
    maxMonstersBase: 10,
    maxMonstersPerWave: 3,
    bossWaveInterval: 3,
    xpGainMult: 1.0,
    rangedCooldownMult: 1.0,
    invulnDuration: 0.72,
    unlockImpWave: 2,
    unlockSwarmerWave: 2,
    unlockGolemWave: 3,
    unlockStalkerWave: 4,
    unlockDrakeWave: 4,
    unlockJuggernautWave: 5,
    dualBossFromWave: 99,
  },
  medium: {
    id: 'medium',
    label: 'Medium',
    shortTag: 'Stronger Horde',
    description: 'Tougher flanks, faster swarmers, armored blockers & +3 HP quiz heal.',
    badgeColor: '#38bdf8',
    hpMult: 1.65,
    speedMult: 1.2,
    damageMult: 1.48,
    spawnRateMult: 1.42,
    maxMonstersBase: 14,
    maxMonstersPerWave: 4,
    bossWaveInterval: 3,
    xpGainMult: 0.95,
    rangedCooldownMult: 0.78,
    invulnDuration: 0.56,
    unlockImpWave: 1,
    unlockSwarmerWave: 1,
    unlockGolemWave: 2,
    unlockStalkerWave: 3,
    unlockDrakeWave: 3,
    unlockJuggernautWave: 4,
    dualBossFromWave: 9,
  },
  hard: {
    id: 'hard',
    label: 'Hard',
    shortTag: 'Tactical Synergy',
    description: 'Punishing swarms, ambushers, armored Juggernauts & +1 HP quiz heal.',
    badgeColor: '#f59e0b',
    hpMult: 2.55,
    speedMult: 1.38,
    damageMult: 2.05,
    spawnRateMult: 1.85,
    maxMonstersBase: 19,
    maxMonstersPerWave: 6,
    bossWaveInterval: 2,
    xpGainMult: 0.9,
    rangedCooldownMult: 0.56,
    invulnDuration: 0.44,
    unlockImpWave: 1,
    unlockSwarmerWave: 1,
    unlockGolemWave: 2,
    unlockStalkerWave: 2,
    unlockDrakeWave: 2,
    unlockJuggernautWave: 3,
    dualBossFromWave: 5,
  },
  impossible: {
    id: 'impossible',
    label: 'Impossible',
    shortTag: 'Flawless Play',
    description: 'Zero quiz healing, relentless flankers, swarm packs & armored juggernauts.',
    badgeColor: '#ef4444',
    hpMult: 3.75,
    speedMult: 1.54,
    damageMult: 2.7,
    spawnRateMult: 2.32,
    maxMonstersBase: 23,
    maxMonstersPerWave: 7,
    bossWaveInterval: 2,
    xpGainMult: 0.85,
    rangedCooldownMult: 0.44,
    invulnDuration: 0.36,
    unlockImpWave: 1,
    unlockSwarmerWave: 1,
    unlockGolemWave: 1,
    unlockStalkerWave: 2,
    unlockDrakeWave: 2,
    unlockJuggernautWave: 2,
    dualBossFromWave: 4,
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
    spawnRateMult: profile.spawnRateMult * coopSpawnMult,
    maxMonstersBase: profile.maxMonstersBase + (playerCount - 1) * 6,
    maxMonstersPerWave: profile.maxMonstersPerWave + Math.floor((playerCount - 1) * 1.5),
  };
}
