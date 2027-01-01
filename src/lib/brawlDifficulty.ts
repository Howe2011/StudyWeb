import type { BrawlDifficulty } from '../types.ts';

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
    shortTag: 'Starter',
    description: 'Balanced starter pace, moderate hits, +28% weapon power & steady waves.',
    badgeColor: '#10b981',
    hpMult: 0.78,
    speedMult: 0.75,
    damageMult: 0.65,
    playerDamageMult: 1.28,
    spawnRateMult: 0.80,
    maxMonstersBase: 9,
    maxMonstersPerWave: 3,
    bossWaveInterval: 4,
    xpGainMult: 1.2,
    rangedCooldownMult: 1.15,
    invulnDuration: 0.85,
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
    description: 'Fast monster pace, solid incoming damage & +12% weapon power.',
    badgeColor: '#38bdf8',
    hpMult: 1.06,
    speedMult: 0.90,
    damageMult: 0.88,
    playerDamageMult: 1.12,
    spawnRateMult: 0.96,
    maxMonstersBase: 12,
    maxMonstersPerWave: 4,
    bossWaveInterval: 4,
    xpGainMult: 1.1,
    rangedCooldownMult: 1.02,
    invulnDuration: 0.74,
    unlockImpWave: 2,
    unlockSwarmerWave: 3,
    unlockGolemWave: 4,
    unlockStalkerWave: 4,
    unlockDrakeWave: 5,
    unlockJuggernautWave: 6,
    dualBossFromWave: 99,
  },
  hard: {
    id: 'hard',
    label: 'Hard',
    shortTag: 'Tactical Skill',
    description: 'Relentless swarms, dangerous elites & fierce bosses for skilled players.',
    badgeColor: '#f59e0b',
    hpMult: 1.38,
    speedMult: 1.02,
    damageMult: 1.15,
    playerDamageMult: 1.0,
    spawnRateMult: 1.20,
    maxMonstersBase: 15,
    maxMonstersPerWave: 5,
    bossWaveInterval: 3,
    xpGainMult: 1.0,
    rangedCooldownMult: 0.88,
    invulnDuration: 0.60,
    unlockImpWave: 2,
    unlockSwarmerWave: 2,
    unlockGolemWave: 3,
    unlockStalkerWave: 3,
    unlockDrakeWave: 4,
    unlockJuggernautWave: 5,
    dualBossFromWave: 10,
  },
  impossible: {
    id: 'impossible',
    label: 'Impossible',
    shortTag: 'Flawless Play',
    description: 'Brutal swarm density, heavy monster HP & lethal hits requiring near-perfect play.',
    badgeColor: '#ef4444',
    hpMult: 2.90,
    speedMult: 1.32,
    damageMult: 2.10,
    playerDamageMult: 0.85,
    spawnRateMult: 2.00,
    maxMonstersBase: 20,
    maxMonstersPerWave: 6,
    bossWaveInterval: 3,
    xpGainMult: 0.9,
    rangedCooldownMult: 0.58,
    invulnDuration: 0.42,
    unlockImpWave: 1,
    unlockSwarmerWave: 1,
    unlockGolemWave: 2,
    unlockStalkerWave: 2,
    unlockDrakeWave: 2,
    unlockJuggernautWave: 3,
    dualBossFromWave: 6,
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
