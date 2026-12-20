import { EnemyType, HexCoord, TurretSpec, TurretType } from './types';

export const STARTING_GOLD = 140;
export const MAX_CORE_HP = 20;
export const FIRST_WAVE_DELAY_SEC = 1.5;
export const INTER_WAVE_DELAY_SEC = 5.0;
export const EARLY_WAVE_BONUS_GOLD = 10;
export const SELL_REFUND_RATIO = 0.75;

export const TURRET_ORDER: TurretType[] = ['pulse', 'cryo', 'nova', 'rail'];

export const TURRET_SPECS: Record<TurretType, TurretSpec> = {
  pulse: {
    type: 'pulse',
    name: 'PULSE',
    role: 'TWIN',
    cost: 50,
    color: '#00f0ff',
    glowColor: 'rgba(0, 240, 255, 0.5)',
    accentColor: '#bae6fd',
    keyHint: '1',
    levels: [
      { damage: 17, fireRate: 2.5, range: 3.6, upgradeCost: 45 },
      { damage: 28, fireRate: 3.0, range: 4.1, upgradeCost: 85 },
      { damage: 44, fireRate: 3.6, range: 4.6 },
    ],
  },
  cryo: {
    type: 'cryo',
    name: 'CRYO',
    role: 'SLOW',
    cost: 70,
    color: '#5ce1e6',
    glowColor: 'rgba(92, 225, 230, 0.5)',
    accentColor: '#e0f2fe',
    keyHint: '2',
    levels: [
      { damage: 18, fireRate: 1.0, range: 3.5, splashRadius: 1.35, slowFactor: 0.42, slowDuration: 1.8, upgradeCost: 60 },
      { damage: 30, fireRate: 1.0, range: 4.0, splashRadius: 1.65, slowFactor: 0.52, slowDuration: 2.1, upgradeCost: 105 },
      { damage: 48, fireRate: 1.0, range: 4.5, splashRadius: 1.95, slowFactor: 0.62, slowDuration: 2.4 },
    ],
  },
  nova: {
    type: 'nova',
    name: 'NOVA',
    role: 'SPLASH',
    cost: 95,
    color: '#ffaa00',
    glowColor: 'rgba(255, 170, 0, 0.5)',
    accentColor: '#fef08a',
    keyHint: '3',
    levels: [
      { damage: 42, fireRate: 0.82, range: 4.3, splashRadius: 1.9, upgradeCost: 80 },
      { damage: 68, fireRate: 0.96, range: 4.8, splashRadius: 2.25, upgradeCost: 135 },
      { damage: 108, fireRate: 1.12, range: 5.3, splashRadius: 2.6 },
    ],
  },
  rail: {
    type: 'rail',
    name: 'RAIL',
    role: 'PIERCE',
    cost: 120,
    color: '#ff2ad4',
    glowColor: 'rgba(255, 42, 212, 0.5)',
    accentColor: '#f5d0fe',
    keyHint: '4',
    levels: [
      { damage: 72, fireRate: 0.56, range: 6.0, upgradeCost: 100 },
      { damage: 118, fireRate: 0.66, range: 6.8, upgradeCost: 165 },
      { damage: 192, fireRate: 0.78, range: 7.7 },
    ],
  },
};

export interface EnemyArchetype {
  type: EnemyType;
  label: string;
  baseHp: number;
  baseShield: number;
  speed: number; // canonical board units/sec (hex center-to-center = sqrt(3) ~ 1.732)
  bounty: number;
  score: number;
  coreDamage: number;
  radius: number;
  color: string;
  accent: string;
}

export const ENEMY_ARCHETYPES: Record<EnemyType, EnemyArchetype> = {
  swarmer: {
    type: 'swarmer',
    label: 'Swarmer',
    baseHp: 34,
    baseShield: 0,
    speed: 2.35,
    bounty: 10,
    score: 25,
    coreDamage: 1,
    radius: 0.36,
    color: '#ff4d79',
    accent: '#fecdd3',
  },
  strider: {
    type: 'strider',
    label: 'Fast Strider',
    baseHp: 28,
    baseShield: 8,
    speed: 3.45,
    bounty: 13,
    score: 35,
    coreDamage: 1,
    radius: 0.34,
    color: '#bef264',
    accent: '#ecfccb',
  },
  tank: {
    type: 'tank',
    label: 'Hex-Tank',
    baseHp: 118,
    baseShield: 36,
    speed: 1.48,
    bounty: 22,
    score: 65,
    coreDamage: 2,
    radius: 0.5,
    color: '#fb923c',
    accent: '#fed7aa',
  },
  boss: {
    type: 'boss',
    label: 'Boss Core',
    baseHp: 460,
    baseShield: 180,
    speed: 1.12,
    bounty: 95,
    score: 350,
    coreDamage: 5,
    radius: 0.66,
    color: '#f43f5e',
    accent: '#c084fc',
  },
};

export interface WaveSpawnEntry {
  type: EnemyType;
  interval: number;
  hpScale: number;
  shieldScale: number;
  speedScale: number;
}

/**
 * Generates progressive, escalating waves with distinct tactical rhythms
 * and Boss Cores every 5th wave.
 */
