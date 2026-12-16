# Dada Mistri — System Architecture (`ARCHITECTURE.md`)

> **Purpose:** Authoritative technical blueprint for human developers and AI coding agents building **Dada Mistri**.  
> **Design Companion:** See [`IDEA.md`](./IDEA.md) for lore, game design rationale, and mode rules.  
> **Architecture Model:** **Thin Authoritative Server + Heavy Client Compute** in a **TypeScript Monorepo**.

---

## 1. Agent Quick-Start & Non-Negotiable Invariants

Any agent modifying or scaffolding code in this repository **MUST** uphold these system invariants:

| Invariant ID | Rule | Enforcement Location |
| :--- | :--- | :--- |
| `INV-01` | **Room capacity is strictly `7` active players + `3` spectator-lobby seats (`10` max lobby seats).** Mid-match eliminated players move to `eliminated_spectator` and **MUST NOT** consume `spectator_lobby` slots. | `apps/server/src/rooms` |
| `INV-02` | **Single inventory slot (`MAX_INVENTORY_SLOTS = 1`).** A player may hold at most one item (`ItemRef \| null`) at any time. | `packages/shared`, `apps/server` |
| `INV-03` | **Server is authoritative at `20 Hz` (`50 ms` tick).** Client predicts movement at `60 FPS` and computes rendering/audio/cosmetic debris locally, but **never** decides hits, pickups, AI targets, puzzle passes, or win/loss. | `apps/server/src/engine` |
| `INV-04` | **Strict runtime package boundaries.** `packages/shared` MUST contain pure TypeScript only (no `babylonjs`, no DOM, no Node-only APIs). | Monorepo `tsconfig` |
| `INV-05` | **Dada Mistri never enters crawl tunnels.** `crawl_tunnel` nav edges and `wall_phase` exit targets **MUST** exclude all tunnel volumes. | `apps/server/src/ai`, `tools/map-exporter` |
| `INV-06` | **Heavy Escape items cannot enter tunnels.** Carrying `bricks`, `cement`, or `hose` restricts entry into `crawl_tunnel` volumes. | `packages/shared/src/physics` |
| `INV-07` | **Flying keys are uncatchable mid-flight and pass through walls.** While `key.status === 'flying'`, `canPickup` **MUST** remain `false` server-side; flight splines ignore wall colliders. | `apps/server/src/world` |
| `INV-08` | **Secret state isolation.** Unpicked hidden key coordinates, puzzle solutions, and unrevealed secret panel positions **MUST NOT** be sent to active player clients. | `apps/server/src/rooms` |
| `INV-09` | **Anti-softlock stair shifts.** Any candidate stair shift that leaves a non-locked storey unreachable from other non-locked storeys **MUST** be rejected before committing. | `apps/server/src/world` |
| `INV-10` | **Single geometry source of truth.** Both client prediction and server collision/AI load the same exported `castle-data.json` generated from the hand-crafted 5-storey `.glb`. | `tools/map-exporter`, `packages/shared` |

---

## 2. System Topology & Compute Split

```mermaid
flowchart LR
    subgraph Clients["Browser Clients (TypeScript + Babylon.js)"]
        P["Active Players (1..7)\n- Babylon.js Stylized/Realistic PBR\n- 60 FPS Client Movement Prediction\n- HRTF Spatial Web Audio\n- Local Cosmetic Debris & Dust VFX"]
        S["Spectators (Lobby <= 3 + Eliminated)\n- POV & Castle Security Cams\n- Storey Occupancy Overlay\n- Isolated Spectator Comms"]
        P <-->|"WebRTC P2P Voice (Admin Toggle)"| P
    end

    subgraph Edge["Static CDN / Asset Host"]
        ASSETS["SPA Bundle + castle-visual.glb + PBR Textures"]
    end

    subgraph Server["Thin Authoritative Server (Node.js + TypeScript, 20 Hz)"]
        ROOM["Room & Seat Manager (7p + 3s + Admin Config)"]
        SIM["20 Hz Simulation Tick\n- Movement & Tunnel Validation\n- NoisePriorityQueue & DadaMistriAI\n- StairScheduler (Anti-Softlock BFS)\n- SurvivalModeController / EscapeModeController"]
        SIG["WebRTC SDP / ICE Signaling"]
    end

    TURN["STUN / TURN Relay (NAT Traversal Fallback)"]

    Clients -->|"HTTPS"| ASSETS
    Clients <-->|"WSS Inputs & Filtered Deltas"| ROOM
    ROOM --- SIM
    Clients <-->|"WSS Signaling"| SIG
    P -.->|"Fallback Media Relay"| TURN
```

