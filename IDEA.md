# Dada Mistri — Game Concept & Design Document (`IDEA.md`)

> **High Concept:** A browser-based multiplayer survival horror game (inspired by *Granny*) where up to **7 trapped survivors** must escape a haunted **5-storey castle** with **randomly shifting Hogwarts-style staircases**, while evading **Dada Mistri**—the blind, noise-hunting ghost of the retired mason who built the fortress and can walk straight through its walls.

---

## 1. Core Pillars & Fixed Constraints

These are the foundational rules of the game:

| Element | Specification |
| :--- | :--- |
| **Platform** | Web Game (Browser-based, multiplayer) |
| **Genre** | Co-op / Survival Horror / Stealth Puzzle (inspired by *Granny*) |
| **Antagonist** | **Dada Mistri** — deceased retired mason-grandpa (*mistri*) ghost |
| **Setting** | A haunted **5-Storey Castle** |
| **Dynamic Map** | **Randomly shifting staircases** (Hogwarts-inspired layout changes) |
| **Secret Traversal** | **Hidden rooms** connected by **crawlable tunnel ways** |
| **Grandpa's Limits** | **Cannot crawl** in tunnels; **hard of seeing**; hunts primarily via **noise** |
| **Grandpa's Power** | Can **spawn in rooms by walking through walls** |
| **Interactive Props** | **Furniture makes noise** when bumped into |
| **Room Capacity** | Max **7 active players** + Max **3 spectators** in the spectator lobby (10 max connections/room) |

---

## 2. Lore & Theme: Why *Dada Mistri*?

In life, **Dada Mistri** was the master stone-mason who designed and laid every brick of this sprawling 5-storey castle—including its secret chambers, narrow mortar crawlways, and counterweighted moving staircases. Obsessed with his craft, he died inside the walls before the castle was ever opened.

Now, his restless spirit haunts the fortress:
- **Spectral Builder:** Because he built the walls, he can phase directly through masonry to ambush intruders in rooms.
- **Failing Sight, Sharp Ears:** Age and death left his eyes milky and dim, so he relies on echoing footsteps, clattering tools, and bumped furniture across stone halls.
- **Weapon & Presence:** Carries a heavy rusted **mason's trowel / brick hammer** and leaves faint clouds of lime/mortar dust behind him.

---

## 3. Room Capacity, Lobby & Roles

Each hosted game room strictly enforces two pools:
1. **Active Players (Max 7):** Survivors spawned inside the castle who must cooperate (or scramble) to unlock an escape route.
2. **Spectator Lobby (Max 3):** Dedicated spectator slots for friends/watchers joining the room without taking a survivor seat.

### Spectator Features
- **POV Switching:** Cycle between first-person cameras of the 7 active players.
- **Castle Cams:** Fixed eerie surveillance angles overlooking stair shafts, main halls, and hidden tunnel exits.
- **HUD Info (Spectator-only):** Shows which storey (1–5) each survivor and Dada Mistri are currently on, plus countdown alerts when stairs are about to shift.
- **Anti-Ghosting Rule:** Spectators cannot speak in survivor voice/text chat during an active round (can chat only in a separate spectator channel).

> **Note for Implementation:** Decide whether players eliminated *mid-match* transition into an in-match "fallen survivor" camera view independently of the 3 dedicated spectator-lobby slots, so a full 7-player match doesn't break if people die early.

---

## 4. Core Gameplay Loop (Escape Mechanics)

### Match Flow
1. **Lobby & Ready-Up:** Players join via room code (up to 7 survivors, 3 spectators). Host selects difficulty / stair-shift frequency.
2. **Trapped Spawn:** Survivors wake up on **Storey 1 (or scattered across lower storeys)** with minimal light (flickering lantern / flashlight with limited battery or glare).
3. **Scavenge & Solve:** Survivors search rooms, locked chests, and hidden chambers across all **5 storeys** to gather **Escape Components** (examples below):
   - *Mason's Master Key* (opens the iron portcullis lock)
   - *Heavy Gear / Counterweight Crank* (raises the main drawbridge/gate)
   - *Crowbar / Chisel* (pries open boarded shortcuts & loose brick caches)
   - *Padlock Combination / Blueprint Scraps* (unlocks the vault on Storey 5)
4. **Evade & Adapt:** Navigate shifting stairs, sneak past furniture, duck into crawl tunnels when Dada Mistri investigates, and rescue teammates if captured.
5. **Escape:** Open the main exit (e.g., Storey 1 Courtyard Gate or Storey 5 Belfry Escape) and get surviving players out.

### Capture & Elimination Options (To Finalize)
- **Option A — Cage / Cell Rescue (Recommended for 7 players):** Getting caught doesn't instantly end your fun—Dada Mistri drags/seals you in a stone cell (e.g., on Storey 1 or a random masonry alcove). Teammates can unlock the cell to rescue you, up to a limit (e.g., 2–3 captures per player before permanent elimination).
- **Option B — Multi-Day / Strike System (Classic *Granny*):** Each player has 3–5 "Lives / Strikes." Getting hit knocks them out and respawns them in a starting cell with time lost / dropped items, until strikes run out.

