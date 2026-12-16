import './styles.css';
import {
  CASTLE_DATA, storeyFloorY,
  type Aabb, type ClientToServerMessage, type DoorId, type LobbySeat, type RoomConfig, type RoomPhase, type SeatRole, type Storey, type Vec3,
} from '@dada-mistri/shared';
import { NoiseMeterController } from './audio/NoiseMeterController.js';
import { SpatialAudioEngine, type Listener } from './audio/SpatialAudioEngine.js';
import { NetworkClient } from './net/NetworkClient.js';
import { SnapshotInterpolator, type InterpolatedState } from './net/SnapshotInterpolator.js';
import { InputBindings, type GameAction } from './player/InputBindings.js';
import {
  InteractionRaycaster, isSabotageKind, type Interactable, type InteractAction, type InteractMessage,
} from './player/InteractionRaycaster.js';
import { LocalPlayerController, hasCrossedBridge } from './player/LocalPlayerController.js';
import { SpectatorController } from './player/SpectatorController.js';
import { EffectsManager } from './render/EffectsManager.js';
import { SceneManager } from './render/SceneManager.js';
import { StoreyCulling } from './render/StoreyCulling.js';
import { AdminLobbyUI } from './ui/AdminLobbyUI.js';
import { GameHUD, type HudFrame, type PingKind } from './ui/GameHUD.js';
import { TouchControlsUI } from './ui/TouchControlsUI.js';
import { PuzzleModalUI } from './ui/PuzzleModalUI.js';
import { segmentHitsAabb, viewDirection, type Point3 } from './util/math.js';
import { ProximityVoiceManager } from './voice/ProximityVoiceManager.js';
import { BridgeRenderer } from './world/BridgeRenderer.js';
import { CastleLoader } from './world/CastleLoader.js';
import { EntityRenderer } from './world/EntityRenderer.js';
import { KeyFlightRenderer } from './world/KeyFlightRenderer.js';
import { ModelLibrary } from './world/ModelLibrary.js';
import { StairAnimator } from './world/StairAnimator.js';

interface World {
  castle: CastleLoader;
  stairs: StairAnimator;
  entities: EntityRenderer;
  keys: KeyFlightRenderer;
  bridge: BridgeRenderer;
}

const PROMPT_INTERVAL_MS = 80;
const STRUGGLE_INTERVAL_MS = 160;
/** A puzzle opens only as the answer to the player's own key press, not because a teammate touched it. */
const DOOR_USE_WINDOW_MS = 3000;
const PING_DISTANCE = 14;
const PING_KINDS: Partial<Record<GameAction, PingKind>> = {
  ping_danger: 'danger', ping_dada: 'dada_here', ping_help: 'need_help', ping_item: 'found_item',
};
const PROMPT_KEYS: ReadonlyArray<{ key: string; actions: InteractAction[] }> = [
  { key: 'E', actions: ['pickup', 'use'] }, { key: 'R', actions: ['kick'] }, { key: 'X', actions: ['slam'] },
];

// Group identical vertical spans once, including partial walls above and below openings.
const wallBands = new Map<string, { low: number; high: number; boxes: Aabb[] }>();
for (const { aabb } of CASTLE_DATA.walls) {
  const low = aabb.min[1];
  const high = aabb.max[1];
  const key = `${low}:${high}`;
  const band = wallBands.get(key);
  if (band) band.boxes.push(aabb);
  else wallBands.set(key, { low, high, boxes: [aabb] });
}

/** How far along the segment, from 0 to 1, the first wall is. */
function wallShare(from: Vec3, to: Vec3): number {
  const minY = Math.min(from[1], to[1]);
  const maxY = Math.max(from[1], to[1]);
  let nearest = 1;
  for (const { low, high, boxes } of wallBands.values()) {
    if (high < minY || low > maxY) continue;
    for (const box of boxes) nearest = Math.min(nearest, segmentHitsAabb(from, to, box) ?? 1);
  }
  return nearest;
}