### Compute Boundary Rules
- **Client Owns:** Babylon.js `Engine`/`Scene`, PBR shaders, dynamic shadows, Survival fog visuals, dust particles, Web Audio API HRTF spatialization, WebRTC audio mixing + mic RMS metering, client-side movement prediction, snapshot interpolation (`~100ms` buffer), local ragdoll/debris scatter.
- **Server Owns:** Lobby seat pools, Room Admin config validation, `Survival` & `Escape` state machines, Dada Mistri sensory & state machine, furniture/projectile noise resolution, stair shifting, flying key timers/splines, puzzle generation & validation, disconnect item drop recovery.

---

## 3. Monorepo Layout & Dependency Graph

### Allowed Import DAG

```text
tools/map-exporter  ──(build-time writes)──►  packages/shared/src/castle/castle-data.json
                                                       ▲
                        ┌──────────────────────────────┴──────────────────────────────┐
                        │                                                             │
                  apps/server                                                    apps/client
          (Node.js, Colyseus/Socket.IO)                                    (Babylon.js, Browser Web APIs)
```

**Import Rules for Agents:**
- `packages/shared` **MAY ONLY** import pure TypeScript utilities/types. **FORBIDDEN:** `@babylonjs/*`, `node:*`, `ws`, `colyseus`, `socket.io`, `window`, `document`.
- `apps/server` **MAY** import `packages/shared` and Node/server dependencies. **FORBIDDEN:** `@babylonjs/*`, DOM APIs, `apps/client`.
- `apps/client` **MAY** import `packages/shared` and browser/Babylon.js libraries. **FORBIDDEN:** `apps/server`, `node:*`.

### Directory & Module Responsibility Map

