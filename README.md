# OpenFTL

An unofficial, open source engine for *FTL: Faster Than Light* that runs in a web browser, including on iPhone.

OpenFTL contains **no game content**. It plays using the data file from your own copy of FTL, which it reads in your browser. Nothing is uploaded anywhere.

## Playing

1. Find the game's data in your FTL install:
   * Version 1.6 and later: `ftl.dat`
   * Older versions: `data.dat` and `resource.dat`
2. On iPhone, copy the file(s) into iCloud Drive or the Files app.
3. Open the page, tap **Choose your data file**, and pick the file(s). The page remembers them in this browser for next time, where storage allows.
4. Pick your ship and an opponent, then **Launch**.

### Controls

* **Systems**: `+` and `−` add or remove reactor power. Shields take power in pairs (two bars per shield layer).
* **Weapons**: tap a weapon card, then tap a room on the enemy ship to aim. The round button powers a weapon on or off. With **Autofire** on, weapons keep firing at their target.
* **Pause**: the button at the top, or Space on a keyboard. Keys 1 to 9 select weapons.

## Hosting

It is a static site with no build step. To serve it from this repo, turn on GitHub Pages (Settings, Pages, deploy from the `main` branch, root folder). Locally: `npm run serve`, then open http://localhost:8080.

## What works so far

This is the first playable slice: one ship against one enemy.

* Reads both archive formats (PKG `ftl.dat`, and legacy `data.dat` with `resource.dat`)
* Ship blueprints, layouts, hull art, room interiors, weapon art and projectile animations from your data
* Reactor power, shields, engines and evasion, weapon charging, missiles, ion, beams, system damage and repair
* Enemy AI, victory and defeat, and chaining fights

Not yet: crew movement and combat, fire and breaches, oxygen, drones, sensors, the sector map, events, stores, sound and music.

Combat numbers (shield recharge time, evasion per engine bar, repair speed and so on) are in `RULES` in `src/combat.js`. They are approximations to tune, not values taken from the game.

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
| `src/ai.js` | Enemy captain |
| `src/render.js` | Canvas drawing |
| `src/main.js` | Setup screen, controls and game loop |

## Legal

FTL: Faster Than Light is made by Subset Games. This project is not affiliated with or endorsed by them. Please buy the game; you need it to play this.