/** Wires the server connection, the prediction, the renderer, the audio and the interface together. */
class App {
  private readonly net = new NetworkClient();
  private readonly interpolator = new SnapshotInterpolator();
  private readonly player = new LocalPlayerController();
  private readonly spectator = new SpectatorController();
  private readonly raycaster = new InteractionRaycaster();
  private readonly audio = new SpatialAudioEngine();
  private readonly meter = new NoiseMeterController();
  private readonly culling = new StoreyCulling();
  private readonly view: SceneManager;
  private readonly effects: EffectsManager;
  private readonly library: ModelLibrary;
  private readonly input: InputBindings;
  private readonly voice: ProximityVoiceManager;
  private readonly lobby: AdminLobbyUI;
  private readonly touch: TouchControlsUI;
  private readonly hud: GameHUD;
  private readonly puzzle: PuzzleModalUI;

  private world: World | null = null;
  private loading: string | null = 'Loading the castle…';
  private isLoadingStarted = false;

  private selfId = '';
  private roomCode = '';
  private phase: RoomPhase = 'lobby';
  private config: RoomConfig | null = null;
  private seats: LobbySeat[] = [];

  private lastFrameMs = performance.now();
  private prompts: HudFrame['prompts'] = [];
  private nextPromptsAtMs = 0;
  private nextStruggleAtMs = 0;
  private lastDoorUse: { doorId: DoorId; atMs: number } | null = null;
  private listener: Listener = { x: 0, y: 0, z: 0, storey: 1, isInTunnel: false };
  private lookingAt: Vec3 = [0, 0, 1];

  constructor(canvas: HTMLCanvasElement, dust: HTMLElement, ui: HTMLElement) {
    this.view = new SceneManager(canvas);
    this.effects = new EffectsManager(this.view, this.culling, dust);
    this.library = new ModelLibrary(this.view.scene);
    this.input = new InputBindings(canvas);
    this.hud = new GameHUD(ui, () => this.leave(), {
      onToggleVoice: () => this.toggleVoice(),
      onSpectatorCycle: (step) => this.spectator.cycle(step, this.interpolator.latest?.players ?? []),
      onSpectatorToggleCams: () => this.spectator.toggleCams(),
    });
    this.touch = new TouchControlsUI(ui, this.input);
    this.puzzle = new PuzzleModalUI(ui, {
      onSubmit: (doorId, payload) => this.net.send({ type: 'puzzle_submit', doorId, payload }),
      onClose: () => {
        this.updateInputMode();
        if (this.input.mode === 'play' && !this.touch.isActive) this.input.lock();
      },
    });
    this.voice = new ProximityVoiceManager({
      signal: (targetPeerId, signal) => this.net.send({ type: 'rtc_signal', targetPeerId, signal }),
      voiceLevel: (rms) => {
        if (!this.isPlaying || !this.config?.proximityVoiceEnabled) return;
        this.meter.onVoice(rms);
        this.net.send({ type: 'voice_level', rms });
      },
      attach: (stream) => this.audio.voiceSource(stream),
      audioContext: () => this.audio.context,
      onChange: () => this.showLobby(),
    });
    this.lobby = new AdminLobbyUI(ui, {
      onCreate: (name) => void this.enter(() => this.net.createRoom(name)),
      onJoin: (code, name, role) => void this.enter(() => this.net.joinRoom(code, name, role)),
      onLeave: () => this.leave(),
      onConfig: (config) => this.net.send({ type: 'admin_update_config', config }),
      onStart: () => {
        void this.requestLandscape();
        this.net.send({ type: 'admin_start_match' });
      },
      onToggleVoice: () => this.toggleVoice(),
    });
    this.bindNetwork();
    this.bindInput();
    this.lobby.showTitle();
    this.view.engine.runRenderLoop(() => this.frame());
  }

