# Dada Mistri — Game Concept & Design Document (`IDEA.md`)

> **High Concept:** A browser-based multiplayer survival horror game (inspired by *Granny*) set inside a haunted **5-storey castle** with **randomly shifting Hogwarts-style staircases**. Up to **7 active players** (plus **3 spectators**) face **Dada Mistri**—the hard-of-seeing, noise-hunting ghost of the retired master mason who walks straight through walls—across two distinct modes: fast-paced **Survival (Battle Royale)** sabotage or cooperative **Escape** bridge construction.

---

## 1. Core Pillars & Fixed Constraints

These are the foundational rules shared across the game:

| Element | Specification |
| :--- | :--- |
| **Platform** | Web Game (Browser-based, multiplayer) |
| **Genre** | Multiplayer Survival Horror / Battle Royale Sabotage & Co-op Escape (inspired by *Granny*) |
| **Game Modes** | **Mode 1: Survival (Battle Royale)** & **Mode 2: Escape (Co-op Bridge Build)** |
| **Antagonist** | **Dada Mistri** — deceased retired mason-grandpa (*mistri*) ghost |
| **Setting** | A haunted **5-Storey Castle** |
| **Dynamic Map** | **Randomly shifting staircases** (Hogwarts-inspired layout changes) |
| **Secret Traversal** | **Hidden rooms** connected by **crawlable tunnel ways** |
| **Grandpa's Limits** | **Cannot crawl** in tunnels; **hard of seeing**; hunts primarily via **noise** |
| **Grandpa's Power** | Can **spawn in rooms by walking through walls** |
| **Interactive Props** | **Furniture makes noise** when bumped into; objects can be picked up and thrown |
| **Inventory** | **1 active inventory slot** per player (forces teamwork & tactical item swaps) |
| **Room Capacity** | Max **7 active players** + Max **3 spectators** in the spectator lobby (10 max connections/room) |
| **Tech & Architecture** | **TypeScript + Babylon.js** (Stylized/Realistic PBR) with a **Thin Authoritative Server + Heavy Client Compute** |

---

## 2. Lore & Theme: Why *Dada Mistri*?

In life, **Dada Mistri** was the master stone-mason who designed and laid every brick of this sprawling 5-storey castle—including its secret chambers, narrow mortar crawlways, hidden waterworks, and counterweighted moving staircases. Obsessed with his craft, he died inside the walls before the castle was ever opened.

Now, his restless spirit haunts the fortress:
- **Spectral Builder:** Because he built the walls, he can phase directly through masonry to ambush intruders in rooms.
- **Failing Sight, Sharp Ears:** Age and death left his eyes milky and dim, so he relies on echoing footsteps, clattering tools, thrown objects, and bumped furniture across stone halls.
- **Haunted Craft & Artifacts:** He carries a rusted **mason's trowel / brick hammer**, leaves faint clouds of lime/mortar dust, and his poltergeist energy keeps the castle's **two vault keys** flying restlessly through stone walls while only real masonry—**bricks, cement, tools, and water**—can rebuild the collapsed exit bridge.

---

## 3. Room Capacity, Lobby & Roles

Each hosted game room strictly enforces two pools:
1. **Active Players (Max 7):** Survivors spawned inside the castle competing (in *Survival*) or cooperating (in *Escape*).
2. **Spectator Lobby (Max 3):** Dedicated spectator slots for friends/watchers joining the room without taking a survivor seat.

### Lobby & Room Admin Controls
- Host (Room Admin) creates/shares a room code and configures pre-match settings:
  - **Game Mode:**
    - **Survival (Battle Royale):** Fast-paced last-survivor-standing mode with escalation timers and sabotage warfare.
    - **Escape (Co-op):** Team puzzle and Storey 1 bridge-building escape against Dada Mistri.
  - **Catch / Elimination System (Admin Choice):**
    - **Capture System (Masonry Cell):** Caught players are locked inside a stone cage/cell rather than immediately eliminated.
    - **Classic *Granny* Multi-Strike (2 Lives):** Players have **2 lives**—getting caught on Life 1 drops their held item and respawns them in a holding room; getting caught on Life 2 eliminates them.
  - **Proximity Voice Chat (Admin Toggle):** Room Admin can enable or disable **WebRTC Proximity Voice Chat** before the match starts (with text/quick-ping wheel always available as fallback). When enabled, speaking loudly also feeds Dada Mistri's noise detection!
  - **Optional Pace Modifiers:** Stair-shift cadence and Survival fog lockdown speed.

