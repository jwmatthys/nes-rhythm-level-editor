We've established a distinctive core game loop, and I think it's worth documenting the decisions we've actually made before introducing additional mechanics. This first specification focuses on gameplay, visual design, and NES hardware constraints. I'll keep the MusicXML compiler and unresolved scoring details separate.

Below is a Markdown game design document, ready to copy into `GAME_DESIGN.md`.

# NES Rhythm Game

## Game Design Document

**Version:** 0.1

**Status:** Initial design specification

**Target platform:** Nintendo Entertainment System (NES), NTSC

---

## 1\. Game Overview

NES Rhythm Game is a rhythm\-based survival game in which the player defends a stationary spacecraft against incoming colored projectiles.

The spacecraft occupies the center of the screen. Its circular hull consists of alternating red and blue membrane segments that can be rotated in discrete 45\-degree increments.

Colored projectiles approach the ship from eight directions. The player must rotate the hull so that each projectile encounters a matching\-colored membrane, allowing it to enter the ship safely.

Once inside, the player must destroy the projectile by pressing the A button as it reaches a crosshair at the center of the ship.

Projectiles that strike the wrong\-colored outer hull or reach the inner hull without being destroyed damage the spacecraft.

The game incorporates rhythmic timing into both rotation and projectile destruction. Performing these actions precisely in time with the music restores ship health.

**The player's objective is to survive by combining spatial coordination with rhythmic accuracy.**

There is no conventional point\-based scoring system. Ship health serves as the primary measure of success.

---

## 2\. Core Gameplay Loop

Each projectile progresses through the following sequence:

1. **Spawn:** A red or blue projectile appears at the edge of the screen.
2. **Approach:** The projectile travels toward the center along one of eight predefined trajectories.
3. **Hull alignment:** The player rotates the ship to present a matching\-colored membrane.
4. **Hull entry:** A correctly aligned projectile passes through the hull. An incorrectly aligned projectile collides with it and causes damage.
5. **Core interception:** The player presses A to destroy the projectile near the central crosshair.
6. **Resolution:**
    - A perfectly timed shot will award 6 HP.
    - An early or late successful shot awards 1 HP.
    - An undestroyed projectile strikes the inside of the hull and causes damage.

The player must simultaneously monitor incoming projectiles, anticipate their arrival, rotate the hull, and perform accurately timed interceptions.

---

## 3\. Player Spacecraft

### 3.1 Appearance

The spacecraft is represented by a small circular outline positioned at the center of the screen.

Its components are:

- **Hull:** A thin circular membrane divided into four alternating red and blue quadrants.
- **Core:** A small, thin crosshair at the center.
- **Interior:** Empty space through which projectiles travel after entering the hull.

The ship does not move across the screen.

### 3.2 Dimensions

Initial graphical targets:

- Hull diameter: approximately 32 pixels.
- Crosshair: approximately 11 × 11 pixels.
- Crosshair thickness: 1 pixel.

These dimensions may be adjusted during implementation.

The relatively small ship leaves most of the screen available for incoming projectiles.

### 3.3 Hull rotation

The hull supports eight discrete rotational orientations.

Each orientation is separated by 45 degrees.

- Pressing Left rotates the hull 45 degrees counterclockwise.
- Pressing Right rotates the hull 45 degrees clockwise.
- Holding a direction does not cause repeated rotation.
- Each new button press produces exactly one rotation.

Rotation changes the positions of the colored membranes but does not move the spacecraft or central crosshair.

The hull's collision configuration changes immediately when a rotation is registered.

### 3.4 Hull colors

The hull contains four 90\-degree arcs arranged in alternating colors:

- Red
- Blue
- Red
- Blue

Opposite arcs have the same color.

Because of this symmetry, rotating the hull 180 degrees produces an identical color arrangement, even though the game maintains eight logical orientations.

---

## 4\. Incoming Projectiles

### 4.1 Appearance

Projectiles are small, colored dots.

Two projectile colors are currently defined:

- Red
- Blue

Each projectile is represented by one 8 × 8 NES hardware sprite.

### 4.2 Trajectories

Projectiles approach the spacecraft along eight fixed directions.

The trajectories are separated by 45 degrees, with the entire arrangement offset by 22.5 degrees.

The approach angles are:

| Direction | Angle |
| --- | --- |
| 1 | 22.5° |
| 2 | 67.5° |
| 3 | 112.5° |
| 4 | 157.5° |
| 5 | 202.5° |
| 6 | 247.5° |
| 7 | 292.5° |
| 8 | 337.5° |

All trajectories pass through the center of the spacecraft.

There are no purely horizontal, vertical, or conventional 45\-degree diagonal trajectories.

### 4.3 Trajectory implementation

Projectile trajectories will use precomputed coordinate data.