```text
dada-mistri/
├── IDEA.md                                  # Game design specification
├── ARCHITECTURE.md                          # This file
├── package.json                             # Workspace scripts & root TS config
├── packages/
│   └── shared/src/
│       ├── index.ts                         # Public barrel exports
│       ├── constants/
│       │   ├── room.ts                      # MAX_PLAYERS=7, MAX_SPECTATORS=3, TICK_HZ=20
│       │   ├── physics.ts                   # Speeds (stand/crouch/crawl/heavy), capsule radii
│       │   └── noise.ts                     # Loudness & decay constants per NoiseKind
│       ├── types/
│       │   ├── room.ts                      # RoomConfig, SeatRole, CatchRule, GameMode
│       │   ├── entities.ts                  # PlayerState, DadaMistriState, PropState, StairShaftState
│       │   ├── modes.ts                     # SurvivalModeState, EscapeModeState, KeyState
│       │   └── protocol.ts                  # ClientToServerMessage & ServerToClientEvent unions
│       ├── castle/
│       │   ├── castle-data.json             # Exported AABBs, crawl volumes, nav graph, spawns
│       │   └── navGraph.ts                  # Pure BFS/A* reachability & stair edge helpers
│       ├── physics/
│       │   └── characterController.ts       # Shared deterministic AABB/capsule slide & posture step
│       └── puzzles/
│           └── schemas.ts                   # PuzzleType enum & client-safe prompt/attempt payloads
├── apps/
│   ├── server/src/
│   │   ├── index.ts                         # HTTP/WSS bootstrap + room registration
│   │   ├── rooms/
│   │   │   ├── GameRoom.ts                  # 7p/3s seat allocation, Admin toggles, state filtering
│   │   │   └── RoomRegistry.ts              # Room code lookup & cleanup
│   │   ├── engine/
│   │   │   ├── SimulationLoop.ts            # Fixed 50ms tick orchestrator
│   │   │   ├── InputValidator.ts            # Sequence check, speed clamp, 1-slot checks
│   │   │   └── NoiseSystem.ts               # NoisePriorityQueue + storey/wall attenuation
│   │   ├── ai/
│   │   │   ├── DadaMistriAI.ts              # 5-state FSM + vision cone + hearing trigger
│   │   │   └── WallPhasePlanner.ts          # Selects valid wall_phase links (never tunnels)
│   │   ├── world/
│   │   │   ├── StairScheduler.ts            # Warning/shift timers + anti-softlock BFS gate
│   │   │   ├── KeyFlightScheduler.ts        # Alternating 120s Catmull-Rom flights + glimpse emitter
│   │   │   └── FurnitureManager.ts          # Bump cooldowns, throwable arcs, kickable impulses
│   │   ├── modes/
│   │   │   ├── ModeController.ts            # Common lifecycle interface
│   │   │   ├── SurvivalModeController.ts    # Fog lockdown, Sudden Death, sabotage, anti-camp
│   │   │   └── EscapeModeController.ts      # Doors, faucet/hose, bricks/cement/tools, bridge %
│   │   ├── puzzles/
│   │   │   └── PuzzleEngine.ts              # Seeded generation, alarm on fail, dynamic mutation
│   │   └── signaling/
│   │       └── VoiceSignaling.ts            # WebRTC SDP/ICE relay (respects anti-ghosting rules)
│   └── client/src/
│       ├── main.ts                          # App boot, lobby router, Babylon engine init
│       ├── net/
│       │   ├── NetworkClient.ts             # WSS client, typed message dispatch, ping tracking
│       │   └── SnapshotInterpolator.ts      # 100ms interpolation buffer for remote state
│       ├── render/
│       │   ├── SceneManager.ts              # Babylon.js PBR scene, lighting, shadow generators
│       │   ├── StoreyCulling.ts             # Active + ±1 storey detail LOD management
│       │   └── EffectsManager.ts            # Wall-phase dust, fog planes, key trails, dust flash
│       ├── world/
│       │   ├── CastleLoader.ts              # Loads castle-visual.glb + shared castle-data.json
│       │   ├── StairAnimator.ts             # Smooth stair pivot transforms synced to StairShaftState
│       │   ├── KeyFlightRenderer.ts         # Renders ephemeral key_glimpse splines
│       │   └── BridgeRenderer.ts            # Storey 1 bridge stages & physical hose spline mesh
│       ├── player/
│       │   ├── LocalPlayerController.ts     # 60 FPS prediction using shared characterController.ts
│       │   ├── SpectatorController.ts       # POV cycle + Castle Cams + storey overlay
│       │   └── InteractionRaycaster.ts      # Pick/drop 1-slot item, kick, doors, puzzles, hose
│       ├── audio/
│       │   ├── SpatialAudioEngine.ts        # Web Audio HRTF panners, floor/tunnel occlusion filters
│       │   └── NoiseMeterController.ts      # Drives HUD Sound Ripple meter
│       ├── voice/
│       │   └── ProximityVoiceManager.ts     # WebRTC peers + AnalyserNode RMS -> voice_level packet
│       └── ui/
│           ├── AdminLobbyUI.ts              # Mode, CatchRule, ProximityVoice toggles, 7p/3s slots
│           ├── GameHUD.ts                   # 1-slot card, Noise Ripple, Survival/Escape trackers
│           └── PuzzleModalUI.ts             # Renders dynamic puzzle prompts & forwards attempts
└── tools/
    └── map-exporter/src/
        └── exportCastle.ts                  # Parses .glb node prefixes -> castle-data.json
```