### Spectator Features
- **POV Switching:** Cycle between first-person cameras of active players.
- **Castle Cams:** Fixed eerie surveillance angles overlooking stair shafts, bridge site, hidden door chambers, and tunnel exits.
- **HUD Info (Spectator-only):** Shows which storey (1–5) each survivor and Dada Mistri occupy, Survival fog/lockdown status, or Escape key flight/bridge progress alerts.
- **Anti-Ghosting Rule:** Spectators cannot speak in survivor voice/text chat during an active round (restricted to a separate spectator channel).
- **Mid-Match Eliminations:** Players eliminated during an active match transition into an in-match fallen-spectator camera view independently of the 3 dedicated spectator-lobby slots, so a full 7-player lobby never runs out of spectator seats.

---

## 4. Game Modes & Gameplay Loops

### 4.1 Mode 1: Survival (Battle Royale)

**Goal:** Be the **last player standing** inside the castle (or the sole survivor left when the final lockdown expires).

#### Fast-Paced Escalation (Anti-Boring Design)
Because slow stealth across 5 large storeys can stall if players hide in opposite corners, *Survival* enforces continuous pressure targeting crisp **6–8 minute** matches:
1. **Progressive Storey Lockdown (Closing Mortar Fog):** On a visible countdown (e.g., every `75–90 seconds`), outer storeys (starting with Storey 5 and/or Storey 1) fill with suffocating lime/mortar fog, forcing survivors onto fewer shared floors where confrontations are inevitable.
2. **Sudden-Death Final Ward:** Once only 2–3 survivors remain (or in the final `90 seconds`), shifting stairs lock onto the final active zone and Dada Mistri enters relentless hunt mode so matches never stalemate.
3. **Accelerated Shifting Stairs:** Staircases shift every `25–40 seconds`, constantly breaking camp routes and forcing movement.
4. **Escalating Dada Mistri:** Every minute, Dada Mistri's hearing radius, patrol speed, and wall-phase ambush frequency increase.
5. **Anti-Camp Pulse:** Remaining silent and stationary in one spot or tunnel for too long triggers loud mortar-dust coughing and sputtering lantern sparks, revealing approximate direction.
6. **Catch & Elimination (Admin-Selected):**
   - *Classic Granny Multi-Strike (2 Lives):* 1st catch knocks you out, drops your held sabotage item, and respawns you on an active storey on your final life; 2nd catch eliminates you to spectator view.
   - *Capture System:* Caught players are sealed in a noisy masonry cell within an active zone and must loudly force/pick the lock (risking immediate wall-phase ambush or closing fog) within a rescue/escape window before elimination.

#### Sabotage Arsenal & Tactical Features (1 Inventory Slot)
Players cannot kill each other directly with weapons; instead, **Dada Mistri is the executioner** and players weaponize **noise, darkness, and geometry** against rivals while limited to **1 active inventory slot**:
- **Pick Up & Throw Noise Traps:** Pick up loose castle clutter (bricks, metal paint buckets, glass bottles, tin cans, hammers, ceramic pots) and throw them near opponents. On impact, thrown objects shatter or clang loudly, emitting a high-priority noise spike `(x, y, z, storey, loudness)` that immediately attracts Dada Mistri—and often triggers a wall-phase ambush straight into the victim's room.
- **Kickable Floor Debris:** Even while your single inventory slot is full, sprinting into or pressing Kick on loose tin cans or buckets sends them clattering down hallways or stairwells toward another player.
- **Vision & Dust Disruption:** Throwing a **chalk/cement dust pouch** or smashing a **wet mortar clump** near a rival coats their screen in dust and briefly flickers/dims their flashlight, forcing them to stumble blindly into noise-making furniture.
- **Door Slamming & Panel Locking:** Slam doors shut or snap secret wall panels closed behind you to trap a rival inside a room as Dada Mistri phases through the masonry—while you slip away through a crawl tunnel.
- **Doorway Sound Baits / Wind-Up Clatter:** Rare high-value sabotage props (e.g., loose floorboard chimes or wind-up mason bells) can be armed at choke points and staircases so the next rival passing through triggers a loud acoustic flare.
- **Single-Slot Scavenge Loop:** Because players hold only **1 item at a time**, throwing or placing a sabotage item leaves your hand free to immediately grab fresh clutter or swap on the fly during chases.

