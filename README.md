# OpenFTL

An unofficial, open source engine for *FTL: Faster Than Light* that runs in a web browser, including on iPhone.

OpenFTL contains **no game content**. It plays using the data file from your own copy of FTL, which it reads in your browser. Nothing is uploaded anywhere.

## Playing

1. Find the game's data in your FTL install:
   * Version 1.6 and later: `ftl.dat`
   * Older versions: `data.dat` and `resource.dat`
2. On iPhone, copy the file(s) into iCloud Drive or the Files app.
3. Open the page, tap **Choose your data file**, and pick the file(s). The page remembers them in this browser for next time, where storage allows.
4. Optional: in Safari, tap Share, then **Add to Home Screen**. OpenFTL then opens full screen like an app and works offline (your data file stays saved in the browser). Updates download in the background and apply the next time you open it.
5. Pick your ship, then **Start a run** (the full journey) or **Quick battle** (one fight against the opponent you pick).

### Controls

* **Systems**: `+` and `−` add or remove reactor power. Shields take power in pairs (two bars per shield layer).
* **Drones**: drone cards sit after the weapons in the Weapons tab; tap one to launch or power it (the first launch in a fight uses a drone part).
* **Weapons**: tap a weapon card, then tap a room on the enemy ship to aim. The round button powers a weapon on or off. With **Autofire** on, weapons keep firing at their target.
* **Crew**: tap a crew member (on the ship or in the Crew tab), then tap a room to send them there. Crew fight fires, patch breaches and repair systems in the room they are in. Someone has to be at the helm for the ship to dodge; crew at stations also speed up weapons, shields and engines.
* **Teleporter** (ships that have one): put crew in the teleporter room, then use Send crew in the Crew tab and tap an enemy room. Recall brings them back once it recharges. Crew still aboard an enemy ship when it breaks apart are lost.
* **Hacking and mind control** (ships that have them): buttons in the Crew tab. Hack, then tap an enemy system room; Pulse when ready. Mind control, then tap an enemy crew member.
* **Doors**: tap a door to open or close it. Purple doors are airlocks: opening one vents that room to space, which puts out fires (and suffocates anyone inside). The Crew tab has open all and close all buttons.
* **Pause**: the button at the top, or Space on a keyboard. Keys 1 to 9 select weapons.

## Hosting

It is a static site with no build step. To serve it from this repo, turn on GitHub Pages (Settings, Pages, deploy from the `main` branch, root folder). Locally: `npm run serve`, then open http://localhost:8080.

## What works so far

This is the first playable slice: one ship against one enemy.

* Reads both archive formats (PKG `ftl.dat`, and legacy `data.dat` with `resource.dat`)
* Ship blueprints, layouts, hull art, room interiors, weapon art and projectile animations from your data
* Reactor power, shields, engines and evasion, weapon charging, missiles, ion, beams, system damage and repair
* Weapon behaviors from the blueprints: chain weapons that speed up (or hit harder) with each volley, charge weapons that store several volleys, and flak style weapons whose shots scatter around the target room
* Crew that walk between rooms, man stations, repair, fight fires, patch breaches and heal in the medbay, and gain piloting, engines and shields skill ranks
* Oxygen per room, doors and airlocks, fire that spreads and burns systems, hull breaches
* Enemy AI (power, targeting, and crew damage control), victory by destroying the ship or its crew, defeat, and chaining fights

* Runs: eight sectors of beacons built from your sector data, fuel and scrap, events with choices and requirements (including blue options), event ships with their own outcomes when destroyed or when their crew dies, rewards, stores, system and reactor upgrades, and weapon cargo

* In a run: the FTL drive charges during fights (someone must be in the piloting room), so you can jump away; enemies can offer to surrender; the run is saved between beacons and can be continued later in the same browser

* The pursuing fleet: it moves only when you jump, and beacons it reaches become hard fights that pay only fuel

* Boarding: crew teleporter (send crew from the teleporter room to an enemy room, and recall them), hand to hand fighting, boarders sabotaging systems, enemies that board you, and boarding parties from events

* Hazards from events: solar flares, asteroid fields, pulsars, ion storms, and nebulas (which blind sensors)
* Sensors: what you can see inside your own ship and the enemy's, and enemy weapon charge at the top level
* Cloaking: a Cloak button in fights for ships that have it; the enemy uses it too

* Drones from your drone blueprints: attack and beam drones, defense drones that shoot down missiles and asteroids, anti-personnel and system repair drones, hull repair drones, and boarding drones; launching uses a drone part. Hacking drones are not supported yet

* Weapon sound effects from your data (launch, hit, shield and miss sounds), with a sound on/off button. The sound file mapping is read loosely and has not been checked against real data yet, and formats your browser cannot decode are skipped

* Augments from your blueprints: ships start with theirs, stores sell them, rewards can include them, and the ship screen sells them back. Effects are modeled for the weapon re-loader, shield charge booster and FTL recharge booster; others can be owned but do nothing yet

* Hacking: launch a hacking drone at an enemy system (uses a drone part), which locks their crew out of that room and lets you see inside; pulse it to knock the system out. Mind control: turn an enemy crew member you can see to your side for a while. The enemy uses both

* Zoltan crew power one bar of the system in their room; Lanius drain oxygen and need none; a clone bay brings dead crew back; a backup battery adds power for a while (Battery button)

Not yet: most augment effects, artillery, weapons, repair and combat skills, music.

Tuning numbers are in `RULES` (`src/combat.js`) and `INTERIOR` (`src/interior.js`). They are approximations to tune, not values taken from the game.

## Development

* `npm test` builds a placeholder data pack with original shapes and made up names (`tools/make_test_pack.py`), then runs the unit tests.
* `python3 tools/e2e.py` runs a headless browser smoke test against that pack and saves screenshots to `shots/`.

Source layout:

| File | Purpose |
| --- | --- |
| `src/archive.js` | Reads the packed data files |
| `src/xml.js` | Lenient XML reader (the game's XML is not always well formed) |
| `src/data.js` | Blueprints, layouts, animations, text and images |
| `src/combat.js` | Combat simulation |
| `src/interior.js` | Crew, doors, oxygen, fire and breaches |
| `src/ai.js` | Enemy captain |
| `src/events.js` | Reads and plays events, event ships and sector descriptions |
| `src/campaign.js` | Runs: sector maps, fuel and scrap, rewards, stores and upgrades |
| `src/campaign-ui.js` | Map, event, store and ship screens |
| `src/save.js` | Saving and resuming a run |
| `src/render.js` | Canvas drawing |
| `src/main.js` | Setup screen, controls and game loop |

## Legal

FTL: Faster Than Light is made by Subset Games. This project is not affiliated with or endorsed by them. Please buy the game; you need it to play this.