Because the eight trajectories are symmetrical, opposite directions can share trajectory information.

The implementation should exploit coordinate reflection and swapping to minimize ROM storage.

No runtime trigonometric calculations are required.

### 4.4 Projectile speeds

Four discrete speed settings are supported.

Initial values:

| Speed | Movement |
| --- | --- |
| Slow | 1 pixel/frame |
| Medium | 2 pixels/frame |
| Fast | 3 pixels/frame |
| Very fast | 4 pixels/frame |

Each projectile maintains a constant speed throughout its trajectory.

Different projectiles may move at different speeds simultaneously.

The four speed settings represent approximate distance traveled along the trajectory per frame. Precomputed coordinates will account for diagonal movement.

There is no acceleration or deceleration.

### 4.5 Simultaneous projectiles

The initial implementation supports a maximum of **eight active projectiles**.

This limit is intended to balance gameplay complexity and NES hardware constraints.

Each projectile occupies one hardware sprite, ensuring that the eight\-sprites\-per\-scanline limit cannot be exceeded by projectiles alone.

Waves are authored with at most one projectile scheduled to arrive at any
particular musical time. Multiple projectiles may travel simultaneously.

---

## 5\. Hull Collision Mechanics

### 5.1 Outer hull

When a projectile reaches the outer hull, its color is compared with the membrane at the point of contact.

**Matching colors:**

- The projectile passes through the membrane.
- No damage occurs.
- The projectile continues toward the core.

**Mismatched colors:**

- The projectile collides with the hull.
- The ship loses health.
- The projectile disappears.

### 5.2 Hull entry

Hull entry is treated as an instantaneous collision event.

Once a projectile has successfully entered the hull, subsequent hull rotations do not affect it until its final resolution.

A projectile does not need to remain aligned with the membrane while visually passing through it.

### 5.3 Inner hull

A projectile that passes the central crosshair without being destroyed continues along its original trajectory.

When it reaches the opposite side of the hull, it collides with the inner surface.

**Inner hull collisions always cause damage, regardless of projectile color or hull orientation.**

The projectile disappears following the collision.

There are no harmless projectile escapes.

### 5.4 Boundary handling

The precise collision rules for projectiles contacting the boundary between differently colored membranes remain to be finalized.

The implementation should provide deterministic behavior and avoid visually ambiguous collisions.

---

## 6\. Core Interception

### 6.1 Central crosshair

The crosshair is a stationary target at the center of the spacecraft.

It does not rotate with the hull.

### 6.2 Destruction

Each distinct press of A fires a laser blast toward the central crosshair.
Holding A does not repeat the shot. The blast consists of four thin,
one-pixel-wide diagonal lines extending inward from near the hull. Its
animation lasts exactly three NTSC frames.

A single press destroys every eligible projectile within the interception
window. Projectiles are eligible only after successfully entering the outer
hull; their colors and approach directions do not affect eligibility. The
window includes positions both before and after the projectile crosses the
center.

Successfully intercepted projectiles disappear immediately and cannot cause
subsequent damage. Every shot costs 1 HP, whether it succeeds or misses, and
there is no missed-shot cooldown. The laser effect appears on every shot.
A missed shot therefore loses 1 HP; with one intercepted projectile, an
imperfect hit awards 1 HP (net zero). One award applies per successful shot,
regardless of how many projectiles it destroys. A perfect hit awards 6 HP
(net +5). If a shot intercepts targets with mixed timing, it is perfect
when at least one intercepted projectile is within its perfect window.

The shot's cost and award are netted before health is updated, so a
successful shot at 1 HP does not cause a temporary game over. Rotation
rewards, the net shot result, and collision damage are combined after
movement before health is clamped once.

### 6.3 Timing accuracy

Interceptions are evaluated relative to the projectile's scheduled arrival at the center.

Three successful timing categories are defined:

**Early**

- The projectile is approaching the center.
- The player destroys it before the ideal moment.
- Awards 1 HP.

**Perfect**

- The player destroys the projectile at its intended musical arrival time.
- Awards 6 HP.

**Late**

- The projectile has passed the center but remains within the valid interception window.
- The player destroys it.
- Awards 1 HP.

If the projectile is not destroyed before reaching the inner hull, it causes damage.

Perfect timing uses inclusive windows relative to the scheduled arrival:
Easy ±3 frames, Normal ±2 frames (default), and Hard ±1 frame. This musical
window is distinct from spatial interception eligibility. The maximum early
and late interception windows remain undecided; the difficulty menu is
future work.

---

## 7\. Health System

### 7.1 Starting health

The spacecraft begins with:

**100 health points (HP).**

Maximum health is also 100 HP.

Health cannot exceed this maximum.

### 7.2 Health recovery

Two actions can restore health.