---

### 4.2 Mode 2: Escape (Co-op Bridge Construction)

**Goal:** All surviving players cooperate to **rebuild the collapsed escape bridge** across the castle exit chasm and cross to freedom before everyone is caught.

```mermaid
flowchart TD
    S["Search 5-Storey Castle"] -->|"Gather Supplies"| B["Bricks + Cement + Mason Tools"]
    S -->|"Find"| H["Hose"]
    K1["Key 1 (Flies on 2m staggered cycle)"] -->|"Unlock Door 1 + Ever-Changing Puzzle 1"| D1["Locked Door 1"]
    K2["Key 2 (Flies 2m after Key 1)"] -->|"Unlock Door 2 + Ever-Changing Puzzle 2"| D2["Locked Door 2"]
    D1 --> D2 --> F["Hidden Faucet Chamber"]
    H -->|"Connect"| F
    F -->|"Water Feed"| M["Mix Wet Mortar & Build Escape Bridge"]
    B --> M
    M -->|"Complete Bridge (Noisy Construction)"| E["Surviving Players Escape"]
```

#### Step 1 — Gather Bridge Materials & Tools (1 Inventory Slot Each)
Survivors must locate and haul four essential components scattered across the 5 storeys (and hidden rooms) to the **Storey 1 Courtyard Bridge Site**—made tense by each player having **only 1 inventory slot**:
1. **Bricks:** Multiple heavy stacks/bundles distributed across rooms (slower movement while carrying; bulky cargo cannot fit through narrow crawl tunnels).
2. **Cement:** Bags of dry mason's cement—cannot bind bricks without water.
3. **Mason's Tools:** Mixing pan/bucket, trowel, and mallet/spirit level needed to prepare mortar and lay brick courses.
4. **Physical Hose:** Flexible coiled hose required to tap water from the **Hidden Faucet** and run it physically to the Storey 1 mortar mixing station.

#### Step 2 — Unlock the Hidden Faucet (Two Doors + Two Keys + Ever-Changing Puzzles)
The **Hidden Faucet** is sealed inside a secret masonry vault on **Storey 1 / lower courtyard wing** behind **two locked doors** (Door 1 and Door 2). Opening each door requires **both**:
- Its corresponding **Flying Key** (`Key 1` for Door 1, `Key 2` for Door 2), AND
- Solving an **Ever-Changing Puzzle** mounted beside the lock.

Once both doors are opened, players enter the chamber, attach the **physical hose** to the **Hidden Faucet**, unreel/route the hose line to the Storey 1 bridge mixing station, and open the valve to hydrate the cement. (Leaving the pressurized hose vulnerable creates an additional objective—teammates may need to guard or reconnect it if disrupted!)

#### Step 3 — Ever-Changing Puzzles
To prevent memorization across runs or brute-forcing under pressure:
- **Per-Match Procedural Generation:** Every match randomizes puzzle types and solutions (e.g., mason symbol sequences matching wall blueprint clues, counterweight brick balances, rotating gear tumblers, sliding mortar tiles, or pipe-pressure dials).
- **Live Mutating State:**
  - Making an incorrect input triggers a **loud mechanical alarm clank** (drawing Dada Mistri toward the faucet doors) and **scrambles/re-seeds** the puzzle pattern.
  - Leaving a puzzle partially unsolved for too long—or triggering a castle stair shift—rotates/changes its state dynamically.