---

## 4. Shared Contracts & Network Protocol (`packages/shared`)

### 4.1 Core State Types

```ts
export type GameMode = 'survival' | 'escape';
export type CatchRule = 'capture_cell' | 'two_strikes';
export type Posture = 'stand' | 'crouch' | 'crawl';
export type SeatRole = 'player' | 'spectator_lobby' | 'eliminated_spectator';
export type Storey = 1 | 2 | 3 | 4 | 5;

export type ItemKind =
  // Escape supplies
  | 'key_1' | 'key_2' | 'bricks' | 'cement' | 'mason_tools' | 'hose'
  // Survival & decoy sabotage items
  | 'throw_brick' | 'throw_bucket' | 'throw_bottle' | 'dust_pouch' | 'sound_bait';

export interface ItemRef {
  entityId: string;
  kind: ItemKind;
  isHeavyCargo: boolean; // true for bricks, cement, hose (blocked from crawl_tunnel)
}

export interface RoomConfig {
  mode: GameMode;
  catchRule: CatchRule;
  proximityVoiceEnabled: boolean;
  stairShiftPace: 'normal' | 'fast';
  survivalFogSpeed: 'normal' | 'turbo';
}

export interface PlayerState {
  id: string;
  name: string;
  role: SeatRole;
  isAdmin: boolean;
  storey: Storey;
  x: number; y: number; z: number;
  yaw: number; pitch: number;
  posture: Posture;
  livesRemaining: number;
  capturedCellId: string | null;
  heldItem: ItemRef | null;
  dustBlindUntilMs: number;
  lastAckInputSeq: number;
}

export interface DadaMistriState {
  x: number; y: number; z: number;
  yaw: number;
  storey: Storey;
  aiState: 'patrol' | 'investigate' | 'wall_telegraph' | 'wall_phase' | 'chase';
  phaseTelegraph: { wallId: string; exitRoomId: string; progress: number } | null;
}
```

### 4.2 Typed Client <-> Server Protocol

```ts
export type ClientToServerMessage =
  | { type: 'admin_update_config'; config: Partial<RoomConfig> }
  | { type: 'admin_start_match' }
  | { type: 'player_input'; seq: number; dtMs: number; moveX: number; moveZ: number;
      yaw: number; pitch: number; sprint: boolean; crouch: boolean; flashlight: boolean }
  | { type: 'interact_world'; targetId: string; action: 'pickup' | 'drop' | 'use' | 'kick' | 'slam' }
  | { type: 'throw_held_item'; dirX: number; dirY: number; dirZ: number; power: number }
  | { type: 'puzzle_submit'; doorId: 'door_1' | 'door_2'; payload: unknown }
  | { type: 'capture_struggle_tick' } // noisy lock-break input when sealed in Survival capture_cell
  | { type: 'voice_level'; rms: number }
  | { type: 'quick_ping'; kind: 'danger' | 'dada_here' | 'need_help' | 'found_item'; x: number; y: number; z: number; storey: Storey }
  | { type: 'rtc_signal'; targetPeerId: string; signal: unknown };

export type ServerToClientEvent =
  | { type: 'room_snapshot'; tick: number; serverTimeMs: number; state: FilteredRoomState }
  | { type: 'noise_impulse'; event: NoiseEvent }
  | { type: 'key_glimpse'; keyId: 'key_1' | 'key_2'; splinePoints: Array<[number, number, number]>; durationMs: number }
  | { type: 'puzzle_prompt'; doorId: 'door_1' | 'door_2'; version: number; puzzleType: string; promptData: unknown }
  | { type: 'puzzle_result'; doorId: 'door_1' | 'door_2'; accepted: boolean; mutated: boolean }
  | { type: 'stair_warning'; shaftIds: string[]; countdownMs: number }
  | { type: 'player_caught'; playerId: string; mode: CatchRule; cellId: string | null; eliminated: boolean }
  | { type: 'match_ended'; winnerIds: string[]; reason: string }
  | { type: 'rtc_signal'; fromPeerId: string; signal: unknown };
```