export function buildWaveQueue(wave: number): WaveSpawnEntry[] {
  const queue: WaveSpawnEntry[] = [];
  const hpScale = 1 + (wave - 1) * 0.24 + Math.pow(Math.max(0, wave - 4), 1.35) * 0.08;
  const shieldScale = 1 + (wave - 1) * 0.22;
  const speedScale = Math.min(1.45, 1 + (wave - 1) * 0.025);

  const pushGroup = (type: EnemyType, count: number, interval: number): void => {
    for (let i = 0; i < count; i++) {
      queue.push({ type, interval, hpScale, shieldScale, speedScale });
    }
  };

  if (wave === 1) {
    // Crisp, rewarding Wave 1 opener: 8 Swarmers
    pushGroup('swarmer', 8, 0.88);
    return queue;
  }

  if (wave === 2) {
    pushGroup('swarmer', 7, 0.78);
    pushGroup('strider', 4, 0.72);
    return queue;
  }

  if (wave === 3) {
    pushGroup('swarmer', 6, 0.72);
    pushGroup('tank', 3, 1.35);
    pushGroup('strider', 5, 0.65);
    return queue;
  }

  if (wave === 4) {
    pushGroup('strider', 7, 0.58);
    pushGroup('tank', 4, 1.25);
    pushGroup('swarmer', 8, 0.55);
    return queue;
  }

  // Boss Core every 5th wave with escort formation
  if (wave % 5 === 0) {
    const bossTier = Math.floor(wave / 5);
    pushGroup('swarmer', 4 + bossTier * 2, 0.52);
    pushGroup('tank', 1 + bossTier, 1.15);
    for (let b = 0; b < Math.min(3, bossTier); b++) {
      queue.push({
        type: 'boss',
        interval: 2.2,
        hpScale: hpScale * (1 + b * 0.15),
        shieldScale: shieldScale * 1.1,
        speedScale: Math.min(1.25, speedScale),
      });
    }
    pushGroup('strider', 4 + bossTier * 2, 0.52);
    return queue;
  }

  // Escalating endless waves (Wave 6+)
  const swarmerCount = 7 + Math.min(14, wave);
  const striderCount = 4 + Math.min(12, Math.floor(wave * 0.8));
  const tankCount = 2 + Math.min(10, Math.floor(wave * 0.65));

  pushGroup('swarmer', Math.ceil(swarmerCount * 0.5), Math.max(0.36, 0.66 - wave * 0.018));
  pushGroup('tank', tankCount, Math.max(0.75, 1.2 - wave * 0.02));
  pushGroup('strider', striderCount, Math.max(0.35, 0.58 - wave * 0.015));
  pushGroup('swarmer', Math.floor(swarmerCount * 0.5), Math.max(0.34, 0.58 - wave * 0.016));

  return queue;
}

export const GRID_COLS = 11;
export const GRID_ROWS = 6;

/**
 * 23-tile serpentine conduit path in odd-q flat-top coordinates.
 * Every consecutive pair is strictly hex-adjacent (Euclidean center distance = sqrt(3)).
 * Starts at Spawn Gate (0,3) and ends at Hex Core Bastion (10,3).
 */
export const PATH_HEXES: HexCoord[] = [
  { col: 0, row: 3 },  // 0: Spawn Gate
  { col: 1, row: 3 },  // 1
  { col: 2, row: 3 },  // 2
  { col: 2, row: 2 },  // 3
  { col: 2, row: 1 },  // 4
  { col: 3, row: 0 },  // 5
  { col: 4, row: 1 },  // 6
  { col: 4, row: 2 },  // 7
  { col: 4, row: 3 },  // 8
  { col: 4, row: 4 },  // 9
  { col: 4, row: 5 },  // 10
  { col: 5, row: 5 },  // 11
  { col: 6, row: 5 },  // 12
  { col: 6, row: 4 },  // 13
  { col: 6, row: 3 },  // 14
  { col: 6, row: 2 },  // 15
  { col: 6, row: 1 },  // 16
  { col: 7, row: 0 },  // 17
  { col: 8, row: 1 },  // 18
  { col: 8, row: 2 },  // 19
  { col: 8, row: 3 },  // 20
  { col: 9, row: 3 },  // 21
  { col: 10, row: 3 }, // 22: Hex Core Bastion
];

/**
 * 18 hand-placed strategic buildable hex pads adjacent to the conduit path,
 * ordered by tactical priority (entry & hairpin killboxes first).
 */
export const BUILDABLE_PAD_COORDS: HexCoord[] = [
  { col: 1, row: 2 }, // P0: Entry overlook (covers 0,3 -> 2,2)
  { col: 3, row: 2 }, // P1: Hairpin 1 center killbox (covers col 2 & col 4)
  { col: 3, row: 1 }, // P2: Hairpin 1 apex killbox (5 adjacent path tiles!)
  { col: 1, row: 4 }, // P3: Lower entry flank
  { col: 3, row: 3 }, // P4: Hairpin 1 lower flank
  { col: 5, row: 4 }, // P5: Hairpin 2 bottom mega-killbox (5 adjacent path tiles!)
  { col: 5, row: 3 }, // P6: Hairpin 2 center killbox
  { col: 5, row: 2 }, // P7: Hairpin 2 upper killbox
  { col: 7, row: 1 }, // P8: Hairpin 3 apex killbox (5 adjacent path tiles!)
  { col: 7, row: 2 }, // P9: Hairpin 3 center killbox
  { col: 2, row: 4 }, // P10: South entry curve
  { col: 5, row: 1 }, // P11: Central high-ground sniper ridge
  { col: 3, row: 4 }, // P12: Mid-south flank
  { col: 7, row: 3 }, // P13: Hairpin 3 lower flank
  { col: 7, row: 4 }, // P14: East-south flank
  { col: 9, row: 2 }, // P15: Bastion upper guard
  { col: 8, row: 4 }, // P16: Bastion south flank
  { col: 9, row: 4 }, // P17: Bastion lower guard
];

/** Decorative corner trims omitted to give the battlefield a sleek chamfered command-deck frame */
export const OMITTED_CORNER_KEYS = new Set(['0,0', '0,5', '10,0', '10,5', '1,0', '9,0', '1,5', '9,5']);