  /** In the match and not eliminated. Includes sealed players and those already across the bridge. */
  private get isPlaying(): boolean {
    return this.phase === 'in_match' && this.interpolator.latest?.viewerRole === 'player' && this.player.state?.role === 'player';
  }

  // --- Room ------------------------------------------------------------------------------------------

  private async requestLandscape(): Promise<void> {
    if (!this.touch.isActive) return;
    try {
      await (screen.orientation as { lock?: (mode: string) => Promise<void> } | undefined)?.lock?.('landscape');
    } catch {
      // Some browsers require fullscreen. The portrait overlay still guides rotation.
    }
  }

  private async enter(join: () => boolean): Promise<void> {
    this.audio.unlock();
    void this.requestLandscape();
    this.lobby.showBusy('Knocking at the gate…');
    try {
      await this.net.connect();
      join();
    } catch {
      this.lobby.showMessage('The castle server cannot be reached. Is it running?');
    }
  }

  private leave(): void {
    this.net.send({ type: 'leave_room' });
    this.backToTitle();
  }

  private backToTitle(message = ''): void {
    this.voice.leave();
    this.resetMatch();
    this.phase = 'lobby';
    this.selfId = '';
    this.seats = [];
    this.config = null;
    this.hud.show(false);
    history.replaceState(null, '', location.pathname + location.search);
    this.lobby.showTitle(message);
  }

  private toggleVoice(): void {
    this.audio.unlock();
    if (this.voice.isEnabled) this.voice.disable();
    else void this.voice.enable();
  }

  private showLobby(): void {
    if (!this.selfId || !this.config || this.phase === 'in_match' || (this.phase === 'ended' && this.interpolator.latest)) return;
    this.lobby.showLobby({
      roomCode: this.roomCode, selfId: this.selfId, phase: this.phase, config: this.config, seats: this.seats,
      voice: { isEnabled: this.voice.isEnabled, hasMicrophone: this.voice.hasMicrophone, connected: this.voice.connectedCount },
      loading: this.loading,
    });
  }

  private onPhase(phase: RoomPhase): void {
    if (phase === this.phase) return;
    this.phase = phase;
    if (phase === 'in_match') {
      this.resetMatch();
      this.lobby.hide();
      this.hud.show(true);
    } else if (phase === 'lobby') {
      this.resetMatch();
      this.hud.show(false);
    }
    this.updateInputMode();
  }

  private resetMatch(): void {
    this.interpolator.reset();
    this.player.reset();
    this.spectator.reset();
    this.meter.reset();
    this.puzzle.close();
    this.hud.reset();
    this.effects.reset();
    this.prompts = [];
    this.lastDoorUse = null;
    this.world?.entities.reset();
    this.world?.keys.reset();
    this.world?.stairs.reset();
    this.world?.bridge.hide();
    this.updateInputMode();
  }

  private updateInputMode(): void {
    const mode = this.phase !== 'in_match' || this.puzzle.isOpen ? 'off' : this.isPlaying ? 'play' : 'watch';
    if (mode === this.input.mode) return;
    this.input.mode = mode;
    if (mode !== 'play') {
      this.touch.hide();
      this.input.unlock();
    }
  }

  private nameOf(id: string): string {
    return this.seats.find((seat) => seat.id === id)?.name ?? 'Somebody';
  }

  // --- Assets ------------------------------------------------------------------------------------------