---

## 5. The 5-Storey Castle & Shifting Staircases

### Distinct Storey Identities
Giving each of the 5 floors a memorable architectural theme helps players orient themselves even when staircases move:

1. **Storey 1 — Foundation Hall & Sealed Gate:** Grand stone foyer, main locked escape gate, fallen masonry, heavy iron buckets, storage alcoves.
2. **Storey 2 — Living Quarters & Dining Wing:** Long banquet tables, wooden chairs, fragile crockery, wall portraits concealing secret switches.
3. **Storey 3 — The Mason's Workshop:** Timber scaffolding, stacked bricks, mortar tubs, paint cans, blueprints hinting at hidden rooms.
4. **Storey 4 — Servants' Labyrinth:** Narrow hallways, dense furniture obstacles, highest concentration of **hidden rooms and crawl tunnels**.
5. **Storey 5 — Attic Vault & Counterweight Belfry:** Creaking floorboards, exposed gears that drive the moving stairs, high-tier escape items, tight dead-ends.

### Hogwarts-Style Shifting Stairs
- **Anchor Network:** Multiple vertical stair shafts exist around the castle wings. At any moment, only a subset of stairways connect specific floors, and some rotate/slide to connect *different* landings or wings.
- **Randomized Shifts:** Every `45–90 seconds` (randomized jitter so players can't trivially count), a staircase group triggers a shift.
- **Telegraphing (Crucial for Fairness):**
  - `6 seconds before shift:` Deep stone-grinding rumble, dust falling from the ceiling, wall sconces flickering, and creaking counterweight chains.
  - `During shift:` Staircases physically swing/slide over ~4 seconds. Players standing on a moving staircase get carried to its new destination (chaotic and memorable!).
- **Anti-Softlock Guarantee:** The stair scheduler must ensure all 5 storeys remain reachable via either an active staircase path *or* a known vertical crawl-chute/ladder shaft so players never get permanently trapped on a floor.

---

## 6. Hidden Rooms & Crawl Tunnels

### Hidden Rooms
- Concealed behind **pushable masonry bricks**, **false bookshelves**, **loose tapestries**, or **cracked plaster walls**.
- Contain high-value loot (keys, tools, lore notes, battery oil) and serve as entry/exit hubs for the tunnel system.

### Crawl Tunnels (Survivor-Only Zones)
- **Forced Crawl Posture:** Entering a tunnel automatically drops the player into a low crawl (lowered camera height, slower movement speed, tight flashlight beam, echoing brick acoustics).
- **Grandpa Cannot Crawl:** Dada Mistri's rigid spectral form cannot bend into narrow tunnels—if he chases someone to a tunnel mouth, he stops, slams the opening with his trowel, or goes around / phases into the room on the other side!
- **Balancing Tunnel Safety:**
  - Tunnels connect rooms horizontally across wings (and selected narrow shafts between adjacent floors).
  - *No infinite camping:* Staying idle too long in a dusty tunnel triggers quiet **coughing** (emits noise out of nearby vents/grates), tempting Dada Mistri to walk through the wall into the exit room and wait!

---

## 7. Antagonist AI: Dada Mistri

```
[Patrol / Wandering]
       │
       ├── Soft noise detected (chair bump, brisk footsteps)
       │        └──► [Investigate] ──► Walks toward last heard sound; tilts head, listens
       │
       ├── Loud noise detected (bucket clatter, scaffolding fall, sprint)
       │        └──► [Alert / Wall-Phase Shortcut] ──► Phases through wall into target room or rushes sound
       │
       └── Player within close sight cone (~2–3m) OR physically bumped
                └──► [Direct Chase] ──► High-tension pursuit until LOS broken / player enters tunnel
```

### Key AI Mechanics
1. **Hard of Seeing (Limited Vision):**
   - Very short clear sight radius (e.g., ~2–3.5 meters) and narrow forward cone.
   - Cannot spot crouched, still players hiding in shadow or behind furniture even inside the same room, *unless* they shine a bright flashlight directly in his face or bump him.
2. **Noise-Driven Hunting:**
   - Every noise event carries `(x, y, z, storey, loudness, timestamp)`.
   - Louder sounds override quieter ones and draw him from further away (including across adjacent storeys).
3. **Wall-Phasing Room Spawn:**
   - Dada Mistri doesn't get stuck waiting on shifting stairs or locked doors—he can **walk straight through stone walls** to enter rooms!
   - **Fairness Telegraph (1.5–2.5s warning):** Before he emerges from a wall into a room, players see/hear:
     - Scraping trowel sound inside the stone,
     - Falling dust / mortar crumbs along the wall seam,
     - Cold mist or faint spectral outline pressing through the brick.
   - **Rule:** He never phases *inside* a crawl tunnel, and only wall-spawns into a room when drawn by noise, patrolling between adjacent rooms, or cutting off a noisy survivor.

---

## 8. Noise & Furniture Interaction System

Furniture isn't just static decoration—it's a core gameplay hazard and tactical tool:

| Interaction / Prop Type | Noise Level | Effect |
| :--- | :--- | :--- |
| **Crouch-walking / Careful movement** | Silent / Minimal | Can slip past furniture closely without triggering clatter |
| **Normal walking near clutter** | Low | Faint footsteps; light brush against cloth/wood |
| **Bumping small props** (stools, bowls, loose bricks) | Medium | Audible clatter across the room & nearby hall; draws Dada Mistri to investigate |
| **Bumping heavy / loud props** (metal paint buckets, timber stacks, glass cabinets, loose scaffolding) | **High** | Loud echoing crash heard across multiple rooms & adjacent storeys; can trigger wall-phase arrival |
| **Sprinting into furniture** | **Very High + Micro-Stumble** | Knocks prop over loudly and briefly slows the player |
| **Doors / Secret Panels** | Low–Medium | Creaking hinges or grinding stone if opened fast; quieter if opened while crouched |
| **Intentional Decoy (Optional Feature)** | Medium–High | Throwing a loose brick/bottle into another room to lure Dada Mistri away |

### Player Audio-Visual Feedback
- Minimalist **Sound Ripple / Noise Meter** on the HUD (shows how loud your current action was) so players immediately understand *why* Dada Mistri heard them.
- Rich 3D spatial audio (HRTF / Web Audio API panner) so players can hear Dada Mistri's heavy boots, dragging trowel, or wall-scraping from *behind*, *above*, or *below*.

---

## 9. Technical & Architecture Notes (For Developer Discussion)

### Suggested Web Tech Stack Options
- **3D Rendering Engine:**
  - **Three.js** (lightweight, huge ecosystem, easy React Three Fiber integration if desired) OR
  - **Babylon.js** (built-in physics/audio helpers, strong tooling) OR
  - **PlayCanvas** (entity-component editor great for rapid level blocking).
- **Multiplayer & State Sync:**
  - **Colyseus (Node.js/TypeScript)** — Built-in room management (easy to enforce `maxPlayers = 7` + `maxSpectators = 3`), schema-based binary state sync, and room codes.
  - Alternative: **Socket.IO / uWebSockets.js** with custom authoritative tick loop (e.g., 20 Hz state broadcast).
- **Physics / Collisions:**
  - **Rapier3D (WASM)** or lightweight server-side capsule/AABB collision for player movement, crouch/crawl height checks, and bump velocity triggers on furniture props.
- **Navigation Across Dynamic Stairs:**
  - Graph / NavMesh per storey with **dynamic bridge links** for staircases. When a staircase shifts, the server updates the graph edge connections immediately for pathfinding, while Dada Mistri can also take weighted `WallPhase` shortcuts between adjacent rooms.
- **Voice Chat (Optional Bonus):**
  - **WebRTC Proximity Voice Chat** — Bonus horror mechanic: speaking loudly on your mic *also* feeds into the noise meter and attracts Dada Mistri! (With a text/ping wheel fallback for mic-less players.)

### Proposed Development Phases
1. **Milestone 1 — Core Prototype (Single Floor):** 1 room cluster, 1 player, bumpable furniture emitting noise events, Dada Mistri blind + noise-seeking + wall-phasing prototype.
2. **Milestone 2 — Multiplayer & Lobby:** Room server with 7-player + 3-spectator limits, player sync, crouch/crawl state, spectator camera switching.
3. **Milestone 3 — 5-Storey Castle & Shifting Stairs:** Full 5-floor blockout, Hogwarts stair scheduler + telegraphs, hidden rooms & crawl tunnels.
4. **Milestone 4 — Escape Loop & Polish:** Keys/puzzles, capture/rescue system, 3D spatial audio, lighting/atmosphere, playtesting & balance.

---

## 10. Open Decisions to Discuss Together

Before starting implementation, let's align on:
1. **Tech Stack:** Three.js (+ Colyseus) vs Babylon.js vs PlayCanvas?
2. **Visual Style:** Retro PS1 / gritty low-poly horror (fast to model, great horror vibe, runs smoothly on any browser) vs realistic/stylized PBR?
3. **Elimination Rule:** Cage/cell rescue system vs classic *Granny* multi-strike/day system?
4. **Castle Layout:** Hand-crafted 5-storey castle with randomized item/hidden-door/stair variations, or semi-procedural rooms?
5. **Comms:** Proximity voice chat (that Dada Mistri can hear) + quick-ping wheel, or text/pings only?
6. **Inventory:** Simple 1–2 item slots per player (encourages teamwork/dropping items) or larger backpack?