---

## 5. Server Simulation & Subsystem Contracts (`apps/server`)

### 5.1 Fixed 20 Hz Simulation Order (`SimulationLoop.ts`)
Execute steps strictly in this order on every `50 ms` tick to keep state transitions deterministic:
1. **Input Drain & Movement (`InputValidator` + `characterController`):**
   - Clamp velocity based on `posture` (`stand`, `crouch`, `crawl`) and `heldItem?.isHeavyCargo`.
   - Force `posture = 'crawl'` inside `crawl_tunnel` AABBs; block entry if `heldItem?.isHeavyCargo === true` (`INV-06`).
   - Apply stair platform delta when standing on a `StairShaftState` with `phase === 'shifting'`.
2. **Furniture & Prop Interactions (`FurnitureManager`):**
   - Check player capsule overlap/velocity against `prop_small_*` and `prop_heavy_*` colliders; emit `furniture_bump` noise scaled by speed (`crouch` suppresses light bumps).
   - Advance active thrown sabotage projectiles along ballistic arcs; on surface impact, spawn `thrown_sabotage` noise and apply `dustBlindUntilMs` + micro-stagger if hitting near a rival.
3. **Noise Aggregation (`NoiseSystem`):**
   - Ingest `footstep`, `furniture_bump`, `thrown_sabotage`, `kick_debris`, `door_slam`, `puzzle_alarm`, `bridge_build`, `cough`, and `voice` events.
   - Apply attenuation across walls (`-15` loudness) and storeys (`-25 * |Δstorey|`).
4. **Dada Mistri AI (`DadaMistriAI` + `WallPhasePlanner`):**
   - **Vision check:** Range `<= 3.0m`, FOV `<= 70°`, raycast vs walls; crouched stationary players in shadow are ignored unless flashlight glare or physical contact (`< 0.9m`).
   - **FSM transitions:**
     - `patrol` -> `investigate` on soft/medium noise.
     - `patrol | investigate` -> `wall_telegraph` (`1.5–2.5s`) -> `wall_phase` -> `investigate | chase` when target room lies across a valid `wall_phase` edge (`INV-05`: target room MUST NOT be a tunnel).
     - Any non-tunnel state -> `chase` on vision/contact lock; breaks chase if player enters a `crawl_tunnel`.
   - **Catch resolution:** On contact (`< 1.0m`) in playable rooms, trigger `ModeController.onPlayerCaught(player)`.
5. **Stair Scheduler (`StairScheduler`):**
   - Interval: `45–90s` (`Escape`) or `25–40s` (`Survival`).
   - Emits `stair_warning` (`6s` pre-shift), then moves selected shafts (`4s` shifting) only if `navGraph.areActiveStoreysConnected(candidateEdges, lockedStoreys)` returns `true` (`INV-09`).
6. **Active Mode Tick (`SurvivalModeController` or `EscapeModeController`).**
7. **Filtered State Broadcast (`GameRoom`):**
   - Construct per-role snapshots (`player` vs `spectator_lobby` / `eliminated_spectator`) enforcing `INV-08`.

### 5.2 Mode State Machines