#### Step 4 — Flying, Wall-Phasing Keys (2-Minute Relocation Cycle)
Neither key sits politely on a shelf waiting forever:
- **Staggered 2-Minute Flight Cadence:**
  - At `0:00`, **Key 1** and **Key 2** spawn at hidden pedestals across the 5 storeys.
  - After the **first 2 minutes (`2:00`)**, **Key 1** rises and flies to a new random room across the castle.
  - **2 minutes later (`4:00`)**, **Key 2** rises and flies to a new random room.
  - They continue alternating with a **2-minute gap** between flights (`6:00` Key 1, `8:00` Key 2, etc.—or every 2 minutes for the remaining key once one is picked up) **until picked up by a player**.
- **Wall-Phasing Flight & Brief Glimpse:**
  - Keys fly straight **through walls, floors, and locked doors** along curved spectral flight paths.
  - Players nearby only catch a **fleeting glimpse** of a key zipping past—marked by a faint brass/spectral glow trail, swirling mortar dust, and a soft jingling chime—giving directional hints without revealing exact landing coordinates on a map.
- **Uncatchable Mid-Flight:**
  - Players **cannot** grab or intercept a key while it is airborne. They must track its flight direction across storeys/shifting stairs and collect it once it lands and settles at its destination pedestal.
- **Dropped Key Recovery:**
  - If a player carrying a key is captured/eliminated, the key drops at their body and remains stationary for a short grace window before re-entering the 2-minute flight cycle if left uncollected.

#### Step 5 — Build the Bridge & Escape
- At the bridge site, players combine **water (hose + faucet) + cement + tools** to mix wet mortar, then lay **bricks** across the gap in stages.
- **Climax Tension:** Mixing mortar and laying bricks generates **sustained medium-high construction noise**, alerting Dada Mistri to converge on the bridge site while teammates either hold/lure him away with decoys or squeeze out the final brick courses to trigger the team escape!

#### Escape Capture & Elimination Options (Admin Choice)
The Room Admin selects one of two rules before the match starts:
- **Option A — Capture System (Masonry Cage / Cell Rescue):** Caught players are sealed inside a stone cell instead of immediately losing the match. Teammates can unlock the cell to rescue them and recover dropped supplies.
- **Option B — Classic *Granny* Multi-Strike (2 Lives):** Each survivor has **2 lives**. Getting caught on Life 1 drops their held item (1-slot inventory) and respawns them in a holding room; getting caught on Life 2 eliminates them to spectator view.

---

## 5. The 5-Storey Castle & Shifting Staircases

### Distinct Storey Identities
Giving each of the 5 floors a memorable architectural theme helps players orient themselves even when staircases move:

1. **Storey 1 — Foundation Hall & Bridge Chasm:** Grand stone foyer, the **Storey 1 Courtyard Bridge construction site**, and the concealed wing housing the dual-locked **Hidden Faucet Chamber** (so the physical hose can route directly to the bridge mixer), plus heavy iron buckets and storage alcoves.
2. **Storey 2 — Living Quarters & Dining Wing:** Long banquet tables, wooden chairs, fragile crockery, wall portraits concealing secret switches.
3. **Storey 3 — The Mason's Workshop:** Timber scaffolding, stacked bricks, cement sacks, mortar tubs, paint cans, tools, and wall blueprints hinting at puzzle ciphers and hidden rooms.
4. **Storey 4 — Servants' Labyrinth:** Narrow hallways, dense furniture obstacles, highest concentration of **hidden rooms and crawl tunnels**.
5. **Storey 5 — Attic Vault & Counterweight Belfry:** Creaking floorboards, exposed gears that drive the moving stairs, high-tier supply/key landing spots, tight dead-ends (and first zone to lock down in *Survival*).

### Hogwarts-Style Shifting Stairs
- **Anchor Network:** Multiple vertical stair shafts exist around the castle wings. At any moment, only a subset of stairways connect specific floors, and some rotate/slide to connect *different* landings or wings.
- **Mode-Tuned Intervals:**
  - *Escape:* Every `45–90 seconds` (randomized jitter).
  - *Survival:* Accelerated `25–40 seconds` to keep rotations frantic.
- **Telegraphing (Crucial for Fairness):**
  - `6 seconds before shift:` Deep stone-grinding rumble, dust falling from the ceiling, wall sconces flickering, and creaking counterweight chains.
  - `During shift:` Staircases physically swing/slide over ~4 seconds. Players standing on a moving staircase get carried to its new destination (chaotic and memorable!).
