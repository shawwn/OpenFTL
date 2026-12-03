# Mechanics reference

Ship loadouts, weapon stats, layouts and art are never hard coded: they are read from the
player's own data file, so they always match the installed game version and any mods.

The rules below are not stored in the data files. Values marked "game" in `RULES`
(`src/combat.js`) and `INTERIOR` (`src/interior.js`) follow community documentation of
the original game; everything else is an estimate and should be checked and tuned.

Matched to published descriptions:

* Evasion by engine power: 5, 10, 15, 20, 25, 28, 31, 35 percent (FTL wiki, Engines).
* Manning the helm and manning engines each add +5%, +7% or +10% evasion by crew skill rank.
* Crew skills: piloting and engines gain 1 experience per dodged shot while manned, shields gain 1 per shot
  blocked while manned. Ranks need 15 / 15 / 55 experience each (13 / 13 / 50 for humans).
* Manned shields recharge 10% / 20% / 30% faster by skill rank; manned engines charge the FTL drive
  10% / 17% / 25% faster.
* Reactor bars cost 30 scrap up to 5, then 20 (6 to 10), 25 (11 to 15), 30 (16 to 20), 35 (21 to 25).
* Nobody in the piloting room: no evasion at piloting level 1; 50% / 80% of engine evasion at levels 2 / 3.
* Beams cannot be dodged.
* Shield layer recharge: 2 s for layers 1 and 2, 1.72 s for layer 3, 1.5 s for layer 4, 1.33 s for layer 5.
* Lasers and similar shots take down one shield layer each; missiles and bombs ignore shields.
* Conventional weapons deal 15 crew damage per point of hull damage to crew in the room.
* Fires die out below 10% oxygen. Closed doors slow fire spread by 1.75x.
* The FTL drive takes 67.9 s to charge at engine level 1 with nobody in engines, and charges only with crew
  in the piloting room. (Charge speed at higher engine levels is still an estimate.)

Still estimates (to verify): oxygen fill and drain rates, breach and airlock venting rates,
medbay healing, crew movement speed, repair, fire fighting and breach patching speeds,
fire damage to systems and crew, suffocation damage, weapon charge loss when unpowered,
the weapons manning bonus, ion lock duration, weapons, repair and combat skills, and reward amounts.

Runs (estimates unless noted):

* The first sector uses the `STANDARD_SPACE` sector description, as in the game; later sectors pick any eligible description, and unique ones appear once.
* Each sector description entry adds between its min and max copies of an event; leftover beacons are empty.
* Map shape, starting fuel (16), scrap (30), store prices, reward amounts, upgrade costs when the data has none, and enemy scaling by sector are this engine's own choices.
* The pursuing fleet moves only when the player jumps, starts a few jumps in, and beacons it reaches become
  fights against a strong warship that pay 1 fuel. Its speed per jump and the choice of warship (the toughest
  ordinary enemies in the data, two sectors stronger) are estimates.

Boarding:

* game: a system wrecked by sabotage (or fire) costs the ship 1 hull point.
* game: teleporters ignore shields.
* game: Mantis deal double hand to hand damage and Engi half; each combat skill rank adds 10% (combat skill
  experience is not modeled yet).
* Estimates: base hand to hand damage (8 per second), sabotage speed (9 crew-seconds per bar), teleporter
  recharge (20 / 15 / 10 s by level), and crew health (100 for every species).
* Boarders currently walk through closed doors; in the game they must break them down.

Hazards:

* game: solar flares strike every 28 to 34 seconds with a 5 second warning, lighting fires on both ships with a
  chance of hull and system damage. (How many rooms burn and how often they also take damage are estimates.)
* game: asteroids are stopped by a shield layer like a 1 damage shot.
* Pulsar bursts ionize systems by 1 + half their power, the formula on the game wiki's hazard page; how often
  they come and how many systems they hit are estimates.
* Estimates: asteroid frequency, and ion storms halving reactor output for the fight.

Sensors and cloaking:

* game: sensors show your own rooms at level 1, enemy rooms at level 2 and enemy weapon charge at level 3;
  manning adds a level; nebulas blind sensors. Rooms with your own crew in them are always visible.
* game: cloaking adds 60% evasion, enemy weapons do not charge while you are cloaked, firing while cloaked
  shortens the cloak, and a level 1 cloak lasts 5 seconds.
* Estimates: cloak length at levels 2 and 3 (10 s, 15 s), cloak recharge (20 s), and how much each volley
  fired while cloaked shortens it.

Drones:

* Drone types, power, firing cooldown and the weapon a drone fires come from the drone blueprints.
* game: boarding drones have 150 health and breach the room they land in.
* Estimates: attack drone cooldown when the blueprint has none (3 s), defense drone reaction time (1.2 s) and
  which shots it can stop (missiles, bombs and asteroids; lasers too for 2+ power defense drones), repair drone
  speed, hull repair drone speed and total, and how many drone parts enemies carry.

Weapon behaviors (all read from the blueprints):

* A weapon's boost entry adds its amount to cooldown reduction, damage or shots for each consecutive volley,
  up to its count, and the build-up is lost when the weapon is unpowered.
* Charge weapons hold one charge per cooldown, up to their charge levels, and fire every stored charge at once
  when full. (Firing a charge weapon before it is full is not supported yet.)
* game: radius weapons (flak) land anywhere inside a circle around the target room and can miss it entirely.
  The fake flak pieces the game also fires are not modeled.

Augments (names, titles, prices, stacking and slots come from the augment blueprints):

* game: each Automated Re-loader (AUTO_COOLDOWN) divides weapon cooldown by 1.1, stacking additively.
* game: each Shield Charge Booster (SHIELD_RECHARGE) adds 15% shield recharge rate, stacking additively.
* game: FTL Recharge Boosters (FTL_BOOSTER) multiply FTL charge time by 0.8, 0.67 and 0.57 for one, two and three.
* Other augments can be owned and sold but their effects are not modeled yet. A ship holds 3 augments.

Crew species (by crew blueprint name):

* Health: Rock 150, Crystal 125, Zoltan (`energy`) 70, others 100.
* Walking speed relative to a human, from community measurements: Mantis 1.18, Crystal 0.81, Lanius (`anaerobic`) 0.85, Rock 0.51.
* Engi repair, fight fires and patch breaches twice as fast; Rock are immune to fire.
* Not modeled yet: Zoltan powering systems, Lanius draining oxygen and needing none, Slug sensing crew, Crystal lockdown, and suffocation differences.

Running out of fuel (this engine's own design): you can send a distress signal; the fleet advances one step,
and then a trader may sell or give you fuel, a hostile ship may answer, or nobody comes. You can keep trying
until the fleet catches you, or give up.

Hacking and mind control:

* game: a hacking pulse lasts 4, 7 or 10 seconds by hacking power, followed by a 20 second cooldown.
* game: while the drone is attached, the hacked ship's crew are locked out of that room and its interior is visible.
* game: a pulsed medbay damages crew instead of healing; a pulsed teleporter pulls that ship's boarders home;
  pulsed shields and weapons lose their layers and charge.
* game: Slugs are immune to mind control, and mind control needs sight of the target.
* game: with no enemy ship around (only hazards or boarders), the FTL drive's base charge time is 23 seconds.
* Estimates: launching a hacking drone uses a drone part; drone travel time (1.5 s); a defense drone shoots it
  down half the time; repair speed on the locked system is halved; mind control lasts 14 / 20 / 28 seconds with
  a 20 second recharge; hacked medbay damage rate. Mind control's health and combat bonuses are not modeled.

Power and medical:

* game: each Zoltan supplies one bar to the system in its room, outside the reactor and unaffected by ion storms.
* game: the backup battery adds 2 bars (4 when upgraded) for 30 seconds, then recharges for 20 seconds.
* Estimates: Lanius drain 2% oxygen per second from their room and do not suffocate; clone time 12 / 9 / 7 s by
  clone bay level; clones keep 80% of their experience; a fight is not lost while someone is waiting to be cloned.
