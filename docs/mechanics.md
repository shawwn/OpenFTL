# Mechanics reference

Ship loadouts, weapon stats, layouts and art are never hard coded: they are read from the
player's own data file, so they always match the installed game version and any mods.

The rules below are not stored in the data files. Values marked "game" in `RULES`
(`src/combat.js`) and `INTERIOR` (`src/interior.js`) follow community documentation of
the original game; everything else is an estimate and should be checked and tuned.

Matched to published descriptions:

* Evasion by engine power: 5, 10, 15, 20, 25, 28, 31, 35 percent (FTL wiki, Engines).
* Manning the helm and manning engines each add +5% with untrained crew (+7, +10 with skill, not modeled yet).
* Nobody in the piloting room: no evasion at piloting level 1; 50% / 80% of engine evasion at levels 2 / 3.
* Beams cannot be dodged.
* Shield layer recharge: 2 s for layers 1 and 2, 1.72 s for layer 3, 1.5 s for layer 4, 1.33 s for layer 5.
  Untrained crew manning shields raise the recharge rate by 10%.
* Lasers and similar shots take down one shield layer each; missiles and bombs ignore shields.
* Conventional weapons deal 15 crew damage per point of hull damage to crew in the room.
* Fires die out below 10% oxygen. Closed doors slow fire spread by 1.75x.
* The FTL drive takes 67.9 s to charge at engine level 1 with nobody in engines, charges only with crew in the
  piloting room, and charges 10% faster with untrained crew manning engines. (Charge speed at higher engine
  levels is still an estimate.)

Still estimates (to verify): oxygen fill and drain rates, breach and airlock venting rates,
medbay healing, crew movement speed, repair, fire fighting and breach patching speeds,
fire damage to systems and crew, suffocation damage, weapon charge loss when unpowered,
the weapons manning bonus, ion lock duration, crew skills, and reward amounts.

Runs (estimates unless noted):

* The first sector uses the `STANDARD_SPACE` sector description, as in the game; later sectors pick any eligible description, and unique ones appear once.
* Each sector description entry adds between its min and max copies of an event; leftover beacons are empty.
* Map shape, starting fuel (16), scrap (30), store prices, reward amounts, upgrade costs when the data has none, and enemy scaling by sector are this engine's own choices.
