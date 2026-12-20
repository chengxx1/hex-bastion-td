import './styles.css';
import { soundEngine } from './audio/SoundEngine';
import { HexBastionEngine } from './game/HexBastionEngine';
import { GameDebugState } from './game/types';
import { parseSavePayload, SavePayload, ytSdk } from './sdk/ytgame';
import { HudController } from './ui/HudController';

declare global {
  interface Window {
    __gameDebug?: () => GameDebugState;
  }
}

/**
 * Bootstrapper for Hex Bastion TD.
 * Enforces official YouTube Playables certification lifecycle:
 * 1. Read ytSdk.isAudioEnabled() & register onAudioEnabledChange / onPause / onResume (NO visibilitychange!)
 * 2. Paint first real animated canvas frame -> ytSdk.firstFrameReady()
 * 3. await ytSdk.loadData() BEFORE any ytSdk.saveData()
 * 4. Call ytSdk.gameReady() ONLY once fully loaded & interactable
 */
function bootstrap(): void {
  let persisted: SavePayload = {
    bestScore: 0,
    bestWave: 0,
    gamesPlayed: 0,
  };
  let dataLoaded = false;
  let lastSentScore = 0;

  const persistProgress = (): void => {
    if (!dataLoaded) return;
    const serialized = JSON.stringify(persisted);
    if (serialized.length <= 65536) {
      void ytSdk.saveData(serialized);
    }
  };

  let engineRef: HexBastionEngine | null = null;

  const hud = new HudController({
    onStart: () => engineRef?.startGame(),
    onRestart: () => engineRef?.restartGame(),
    onTogglePause: () => engineRef?.toggleUserPause(),
    onToggleBgm: () => {
      if (!soundEngine.isYtAudioEnabled) return;
      soundEngine.unlock();
      const next = soundEngine.toggleBgm();
      soundEngine.playUiClick();
      hud.setAudioUiState(soundEngine.isYtAudioEnabled, next);
    },
    onToggleSpeed: () => engineRef?.toggleSpeed(),
    onSendWave: () => engineRef?.triggerNextWaveEarly(),
    onSelectTurret: (type) => engineRef?.selectBuildType(type),
    onUpgradeTower: () => engineRef?.upgradeSelectedTower(),
    onSellTower: () => engineRef?.sellSelectedTower(),
    onCloseInspector: () => engineRef?.closeTowerInspector(),
  });

  // Step 1: Sync initial YouTube audio setting & subscribe to host audio/pause events
  const initialAudioEnabled = ytSdk.isAudioEnabled();
  soundEngine.setYtAudioEnabled(initialAudioEnabled);
  hud.setAudioUiState(initialAudioEnabled, soundEngine.isBgmEnabled);

  ytSdk.onAudioEnabledChange((enabled: boolean) => {
    soundEngine.setYtAudioEnabled(enabled);
    hud.setAudioUiState(enabled, soundEngine.isBgmEnabled);
  });

  // Strictly rely on ytSdk.onPause / ytSdk.onResume (NEVER document visibilitychange)
  ytSdk.onPause(() => {
    engineRef?.setHostPaused(true);
    persistProgress();
  });

  ytSdk.onResume(() => {
    engineRef?.setHostPaused(false);
  });

  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
  if (!canvas) throw new Error('Missing #game-canvas element');

  const engine = new HexBastionEngine(canvas, {
    onFirstFrameRendered: () => {
      // Step 2: First frame painted -> signal firstFrameReady() BEFORE loadData()/gameReady()
      ytSdk.firstFrameReady();

      // Step 3 & 4: Load persisted cloud data, hydrate state, then signal gameReady()
      void (async () => {
        const raw = await ytSdk.loadData();
        persisted = parseSavePayload(raw);
        lastSentScore = persisted.bestScore;
        dataLoaded = true;
        engine.setInitialProgress(persisted.bestScore, persisted.bestWave);
        ytSdk.gameReady();
      })();
    },
    onStateChange: (snapshot) => {
      hud.render(snapshot);
    },
    onScoreMilestone: (score, bestScore, bestWave, isNewBest) => {
      let dirty = false;
      if (bestScore > persisted.bestScore) {
        persisted.bestScore = bestScore;
        dirty = true;
      }
      if (bestWave > persisted.bestWave) {
        persisted.bestWave = bestWave;
        dirty = true;
      }
      if (dirty || isNewBest) {
        persistProgress();
      }
      // Keep sendScore clean integer aligned with cloud-saved best score
      const targetScore = Math.max(persisted.bestScore, score);
      if (targetScore > lastSentScore) {
        lastSentScore = targetScore;
        void ytSdk.sendScore(targetScore);
      }
    },
    onGameOver: (score, bestScore, bestWave) => {
      persisted.gamesPlayed += 1;
      if (bestScore > persisted.bestScore) persisted.bestScore = bestScore;
      if (bestWave > persisted.bestWave) persisted.bestWave = bestWave;
      persistProgress();
      const finalBest = Math.max(persisted.bestScore, score);
      if (finalBest > 0 && finalBest >= lastSentScore) {
        lastSentScore = finalBest;
        void ytSdk.sendScore(finalBest);
      }
    },
  });

  engineRef = engine;
  window.__gameDebug = () => engine.getDebugState();

  // Keyboard shortcuts (Space/Enter to start, 1-4 turrets, F speed, W wave, P/Esc pause)
  window.addEventListener('keydown', (e) => {
    const phase = engine.getPhase();

    if (e.code === 'Space' || e.code === 'Enter') {
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'BUTTON') return;
      if (phase === 'title') {
        e.preventDefault();
        engine.startGame();
      } else if (phase === 'gameover') {
        e.preventDefault();
        engine.restartGame();
      }
      return;
    }

    if (e.code === 'KeyP' || e.code === 'Escape') {
      if (phase === 'playing') {
        if (e.code === 'Escape' && engine.getDebugState().towerCount > 0) {
          // Close inspector if open before pausing
          const insp = document.getElementById('tower-inspector');
          if (insp?.classList.contains('is-open')) {
            e.preventDefault();
            engine.closeTowerInspector();
            return;
          }
        }
        e.preventDefault();
        engine.toggleUserPause();
      } else if (phase === 'paused') {
        e.preventDefault();
        engine.toggleUserPause();
      }
      return;
    }

    if (phase !== 'playing') return;

    if (e.code === 'Digit1') engine.selectBuildType('pulse');
    else if (e.code === 'Digit2') engine.selectBuildType('cryo');
    else if (e.code === 'Digit3') engine.selectBuildType('nova');
    else if (e.code === 'Digit4') engine.selectBuildType('rail');
    else if (e.code === 'KeyF') engine.toggleSpeed();
    else if (e.code === 'KeyW') engine.triggerNextWaveEarly();
  });

  engine.start();
}

bootstrap();
