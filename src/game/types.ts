export type GamePhase = 'title' | 'playing' | 'paused' | 'gameover';
export type LayoutMode = 'landscape' | 'portrait';

export type TurretType = 'pulse' | 'cryo' | 'nova' | 'rail';
export type EnemyType = 'swarmer' | 'strider' | 'tank' | 'boss';

export interface HexCoord {
  col: number;
  row: number;
}

export interface BoardPoint {
  bx: number;
  by: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface HexTile {
  id: string;
  col: number;
  row: number;
  bx: number;
  by: number;
  kind: 'spawn' | 'bastion' | 'path' | 'pad' | 'void';
  pathIndex: number; // -1 if not path/spawn/bastion
  priority: number; // lower = earlier strategic pad
}

export interface TurretLevelStats {
  damage: number;
  fireRate: number; // shots per second (for cryo: beam ticks/DPS reference)
  range: number; // in canonical hex radius units
  splashRadius?: number;
  slowFactor?: number; // 0..1 fraction slowed (e.g. 0.42 = 42% slow)
  slowDuration?: number;
  upgradeCost?: number; // cost to reach NEXT level (undefined at max level 3)
}

export interface TurretSpec {
  type: TurretType;
  name: string;
  role: string;
  cost: number;
  color: string;
  glowColor: string;
  accentColor: string;
  keyHint: string;
  levels: [TurretLevelStats, TurretLevelStats, TurretLevelStats];
}

export interface Tower {
  id: string;
  padId: string;
  col: number;
  row: number;
  bx: number;
  by: number;
  type: TurretType;
  level: 1 | 2 | 3;
  totalInvested: number;
  angle: number; // canonical board radians
  cooldown: number;
  recoil: number; // 0..1 barrel kickback
  popTimer: number; // 0..1 placement/upgrade overshoot tween
  barrelToggle: number; // alternating twin pulse recoil
  targetId: number | null;
  cryoBeamTarget: { bx: number; by: number } | null;
  cryoPulsePhase: number;
  kills: number;
}

export interface Enemy {
  id: number;
  type: EnemyType;
  bx: number;
  by: number;
  angle: number;
  pathDist: number; // distance along canonical polyline
  hp: number;
  maxHp: number;
  shield: number;
  maxShield: number;
  speed: number; // canonical units per sec
  bounty: number;
  scoreValue: number;
  coreDamage: number;
  radius: number; // canonical radius
  slowTimer: number;
  slowAmount: number; // 0..0.7
  hitFlash: number; // 0..1
  pulsePhase: number;
}

export interface Projectile {
  id: number;
  kind: 'pulse' | 'nova';
  bx: number;
  by: number;
  startBx: number;
  startBy: number;
  targetBx: number;
  targetBy: number;
  targetEnemyId: number | null;
  vx: number;
  vy: number;
  speed: number;
  progress: number; // for mortar arc
  duration: number;
  damage: number;
  splashRadius: number;
  color: string;
  trail: Array<{ bx: number; by: number }>;
  alive: boolean;
}

export interface BeamEffect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  coreColor: string;
  width: number;
  life: number;
  maxLife: number;
}

export interface ShockwaveEffect {
  bx: number;
  by: number;
  maxRadius: number;
  color: string;
  lineWidth: number;
  life: number;
  maxLife: number;
  hexShape?: boolean;
}

export interface Particle {
  bx: number;
  by: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
  drag: number;
  spark?: boolean;
}

export interface FloatingText {
  bx: number;
  by: number;
  vy: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
  scale: number;
}

export interface SelectedTowerInfo {
  id: string;
  type: TurretType;
  name: string;
  level: 1 | 2 | 3;
  color: string;
  damage: number;
  range: number;
  kills: number;
  upgradeCost: number | null;
  canUpgrade: boolean;
  sellRefund: number;
}

export interface BannerNotice {
  id: number;
  text: string;
  tone: 'info' | 'clear' | 'boss' | 'danger';
}

export interface GameSnapshot {
  phase: GamePhase;
  layoutMode: LayoutMode;
  score: number;
  bestScore: number;
  bestWave: number;
  wave: number;
  gold: number;
  coreHp: number;
  maxCoreHp: number;
  towerCount: number;
  enemyCount: number;
  kills: number;
  speedMultiplier: 1 | 2;
  selectedBuildType: TurretType;
  selectedTower: SelectedTowerInfo | null;
  waveActive: boolean;
  nextWaveNumber: number;
  nextWaveCountdown: number;
  pausedByHost: boolean;
  banner: BannerNotice | null;
}

export interface DebugPadPoint {
  id: string;
  x: number;
  y: number;
}

export interface DebugTowerPoint {
  id: string;
  type: TurretType;
  level: number;
  x: number;
  y: number;
}

export interface GameDebugState {
  phase: GamePhase;
  score: number;
  bestScore: number;
  wave: number;
  gold: number;
  coreHp: number;
  maxCoreHp: number;
  towerCount: number;
  enemyCount: number;
  kills: number;
  speedMultiplier: 1 | 2;
  selectedBuildType: TurretType;
  buildablePads: DebugPadPoint[];
  placedTowers: DebugTowerPoint[];
  pausedByHost: boolean;
  layoutMode: LayoutMode;
}