- **Anti-Softlock Guarantee:** The stair scheduler ensures all active storeys remain reachable via either an active staircase path *or* a vertical crawl-chute/ladder shaft so players never get permanently isolated (unless sealed by *Survival* lockdown fog).

---

## 6. Hidden Rooms & Crawl Tunnels

### Hidden Rooms
- Concealed behind **pushable masonry bricks**, **false bookshelves**, **loose tapestries**, or **cracked plaster walls**.
- House **Escape supplies**, key landing pedestals, puzzle clue murals, and tunnel entry/exit hubs—while the **Hidden Faucet** itself sits behind an extra layer of **two key-and-puzzle-locked doors**.

### Crawl Tunnels (Survivor-Only Zones)
- **Forced Crawl Posture:** Entering a tunnel automatically drops the player into a low crawl (lowered camera height, slower movement speed, tight flashlight beam, echoing brick acoustics).
- **Grandpa Cannot Crawl:** Dada Mistri's rigid spectral form cannot bend into narrow tunnels—if he chases someone to a tunnel mouth, he stops, slams the opening with his trowel, or goes around / phases into the room on the other side!
- **Mode-Specific Balance:**
  - *Survival:* Prime escape routes after throwing sabotage clutter at a rival—though slamming a hidden hatch behind you can momentarily block a pursuer, and lingering triggers dust-coughing pings.
  - *Escape:* Safe stealth bypasses between wings, but **heavy bridge supplies** (brick bundles, cement sacks, hose reel) cannot be squeezed through narrow crawl tunnels—forcing risky stair routes or handing items through openings to teammates!
- **No Infinite Camping:** Staying idle too long inside dusty tunnels triggers **coughing** (emitting sound through vents/grates) so Dada Mistri can wall-phase into the exit room and wait.

---

## 7. Antagonist AI: Dada Mistri

```
[Patrol / Wandering]
       │
       ├── Soft noise detected (chair bump, brisk footsteps, key clue chatter)
       │        └──► [Investigate] ──► Walks toward last heard sound; tilts head, listens
       │
       ├── High-priority noise (thrown sabotage object, bucket clatter, puzzle alarm, bridge mixing)
       │        └──► [Alert / Wall-Phase Shortcut] ──► Phases through wall near sound source or rushes in
       │
       └── Player within close sight cone (~2–3.5m) OR physically bumped
                └──► [Direct Chase] ──► High-tension pursuit until LOS broken / player enters tunnel
```

### Key AI Mechanics
1. **Hard of Seeing (Limited Vision):**
   - Very short clear sight radius (e.g., ~2–3.5 meters) and narrow forward cone.
   - Cannot spot crouched, still players hiding in shadow or behind furniture even inside the same room, *unless* they shine a bright flashlight directly in his face or bump him.
2. **Noise-Driven Hunting:**
   - Every noise event carries `(x, y, z, storey, loudness, priority, timestamp)`.
   - Louder sounds override quieter ones and draw him across adjacent storeys—making **thrown sabotage objects** in *Survival* and **failed puzzle alarms / bridge construction** in *Escape* prime magnets.
3. **Wall-Phasing Room Spawn:**
   - Dada Mistri doesn't get stuck waiting on shifting stairs or locked doors—he can **walk straight through stone walls** to enter rooms!
   - **Fairness Telegraph (1.5–2.5s warning):** Before he emerges from a wall into a room, players see/hear:
     - Scraping trowel sound inside the stone,
     - Falling dust / mortar crumbs along the wall seam,
     - Cold mist or faint spectral outline pressing through the brick.
   - **Rule:** He never phases *inside* a crawl tunnel, and only wall-spawns into a room when drawn by noise, patrolling between adjacent rooms, or cutting off a noisy survivor.
4. **Mode Scaling:**
   - *Survival:* Hearing range, movement speed, and wall-phase frequency scale up as storeys lock down.
   - *Escape:* Reacts strongly to sustained bridge-building noise and failed puzzle clanks, patrolling key rooms and the courtyard exit more aggressively as bridge progress nears 100%.

---

## 8. Noise & Furniture Interaction System

Interactive props and world actions drive tension across both modes:

| Interaction / Prop / Event | Noise Level | Effect |
| :--- | :--- | :--- |
| **Crouch-walking / Careful movement** | Silent / Minimal | Can slip past furniture closely without triggering clatter |
| **Normal walking near clutter** | Low | Faint footsteps; light brush against cloth/wood |
| **Bumping small props** (stools, bowls, loose bricks) | Medium | Audible clatter across the room & nearby hall; draws Dada Mistri to investigate |
| **Bumping heavy / loud props** (metal paint buckets, timber stacks, glass cabinets, loose scaffolding) | **High** | Loud echoing crash heard across multiple rooms & adjacent storeys; can trigger wall-phase arrival |
| **Sprinting into furniture** | **Very High + Micro-Stumble** | Knocks prop over loudly and briefly slows the player |
| **Thrown Sabotage Objects** *(Survival & Escape decoys)* | **High–Very High** | Thrown bottles/buckets/bricks shatter or clang at impact coordinates, redirecting Dada Mistri onto an opponent (or away from a goal) + dust/micro-stagger on direct/close hit |
| **Kickable Debris & Sound Baits** *(Survival)* | **Medium–High** | Kicking cans/buckets down halls or tripping doorway chimes triggers remote noise lures without spending your inventory slot |
| **Doors / Secret Panels (Normal vs Slammed)** | Low–High | Quiet when crouched; slamming a door or locking a panel shut behind a rival makes loud echoing thuds |
| **Failed Puzzle Alarm** *(Escape)* | **Very High** | Loud metallic latch clank alerts Dada Mistri to the Hidden Faucet doors and scrambles the puzzle |
| **Bridge Mortar Mixing & Brick Laying** *(Escape)* | **Medium–High (Sustained)** | Continuous scraping/tapping sound draws Dada Mistri toward the Storey 1 bridge during construction |
| **Proximity Voice Chat** *(When Admin-Enabled)* | Low–High | Whispering stays local; shouting or panicking on mic triggers noise events that attract Dada Mistri |

### Player Audio-Visual Feedback
- Minimalist **Sound Ripple / Noise Meter** on the HUD showing how loud your current action (or nearby thrown object) is.
- 3D spatial audio (HRTF / Web Audio API panner) so players can localize Dada Mistri's heavy boots, wall-scraping telegraphs, flying key chimes, and thrown clutter across storeys.

---

## 9. Technical & Architecture Notes (Locked Stack)

### Confirmed Architecture: Thin Authoritative Server + Heavy Client Compute
To maximize anti-cheat fairness and avoid host-disconnect bugs while offloading heavy graphics/audio/VFX to players' hardware:
- **Browser Client (Heavy Compute):** **TypeScript + Babylon.js** running **Stylized / Realistic PBR** rendering (dynamic shadows, volumetric fog, lime-dust particles), 3D spatial Web Audio (HRTF), input smoothing, and local visual debris physics.
- **Authoritative Server (Thin Logic):** **Node.js + TypeScript** (e.g., **Colyseus** or **Socket.IO**) handling low-CPU truth: room caps (`7 players + 3 spectators`), pre-match admin toggles, Survival/Escape state machines, shifting-stair schedules, Dada Mistri AI & noise priority queue, procedural puzzle verification, 2-minute flying key splines, and lightweight server-side capsule/AABB collision + throwable impact validation.
- **Shared TypeScript Core:** Shared `packages/shared` types, castle room/floor geometry bounds, puzzle schemas, and stair graph constants keep client and server strictly synchronized.
- **Castle Layout Strategy (Hand-Crafted + Randomized Variations):** A **hand-crafted 5-storey castle** with randomized supply/key spawns, randomized secret-panel triggers, and dynamic shifting staircase states—ensuring reliable collision, tight crawl-tunnel clearances, and clean wall-phase navmesh links for easy multiplayer debugging.
- **Voice Chat (Admin-Toggleable):** **WebRTC Proximity Voice Chat** toggled by the Room Admin before a match (peer-to-peer audio routed/signaled through the room; client mic volume telemetry feeds server noise alerts so loud talking attracts Dada Mistri).