  private async loadWorld(): Promise<void> {
    if (this.isLoadingStarted) return;
    this.isLoadingStarted = true;
    const progress = { castle: 0, models: 0 };
    const report = (): void => {
      this.loading = `Loading the castle… ${Math.round((progress.castle * 0.6 + progress.models * 0.4) * 100)}%`;
      this.showLobby();
    };
    try {
      const [castle] = await Promise.all([
        CastleLoader.load(this.view, this.culling, (share) => {
          progress.castle = share;
          report();
        }),
        this.library.load((done, total) => {
          progress.models = done / total;
          report();
        }),
      ]);
      castle.mountPanels(this.library);
      const { scene } = this.view;
      const world: World = {
        castle,
        stairs: new StairAnimator(castle.stairNodes, this.culling),
        entities: new EntityRenderer(this.library, this.view, this.culling),
        keys: new KeyFlightRenderer(this.library, this.effects, this.audio),
        bridge: new BridgeRenderer(this.library, scene, this.culling),
      };
      this.culling.update(1);
      await this.view.warmUp();
      this.world = world;
      this.loading = null;
    } catch (error) {
      console.error('Loading the castle failed', error);
      this.isLoadingStarted = false;
      this.loading = 'The castle could not be loaded. Please reload the page.';
    }
    this.showLobby();
  }

  // --- Server events ---------------------------------------------------------------------------------

  private bindNetwork(): void {
    const { net } = this;
    net.onStatus = (status) => {
      if (status === 'closed' && this.selfId) this.backToTitle('The connection to the castle was lost.');
    };
    net.on('room_joined', ({ selfId, roomCode }) => {
      this.selfId = selfId;
      this.roomCode = roomCode;
      history.replaceState(null, '', `#${roomCode}`);
      void this.loadWorld();
    });
    net.on('join_rejected', ({ message }) => this.lobby.showMessage(message));
    net.on('error', ({ code, message }) => {
      if (code === 'not_in_room' && this.selfId) this.backToTitle(message);
      else if (this.phase === 'lobby') this.lobby.showMessage(message);
      else this.hud.toast(message, 'warning');
    });
    net.on('lobby_update', ({ phase, config, seats }) => {
      this.config = config;
      this.seats = seats;
      this.onPhase(phase);
      // Also closes voice connections to survivors when the match starts or this player is eliminated.
      this.voice.sync(this.selfId, seats, phase, config);
      this.showLobby();
    });
    net.on('room_snapshot', ({ tick, serverTimeMs, state }) => {
      const now = performance.now();
      const wasRole: SeatRole | undefined = this.interpolator.latest?.viewerRole;
      this.interpolator.push(tick, serverTimeMs, state, now);
      this.player.onSnapshot(state, now);
      if (this.player.isCaptured || (wasRole === 'player' && state.viewerRole !== 'player')) this.puzzle.close();
      this.updateInputMode();
    });
    net.on('noise_impulse', ({ event }) => {
      this.audio.playNoise(event);
      if (event.kind === 'thrown_sabotage') this.effects.puff(event, event.loudness / 100);
      if (this.isPlaying) this.meter.onNoise(event, this.listener, this.selfId);
    });
    net.on('key_glimpse', ({ keyId, splinePoints, durationMs }) => {
      this.world?.keys.glimpse(keyId, splinePoints, durationMs, performance.now());
      this.hud.toast('A key rushes past!', 'good');
    });
    net.on('puzzle_prompt', ({ doorId, version, promptData }) => {
      const isWanted = this.lastDoorUse?.doorId === doorId && performance.now() - this.lastDoorUse.atMs < DOOR_USE_WINDOW_MS;
      if (!isWanted && this.puzzle.openDoor !== doorId) return;
      this.puzzle.show(doorId, version, promptData);
      this.updateInputMode();
    });
    net.on('puzzle_result', ({ doorId, accepted }) => {
      this.puzzle.showResult(doorId, accepted);
      this.audio.cue(accepted ? 'success' : 'failure');
      if (accepted) this.hud.toast('The lock gives way.', 'good');
    });
    net.on('stair_warning', ({ countdownMs }) => {
      this.audio.cue('alert');
      this.hud.toast(`The stairs will shift in ${Math.round(countdownMs / 1000)} seconds.`, 'warning');
    });
    net.on('player_caught', ({ playerId, cellId, eliminated }) => {
      const name = playerId === this.selfId ? 'You were' : `${this.nameOf(playerId)} was`;
      this.hud.toast(`${name} ${eliminated ? 'taken by the castle' : cellId ? 'walled into a cell' : 'caught'}.`, 'warning');
      this.audio.cue('failure');
    });
    net.on('player_pinged', ({ playerId, kind, x, y, z }) =>
      this.hud.ping(kind, this.nameOf(playerId), { x, y, z }, performance.now()));
    net.on('match_ended', ({ winnerIds, reason }) => {
      this.onPhase('ended');
      this.hud.showResult(winnerIds, reason, this.seats, this.selfId);
      this.audio.cue(winnerIds.includes(this.selfId) ? 'success' : 'failure');
    });
    net.on('rtc_signal', ({ fromPeerId, signal }) => void this.voice.onSignal(fromPeerId, signal));
  }