| Action | Health restored |
| --- | --- |
| Perfectly timed hull rotation | \+1 HP |
| Early or late successful shot | \+1 HP per shot |
| Perfectly timed successful shot | \+6 HP per shot |

### 7.3 Health loss

Three events cause damage:

- Projectile collision with the outer hull.
- Projectile collision with the inner hull.
- Each laser shot.

Each hull collision causes 5 HP of damage; each shot costs 1 HP. Health is
clamped between 0 and 100. All same-frame rotation and shot rewards, shot
cost, and collision damage are netted before applying and clamping health.

### 7.4 Game over

The game ends when ship health reaches zero.

### 7.5 No conventional score

The game does not maintain a separate numerical score.

Health is the primary resource through which the player's performance is evaluated.

This emphasizes survival and recovery rather than point accumulation.

---

## 8\. Rhythm Mechanics

Music is central to gameplay.

Projectile arrivals and player actions are evaluated against a shared musical timing system.

### 8.1 Projectile timing

Each projectile has a scheduled arrival time at the central crosshair.

Its spawn time is determined by:

- Scheduled arrival time.
- Approach direction.
- Projectile speed.
- Distance traveled.

Projectiles with different speeds may arrive at the center on successive beats or subdivisions.
At most one projectile is authored to arrive at each musical time.

### 8.2 Rhythmic rotation

Each distinct rotation within ±3 NTSC frames of a quarter-note beat restores
1 HP. Eighth notes, sixteenth notes, triplets, and other subdivisions do not
independently reward rotation. Multiple distinct rotations in the same beat
window can each earn health, even with no projectile approaching. The
three-frame tolerance and repeated rewards are provisional pending playtesting.

Rotating off the beat remains permitted and does not automatically cause damage.


### 8.3 Rhythmic destruction

Destroying a projectile within the selected perfect window will award 6 HP
per successful shot.

Successful early and late interceptions award 1 HP per shot, regardless of
the number intercepted. Each shot costs 1 HP independently of the result.

### 8.4 Shared timing system

Projectile movement, music playback, and timing judgments must remain synchronized.

The game should use a common musical timing reference rather than independent timing systems.

The detailed implementation will be specified alongside the music engine.
Each song has one fixed tempo; tempo changes within a song are not supported.

---

## 9\. Controls

| NES button | Function |
| --- | --- |
| Left | Rotate hull 45° counterclockwise |
| Right | Rotate hull 45° clockwise |
| A | Attempt to destroy projectile at core |
| B | Reserved for future mechanic |
| Start | Pause game |
| Select | Undecided |
| Up | Unassigned |
| Down | Unassigned |

Left and Right respond to distinct button presses rather than continuous holding.

---

## 10\. Visual Design

### 10.1 Overall aesthetic

The game uses a minimalist space setting.

The screen consists primarily of:

- Black space background.
- Static star field.
- Small central spacecraft.
- Red and blue incoming projectiles.
- Minimal interface elements.

The visual design should emphasize clarity and immediate recognition of incoming threats.

### 10.2 Space background

The black background contains a sparse, deterministic distribution of
approximately 40 to 60 small, dim stars rendered using background tiles.
Most stars occupy one pixel. The health bar and the spacecraft's immediate
surroundings remain clear.

Stars do not scroll or animate during ordinary gameplay.

The star field should remain visually subordinate to projectiles.

### 10.3 Spacecraft

The hull is a thin circular outline with alternating red and blue sections.

The crosshair is small, thin, and visually distinct from the hull.

The ship remains centered throughout gameplay.

### 10.4 Health display

The spacecraft's health is represented by a horizontal green bar centered at the top of the screen.

- Maximum health is 100 HP; maximum bar width is 200 pixels.
- At full health, the bar extends from x=28 through x=227.
- Each health point corresponds to two horizontal pixels. Losing one HP removes one pixel from each end; recovering one HP restores one pixel at each end.
- The bar always contracts and expands symmetrically, and disappears completely at zero HP.
- The bar remains green regardless of health. No numerical health indicator is displayed.
- The bar is stationary and does not animate independently of health changes.
- The bar occupies y=16 through y=19 and uses background tiles, not hardware sprites.

For integer health between 0 and 100, its horizontal position is:

```
left = 128 - health
right = 127 + health
width = 2 * health
```

Visible structural degradation of the hull is not planned.

### 10.5 Collision feedback

The game provides visual feedback when projectiles collide with the hull.
Each available A-button shot also produces a brief, bright laser blast:
four one-pixel diagonal beams converge inward from near the hull toward the
crosshair for three NTSC frames, whether or not a projectile is intercepted.

Effects should avoid excessive sprite usage or expensive graphical updates.

### 10.6 Beat metronome