### Mode-Specific Engineering Systems
- **Mode State Machine:** Shared castle/AI/networking core wrapped by `SurvivalModeController` (escalation clock, storey fog lockdown, sabotage traps/dust disruption, winner detection) and `EscapeModeController` (Storey 1 bridge build stages, physical hose attachment & routing state, dual-door state, alternating 2-min key scheduler).
- **Navigation Across Dynamic Stairs:** Multi-floor NavMesh / waypoint graph with **dynamic bridge links** updated immediately when stairs shift, plus weighted `WallPhase` cross-room shortcuts for Dada Mistri.
- **Spline-Based Flying Keys:** Server-driven Bezier/Catmull-Rom flight paths ignoring wall colliders so keys visually pass through walls. While `key.state === "FLYING"`, `canPickup = false` is enforced server-side and nearby clients receive short audio-visual glimpse events.
- **Procedural Puzzle Engine:** Seeded puzzle generators (`SymbolCipher`, `BrickBalance`, `GearTumbler`, `PipeValve`) that regenerate on match start, wrong attempts, or timeout/stair-shift mutations.

### Proposed Development Phases
1. **Milestone 1 — Core Prototype (Single Floor):** TypeScript monorepo + Babylon.js PBR blockout of 1 room cluster, 1-slot pickup/throw + bumpable furniture, Dada Mistri blind + noise-seeking + wall-phasing prototype.
2. **Milestone 2 — Multiplayer & Admin Lobby:** Authoritative TS server enforcing 7 players + 3 spectators, admin toggles (Mode, Capture vs 2-Life Multi-Strike, Proximity Voice Chat), crouch/crawl sync, spectator camera switching.
3. **Milestone 3 — Hand-Crafted 5-Storey Castle & Shifting Stairs:** Full 5-floor layout, Hogwarts stair scheduler + telegraphs, hidden rooms & crawl tunnels.
4. **Milestone 4 — Mode Mechanics (Survival & Escape):**
   - *Survival:* Storey fog lockdown, sudden-death ward, sabotage arsenal (throwables, kickable debris, dust disruption, door slams, sound baits).
   - *Escape:* Alternating 2-minute wall-phasing flying keys, two doors with ever-changing puzzles, Storey 1 Hidden Faucet + physical hose hookup, bricks/cement/tools bridge construction.
5. **Milestone 5 — PBR Polish, Spatial Audio & Playtesting:** PBR materials/lighting, 3D spatial audio, WebRTC voice tuning, and playtesting across both modes.

---

## 10. Locked Decisions & Configurable Room Settings

### Locked Design & Tech Decisions
- **Stack & Rendering:** **TypeScript + Babylon.js** (**Stylized / Realistic PBR**) with a **Thin Authoritative Server + Heavy Client Compute**.
- **Castle Authoring:** **Hand-crafted 5-storey layout** with randomized item spawns, secret switches, and shifting stair pairings.
- **Inventory:** **1 active inventory slot** per player across both modes.
- **Escape Bridge & Faucet:** Bridge located on **Storey 1**; **Hidden Faucet** connects to the bridge mixing site via a **physical hose**.
- **Flying Key Cadence:** **Alternating 2-minute flights** (`2:00` Key 1 -> `4:00` Key 2 -> `6:00` Key 1...) until picked up.

### Room Admin Pre-Match Settings
- **Game Mode:** `Survival (Battle Royale)` or `Escape (Co-op)`
- **Catch / Elimination Rule:** `Capture System (Masonry Cell)` or `Classic Granny Multi-Strike (2 Lives)`
- **Proximity Voice Chat:** `Enabled` (mic loudness alerts Dada Mistri) or `Disabled` (quick-ping/text only)

### Remaining Minor Details to Tune During Milestone 1–4
1. **Node.js Server Library:** `Colyseus` (built-in room schemas & 7p/3s seat management) vs `Socket.IO` + custom tick loop.
2. **Physical Hose Routing Behavior:** Whether the hose stretches continuously along waypoints from the Storey 1 Faucet to the bridge or snaps between fixed wall hooks/floor channels (and whether Dada Mistri or rivals can pull/unplug it).
3. **Lobby Pace Presets:** Exact timer values for stair shifts and Survival fog lockdown intervals after initial playtesting.