  // --- Player input ------------------------------------------------------------------------------------

  private bindInput(): void {
    this.input.onLook = (right, up) => this.player.look(right, up);
    this.input.onThrow = (power) => {
      const held = this.player.state?.heldItem;
      if (!this.isPlaying || this.player.isCaptured || !held) return;
      if (!isSabotageKind(held.kind)) {
        this.hud.toast('This is too precious to throw. Press Q to put it down.');
        return;
      }
      const [dirX, dirY, dirZ] = viewDirection(this.player.yaw, this.player.pitch);
      this.net.send({ type: 'throw_held_item', dirX, dirY, dirZ, power });
    };
    this.input.onAction = (action) => this.perform(action);
    window.addEventListener('pointerdown', () => this.audio.unlock(), true);
    window.addEventListener('touchend', () => this.audio.unlock(), { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.audio.unlock();
    });
  }

  private perform(action: GameAction): void {
    const ping = PING_KINDS[action];
    if (ping) {
      this.sendPing(ping);
      return;
    }
    if (action === 'mic') {
      if (!this.voice.isEnabled) this.toggleVoice();
      else this.voice.toggleMute();
      return;
    }
    if (!this.isPlaying) {
      const players = this.interpolator.latest?.players ?? [];
      if (action === 'toggle_cams') this.spectator.toggleCams();
      else if (action === 'next_view') this.spectator.cycle(1, players);
      else if (action === 'previous_view') this.spectator.cycle(-1, players);
      return;
    }
    switch (action) {
      case 'struggle': {
        const now = performance.now();
        if (!this.player.isCaptured || this.config?.mode !== 'survival' || now < this.nextStruggleAtMs) return;
        this.nextStruggleAtMs = now + STRUGGLE_INTERVAL_MS;
        if (this.net.send({ type: 'capture_struggle_tick' })) this.hud.countStruggle();
        return;
      }
      case 'use':
        this.use();
        return;
      case 'drop':
        if (this.player.state?.heldItem) this.interact({ type: 'interact_world', action: 'drop', targetId: '' });
        return;
      case 'kick':
      case 'slam': {
        const target = this.pick([action]);
        if (target) this.interact({ type: 'interact_world', action, targetId: target.targetId });
      }
    }
  }

  private use(): void {
    const target = this.pick(['pickup', 'use']);
    if (target?.isPossible) {
      const { action, targetId } = target;
      if (targetId === 'door_1' || targetId === 'door_2') this.lastDoorUse = { doorId: targetId, atMs: performance.now() };
      this.interact({ type: 'interact_world', action, targetId });
      return;
    }
    const bait = InteractionRaycaster.armHeldBait(this.player.state?.heldItem ?? null);
    if (bait) this.interact(bait);
  }

  private interact(message: InteractMessage): void {
    if (!this.player.isCaptured) this.net.send(message);
    this.nextPromptsAtMs = 0;
  }

  private candidates(): Interactable[] {
    const state = this.interpolator.latest;
    const me = this.player.state;
    if (!state || !me) return [];
    return this.raycaster.candidates(state, me, { ...this.player.body, isInTunnel: this.player.isInTunnel, heldItem: me.heldItem });
  }