#### `SurvivalModeController`
- **Storey Lockdown:** Every `75–90s` (`normal`) or `45–60s` (`turbo`), mark `warningStorey` (`15s` warning) then append to `lockedStoreys` (outer floors first: e.g., `5 -> 1 -> 4 -> 2`, leaving `3` as final arena). Survivors inside `lockedStoreys` suffer rapid cough pulses + damage tick.
- **Sudden Death:** Triggered when `alivePlayerCount <= 3` or match clock hits final `90s`—stairs lock to the final open zone and Dada Mistri hearing/speed multipliers double.
- **Anti-Camp Pulse:** If displacement over trailing `20s` `< 2.5m`, emit `cough` noise (`loudness = 65`).
- **Catch Rules:**
  - `two_strikes`: Life 1 drops held item + respawns player on a random open storey; Life 2 -> `eliminated_spectator`.
  - `capture_cell`: Seals player inside a masonry cell in an active storey; pressing `capture_struggle_tick` breaks the lock after N ticks while emitting loud clatter (`loudness = 80`) that lures Dada Mistri.
- **Win Condition:** `alivePlayerCount === 1` -> `match_ended`.

#### `EscapeModeController`
- **Alternating 2-Minute Flying Keys (`KeyFlightScheduler`):**
  - `t = 0s`: Both `key_1` and `key_2` spawn `'hidden'` on distinct rooms across Storeys 1–5.
  - `t = 120s`: `key_1` transitions `'hidden' -> 'flying'` along a wall-ignoring Catmull-Rom spline (`~8–12s` flight) to a new random room (`canPickup = false` during flight). Broadcasts `key_glimpse` to players within `12m` of spline segments.
  - `t = 240s`: `key_2` transitions `'hidden' -> 'flying'`.
  - Continues alternating (`360s` `key_1`, `480s` `key_2`...) until picked up; if one key is `'held'`, the remaining unheld key flies every `120s`.
  - Disconnecting or getting caught while holding a key sets `status = 'dropped'` at player coords and schedules flight resumption after `30s` grace if uncollected.
- **Two Locked Doors & Procedural Puzzles (`PuzzleEngine`):**
  - `door_1` requires `key_1` + `puzzle_1`; `door_2` requires `key_2` + `puzzle_2`.
  - Failed `puzzle_submit` emits `puzzle_alarm` (`loudness = 95`) and increments `puzzleVersion` with a freshly mutated seed. Unfinished puzzles mutate on stair shifts or `60s` idle timeout.
- **Storey 1 Faucet, Physical Hose & Bridge:**
  - Unlocking `door_1` and `door_2` exposes `Hidden Faucet`.
  - Player holding `hose` interacts with `Hidden Faucet` -> `hoseState = 'attached_to_faucet'`, then routes/connects hose endpoint to Storey 1 Mixing Station -> `hoseState = 'connected_to_bridge'`.
  - Delivering `bricks`, `cement`, and `mason_tools` (1 slot at a time) + `hoseState === 'connected_to_bridge'` + `faucetValveOpen` enables bridge construction (`bridgeProgress: 0 -> 100%`), emitting continuous `bridge_build` noise (`loudness = 75`).
  - `bridgeProgress === 100` opens exit across the Storey 1 chasm; surviving players crossing exit trigger `match_ended`.
- **Catch Rules:**
  - `capture_cell`: Sealed in masonry cell until unlocked by a teammate; held item drops at capture site.
  - `two_strikes`: Life 1 drops held item + respawns in holding cell; Life 2 -> `eliminated_spectator`.

---

## 6. Client Runtime & Babylon.js Pipeline (`apps/client`)

1. **Initialization & Loading:** Load `castle-visual.glb` and `castle-data.json` once on join; pre-compile PBR shaders for stone, wet mortar, rusted iron, and wood scaffolding.
2. **Storey Culling (`StoreyCulling.ts`):** Enable full shadow-casting meshes and prop clutter only on `localPlayer.storey` and `localPlayer.storey ± 1`. Distant floors toggle to lightweight occlusion silhouettes so 5 storeys stay comfortably at `60 FPS` in browsers.
3. **Prediction & Reconciliation (`LocalPlayerController.ts`):**
   - Run `shared/physics/characterController.ts` on `dt` each animation frame and attach `seq` to outgoing `player_input` packets (`20 Hz` or `60 Hz` input stream).
   - Compare incoming `room_snapshot.lastAckInputSeq`; replay unacknowledged inputs if error `> 0.15m`, smoothing camera height transitions (`stand: 1.7m`, `crouch: 1.1m`, `crawl: 0.55m`).