A one-pixel gray border at the outer edges of the 256-by-240 screen flashes
for three NTSC frames on each quarter-note beat. It is a visual timing
reference, not a collision object. Overscan may hide the outermost pixels.

---

## 11\. NES Hardware Requirements

### 11.1 Target hardware

The game targets the original NTSC NES.

Initial development will use:

- C with the cc65 toolchain.
- Limited 6502 assembly where necessary.
- NROM (Mapper 0) for the initial prototype.
- Standard NES controller.
- Native 256 × 240 resolution.

### 11.2 Background rendering

The stationary spacecraft will be rendered using background tiles rather than hardware sprites.

This includes:

- Circular hull.
- Central crosshair.

Hull rotation will use pre\-rendered graphical arrangements.

The alternating\-color symmetry allows the eight logical orientations to share four distinct graphical arrangements.

### 11.3 Sprite rendering

Incoming projectiles use hardware sprites.

Each projectile occupies one 8 × 8 sprite.

The initial maximum of eight projectiles ensures that projectile rendering alone does not exceed the NES's eight\-sprites\-per\-scanline limit.

### 11.4 Trajectory optimization

Projectile positions will be calculated using precomputed trajectory data.

The implementation should:

- Avoid runtime trigonometry.
- Avoid floating\-point calculations.
- Exploit symmetry between trajectories.
- Minimize per\-frame CPU overhead.
- Keep projectile timing deterministic.

### 11.5 Background updates

Hull rotations require background graphics updates during the PPU's vertical blanking interval.

The implementation must account for the limited time available for VRAM updates.

The graphics system should be designed to avoid excessive updates when rotating the hull.

---

## 12\. Initial Prototype Scope

The first playable prototype should include:

1. A static star field.
2. A small central spacecraft.
3. Eight discrete hull orientations.
4. Left/Right rotation controls.
5. Red and blue projectiles.
6. Eight approach directions.
7. Four projectile speeds.
8. A maximum of eight simultaneous projectiles.
9. Outer hull color matching.
10. Central A\-button interception.
11. Inner hull collisions.
12. Ship health.
13. Basic damage and recovery.
14. A simple musical timing reference.

The prototype does not require:

- A title screen.
- Song selection.
- Multiple difficulty levels.
- Elaborate visual effects.
- A separate scoring system.
- The B\-button mechanic.
- Automatic MusicXML conversion.

---

## 13\. Open Design Questions

The current intended shot and health rules are in Sections 6–8. The following
decisions are intentionally deferred.

### Gameplay

- Whether rotation has any cooldown beyond requiring a new button press.

### Timing

- Maximum early and late interception windows.
- Other simultaneous musical-event behavior.

### Graphics

- Final hull artwork and dimensions.
- Collision animations.
- Destruction effects.

### Music

- Music playback engine.
- Musical event format.
- Song structure.
- MusicXML integration.

---

## 14\. Design Principles

The following principles should guide development.

**1\. Musical accuracy should be rewarding, not mandatory for basic survival.**

Players can defend the ship with imperfect timing, but precise rhythmic performance restores health.

**2\. Every projectile presents a meaningful threat.**

A projectile must be admitted through the correct\-colored membrane and subsequently destroyed. Failure at either stage causes damage.

**3\. The visual interface should remain simple.**

The player must be able to identify projectile colors, trajectories, and hull orientation immediately.

**4\. Gameplay should exploit the NES's strengths.**

Precomputed trajectories, discrete rotation, limited sprites, and background\-tile graphics should keep the game efficient on original hardware.

**5\. Musical timing should determine gameplay events.**

Projectile movement should support musical timing rather than establish an independent rhythm.

**6\. Complexity should emerge from combinations of simple mechanics.**

Eight directions, four speeds, two colors, and discrete hull rotation provide substantial gameplay variety without requiring complicated controls.

---

## 15\. Future Development

Once the central gameplay loop is established, subsequent design work may address:

- Additional mechanics using the B button.
- Musical composition and song structure.
- MusicXML\-based event authoring.
- Difficulty progression.
- More elaborate projectile patterns.
- Visual and audio feedback.
- Game menus and presentation.

These additions should preserve the simplicity of the core mechanics.

---

### Notes for the next revision

The maximum early and late interception windows remain unresolved.

One technical issue also deserves attention before implementation: **the four\-color hull needs to rotate in 45\-degree steps while remaining a background graphic.** We should prototype the NES tile and palette arrangements early, particularly the speed of switching orientations.

Otherwise, I think this is a strong **version 0.1 game design specification**. It captures the decisions we've made without prematurely expanding the game's scope.

**Main documentation choices:** I've separated established mechanics from provisional implementation values and unresolved design questions. That should make the document useful both for continued design discussions and for eventual implementation with GitHub Copilot.