  private pick(actions: readonly InteractAction[], candidates = this.candidates()): Interactable | null {
    return this.raycaster.pick(candidates, this.player.eye(performance.now()), this.player.yaw, this.player.pitch, actions);
  }

  /** Marks the wall or the floor that is in the middle of the screen. */
  private sendPing(kind: PingKind): void {
    if (this.phase !== 'in_match') return;
    const { x, y, z, storey } = this.listener;
    const [dx, dy, dz] = this.lookingAt;
    const walls = wallShare([x, y, z], [x + dx * PING_DISTANCE, y + dy * PING_DISTANCE, z + dz * PING_DISTANCE]);
    const floorY = storeyFloorY(storey);
    const floor = dy < 0 ? (y - floorY) / (-dy * PING_DISTANCE) : 1;
    const reach = Math.max(Math.min(walls, floor) * PING_DISTANCE - 0.1, 0);
    const message: Extract<ClientToServerMessage, { type: 'quick_ping' }> = {
      type: 'quick_ping', kind, storey, x: x + dx * reach, y: Math.max(y + dy * reach, floorY), z: z + dz * reach,
    };
    this.net.send(message);
  }

  // --- Frame -----------------------------------------------------------------------------------------------

  private frame(): void {
    const now = performance.now();
    const dtMs = Math.min(now - this.lastFrameMs, 250);
    this.lastFrameMs = now;
    // Inputs go out even while the castle is still loading, so that nobody stands around helplessly.
    if (this.phase === 'in_match') for (const message of this.player.update(dtMs, this.input.intent, now)) this.net.send(message);
    this.meter.update(dtMs);
    const { world } = this;
    if (!world) {
      if (this.phase !== 'lobby') this.hud.showLoading(this.loading ?? '');
      return;
    }
    const sample = this.phase === 'lobby' ? null : this.interpolator.sample(now);
    if (sample) this.drawMatch(world, sample, now, dtMs / 1000);
    else this.drawIdle(now);
    this.view.updateSconces(now);
    this.view.render();
  }

  /** Behind the lobby: a slow look around one of the castle cams. */
  private drawIdle(now: number): void {
    const cam = this.spectator.cams[0]!;
    this.culling.update(cam.storey);
    this.view.setView({ eye: cam.eye, pitch: cam.pitch, yaw: cam.yaw + Math.sin(now / 9000) * 0.3 }, true);
  }