4. **Spatial Audio & Voice (`SpatialAudioEngine.ts`, `ProximityVoiceManager.ts`):**
   - Route Dada Mistri SFX, stair creaks, key chimes, and teammate WebRTC streams through Web Audio `PannerNode` (`panningModel = 'HRTF'`).
   - Apply low-pass filter (`600–1200 Hz`) when sound source is on another storey or when local listener is inside a `crawl_tunnel`.
   - When `proximityVoiceEnabled === true`, sample local mic RMS via `AnalyserNode` and send throttled `voice_level` (`<= 10 Hz`) to server only when above whisper threshold.

---

## 7. Castle Authoring & Exporter Contract (`tools/map-exporter`)

Artists/developers author the hand-crafted 5-storey castle in Blender and export a single `.glb`. `tools/map-exporter` validates node naming prefixes and writes `packages/shared/src/castle/castle-data.json`:

| `.glb` Node Prefix / Tag | Exported `castle-data.json` Role | Validation Rule |
| :--- | :--- | :--- |
| `col_wall_<storey>_*` | Static AABB / OBB solid wall collider | Must form watertight storey bounds |
| `room_<storey>_<id>` | Named room zone + floor polygon | Used for key spawns, fog culling, AI targets |
| `tunnel_<storey>_<id>` | `crawl_tunnel` AABB volume + survivor nav edge | Height `<= 0.9m`; forbidden to Dada AI (`INV-05`) |
| `stair_shaft_<id>` | Anchor endpoints & pivot transform | Checked by `StairScheduler` anti-softlock BFS (`INV-09`) |
| `wall_phase_<from>_<to>` | Directed wall-phase edge + wall mesh ID | Both endpoints must be `room_*`, never `tunnel_*` |
| `prop_small_*` / `prop_heavy_*` | Interactive bumpable / kickable / throwable spawns | Assigned radius & base loudness tier |
| `door_faucet_1` / `door_faucet_2` | Locked puzzle doors guarding `faucet_vault` | Required for `EscapeModeController` |
| `faucet_socket` / `bridge_site` | Storey 1 hose hookup & bridge build zones | Must both reside on `storey: 1` |
| `cell_<id>` | Masonry capture cell + lock interactable | Used when `catchRule === 'capture_cell'` |

---

## 8. Agent Development & Verification Checklist

When implementing or extending features, agents **MUST** follow this sequence:
1. **Shared First:** Update types/constants/physics in `packages/shared` before editing `apps/server` or `apps/client`.
2. **Preserve Filtering:** Whenever adding secret state (keys, puzzles, secret doors, AI intentions), verify `GameRoom` strips it from active survivor snapshots (`INV-08`).
3. **Required Automated Verification Gates:**
   - **Type Safety:** `tsc --noEmit` across `packages/shared`, `apps/server`, and `apps/client`.
   - **Nav & Stair Anti-Softlock Tests:** Unit test `StairScheduler` across 1,000 randomized shifts verifying every non-locked storey remains reachable.
   - **Key Flight & Pickup Guard Tests:** Unit test verifying `key.status === 'flying'` rejects pickup, obeys `120s` alternating cadence, and recovers on holder disconnect.
   - **Tunnel & Heavy Cargo Tests:** Unit test verifying `DadaMistriAI` never plans into `tunnel_*` and heavy `Escape` items cannot enter `crawl_tunnel` volumes.
   - **Lobby Seat Pool Tests:** Unit test verifying 7 active players + 3 lobby spectators + mid-match `eliminated_spectator` transitions never exceed capacity or block spectator-lobby guests.