  private drawMatch(world: World, sample: InterpolatedState, now: number, dt: number): void {
    const state = this.interpolator.latest!;
    const me = this.player.state?.role === 'player' && state.viewerRole === 'player' ? this.player.state : null;
    const watched = me ? null : this.spectator.update(sample.players, dt);

    let eye: Point3;
    let storey: Storey;
    let { yaw, pitch } = this.player;
    if (watched) {
      ({ eye, yaw, pitch, storey } = watched);
    } else {
      eye = this.player.eye(now);
      ({ storey } = this.player);
    }
    this.listener = { ...eye, storey, isInTunnel: me !== null && this.player.isInTunnel };
    this.culling.update(storey);

    // Remote state
    world.castle.updateProps(sample.props, dt);
    world.castle.updateDoors(state, dt);
    world.stairs.update(sample.stairs, now);
    world.entities.updatePlayers(sample.players, me ? me.id : this.spectator.followedId, dt);
    world.entities.updateDada(sample.dada, dt);
    world.entities.updateItems(sample.items, state.mode, now);
    const positionOf = (id: string): Point3 | null =>
      (id === me?.id ? this.player.body : sample.players.find((player) => player.id === id)) ?? null;
    world.bridge.update(state, sample.bridgeProgress, positionOf);
    world.keys.update(now);

    // Own view
    const { intent } = this.input;
    const isMoving = intent.moveX !== 0 || intent.moveZ !== 0;
    const throwPower = me?.heldItem && isSabotageKind(me.heldItem.kind) ? this.input.throwPower : 0;
    world.entities.updateInHand(me?.heldItem ?? null, eye, yaw, pitch, isMoving, throwPower, dt);
    const ahead = viewDirection(yaw, pitch);
    this.lookingAt = ahead;
    const clearDistance = 8 * wallShare([eye.x, eye.y, eye.z], [eye.x + ahead[0] * 8, eye.y + ahead[1] * 8, eye.z + ahead[2] * 8]);
    this.view.setView({ eye, yaw, pitch }, me ? this.input.flashlight : true, clearDistance);

    // Effects and sound
    const serverNowMs = this.interpolator.serverNow(now);
    const wallPoint = this.effects.updateWallPhase(sample.dada);
    this.effects.updateStairs(world.stairs.active);
    this.view.sconceFlicker = world.stairs.active.length > 0 ? 1 : 0;
    this.effects.updateFog(state.mode, storey, eye, now, dt);
    this.effects.updateDustBlind(me ? me.dustBlindUntilMs - serverNowMs : 0, now, dt);
    this.audio.updateListener(this.listener, yaw, pitch);
    this.audio.updateDada(sample.dada, wallPoint);
    for (const shaft of world.stairs.active) this.audio.rumble(shaft.position, shaft.storey, shaft.isShifting);
    this.voice.update(now, (id) => {
      const speaker = me ? sample.players.find((player) => player.id === id) : undefined;
      return speaker ? [{ x: speaker.x, y: speaker.y + 1.5, z: speaker.z }, speaker.storey] : [this.listener, storey];
    });

    if (now >= this.nextPromptsAtMs) {
      this.nextPromptsAtMs = now + PROMPT_INTERVAL_MS;
      this.prompts = me && this.phase === 'in_match' ? this.currentPrompts() : [];
    }
    this.touch.update({ mode: this.input.mode, me, prompts: this.prompts, config: state.config, throwPower });
    this.hud.update({
      isTouch: this.touch.isActive,
      state, me, storey, dada: sample.dada, bridgeProgress: sample.bridgeProgress, serverNowMs, prompts: this.prompts, throwPower,
      hasCrossed: me !== null && hasCrossedBridge(CASTLE_DATA, state, me),
      needsClick: this.input.mode === 'play' && !this.input.isLocked && !this.touch.isActive,
      spectator: watched && { label: watched.label, mode: this.spectator.followedId ? 'pov' : 'cams' },
      pingMs: this.net.pingMs,
      voice: { isEnabled: this.voice.isEnabled, isMuted: this.voice.isMuted, hasMicrophone: this.voice.hasMicrophone, rms: this.voice.rms },
    }, this.meter, (at) => this.view.project(at), now);
  }

  private currentPrompts(): HudFrame['prompts'] {
    const candidates = this.candidates();
    const prompts = PROMPT_KEYS.flatMap(({ key, actions }) => {
      const target = this.pick(actions, candidates);
      return target ? [{ key, action: target.action, targetId: target.targetId, label: target.label, isPossible: target.isPossible }] : [];
    });
    const held = this.player.state?.heldItem ?? null;
    const bait = InteractionRaycaster.armHeldBait(held);
    if (bait && !prompts.some(({ key, isPossible }) => key === 'E' && isPossible)) {
      prompts.unshift({ key: 'E', action: 'use', targetId: bait.targetId, label: 'Arm the sound bait here', isPossible: true });
    }
    return prompts;
  }
}

function start(): void {
  const canvas = document.querySelector<HTMLCanvasElement>('#stage')!;
  const ui = document.querySelector<HTMLElement>('#ui')!;
  try {
    const app = new App(canvas, document.querySelector<HTMLElement>('#dust')!, ui);
    if (import.meta.env.DEV) Object.assign(window, { dada: app });
  } catch (error) {
    console.error(error);
    ui.textContent = 'Dada Mistri needs WebGL, which this browser does not provide.';
  }
}

start();
