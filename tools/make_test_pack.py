#!/usr/bin/env python3
"""Build a small placeholder data pack in the game's archive formats.

Everything here is original placeholder content (simple shapes, made up
names) used only to test OpenFTL's readers and gameplay without the real
game data. Writes, into the output directory:

  ftl.dat                    PKG format (one entry stored deflated)
  legacy/data.dat            legacy format, data files
  legacy/resource.dat        legacy format, images

Usage: python3 tools/make_test_pack.py OUT_DIR
"""
import io
import os
import struct
import sys
import zlib

from PIL import Image, ImageDraw

TILE = 35

BLUEPRINTS = """
<weaponBlueprint name="TEST_LASER">
  <type>LASER</type>
  <title id="test_laser_title"/>
  <short>Pulse Pair</short>
  <damage>1</damage><shots>2</shots><sp>0</sp>
  <cooldown>6</cooldown><power>1</power><cost>40</cost><rarity>1</rarity>
  <launchSounds><sound>testZap</sound></launchSounds>
  <image>test_bolt</image>
  <weaponArt>test_gun</weaponArt>
</weaponBlueprint>
<weaponBlueprint name="TEST_MISSILE">
  <type>MISSILES</type>
  <title>Test Rocket</title><short>Rocket</short>
  <damage>2</damage><missiles>1</missiles><shots>1</shots><sp>5</sp>
  <fireChance>5</fireChance><breachChance>5</breachChance>
  <cooldown>9</cooldown><power>1</power><cost>30</cost><rarity>1</rarity>
  <image>test_rocket</image>
  <weaponArt>test_gun</weaponArt>
</weaponBlueprint>
<weaponBlueprint name="TEST_BEAM">
  <type>BEAM</type>
  <title>Test Lance</title><short>Lance</short>
  <damage>2</damage><sp>0</sp><cooldown>11</cooldown><power>2</power><cost>55</cost><rarity>2</rarity>
  <image>test_bolt</image>
  <weaponArt>test_gun</weaponArt>
</weaponBlueprint>
<weaponBlueprint name="TEST_ION">
  <type>LASER</type>
  <title>Test Static</title><short>Static</short>
  <damage>0</damage><ion>1</ion><shots>1</shots><sp>0</sp>
  <cooldown>7</cooldown><power>1</power>
  <image>test_bolt</image>
  <weaponArt>test_gun</weaponArt>
</weaponBlueprint>
<droneBlueprint name="TEST_COMBAT_DRONE">
  <type>COMBAT</type><title>Placeholder Attack Drone</title><short>Attack</short>
  <power>1</power><cooldown>2</cooldown><speed>12</speed><droneImage>test_drone</droneImage>
  <weaponBlueprint>TEST_DRONE_LASER</weaponBlueprint><cost>40</cost><rarity>1</rarity>
</droneBlueprint>
<droneBlueprint name="TEST_DEFENSE_DRONE">
  <type>DEFENSE</type><title>Placeholder Guard Drone</title><short>Guard</short>
  <power>1</power><cost>40</cost><rarity>1</rarity><droneImage>test_drone</droneImage>
</droneBlueprint>
<weaponBlueprint name="TEST_DRONE_LASER">
  <type>LASER</type><title>Drone Zapper</title><short>Zapper</short>
  <damage>1</damage><shots>1</shots><sp>0</sp><cooldown>2</cooldown><power>0</power>
  <image>test_bolt</image><weaponArt>test_gun</weaponArt>
</weaponBlueprint>
<augBlueprint name="AUTO_COOLDOWN">
  <title>Placeholder Loader</title><desc>Weapons charge a little faster.</desc>
  <cost>40</cost><bp>3</bp><rarity>2</rarity><stackable>true</stackable><value>0.1</value>
</augBlueprint>
<augBlueprint name="SHIELD_RECHARGE">
  <title>Placeholder Shield Coil</title><desc>Shields come back a little faster.</desc>
  <cost>45</cost><bp>3</bp><rarity>2</rarity><stackable>true</stackable><value>0.15</value>
</augBlueprint>
<systemBlueprint name="shields">
  <type>shields</type><maxPower>8</maxPower>
  <upgradeCost><level>20</level><level>30</level><level>40</level><level>50</level></upgradeCost>
</systemBlueprint>
<weaponBlueprint name="TEST_CHAIN">
  <type>LASER</type><title>Test Spinner</title><short>Spinner</short>
  <damage>1</damage><shots>1</shots><sp>0</sp><cooldown>10</cooldown><power>2</power><cost>60</cost><rarity>2</rarity>
  <boost><type>cooldown</type><amount>2</amount><count>3</count></boost>
  <image>test_bolt</image><weaponArt>test_gun</weaponArt>
</weaponBlueprint>
<weaponBlueprint name="TEST_CHARGER">
  <type>LASER</type><title>Test Capacitor</title><short>Capacitor</short>
  <damage>1</damage><shots>1</shots><sp>0</sp><cooldown>3</cooldown><power>2</power><cost>60</cost><rarity>2</rarity>
  <chargeLevels>3</chargeLevels>
  <image>test_bolt</image><weaponArt>test_gun</weaponArt>
</weaponBlueprint>
<weaponBlueprint name="TEST_FLAK">
  <type>BURST</type><title>Test Scattergun</title><short>Scatter</short>
  <damage>1</damage><shots>3</shots><sp>0</sp><cooldown>10</cooldown><power>2</power><cost>60</cost><rarity>2</rarity>
  <radius>40</radius>
  <image>test_bolt</image><weaponArt>test_gun</weaponArt>
</weaponBlueprint>
<blueprintList name="TEST_ENEMY_WEAPONS">
  <name>TEST_LASER</name><name>TEST_ION</name><name>TEST_MISSILE</name>
</blueprintList>
<shipBlueprint name="PLAYER_SHIP_TESTBED" layout="testbed" img="testbed">
  <class>Placeholder Cruiser</class>
  <name>Testbed</name>
  <systemList>
    <pilot power="1" room="0" start="true"/>
    <shields power="2" room="1" start="true" img="test_room"/>
    <engines power="2" room="2" start="true"/>
    <oxygen power="1" room="3" start="true"/>
    <weapons power="3" room="4" start="true"/>
    <medbay power="1" room="5" start="true"/>
    <doors power="1" room="6" start="true"/>
    <teleporter power="1" room="7" start="true"/>
    <sensors power="2" room="8" start="true"/>
    <drones power="2" room="9" start="true"/>
  </systemList>
  <droneSlots>2</droneSlots>
  <droneList drones="3" count="2">
    <drone name="TEST_COMBAT_DRONE"/>
    <drone name="TEST_DEFENSE_DRONE"/>
  </droneList>
  <weaponSlots>4</weaponSlots>
  <aug name="SHIELD_RECHARGE"/>
  <weaponList missiles="8" count="3">
    <weapon name="TEST_LASER"/>
    <weapon name="TEST_MISSILE"/>
    <weapon name="TEST_ION"/>
  </weaponList>
  <health amount="30"/>
  <maxPower amount="9"/>
  <crewCount amount="3" class="human"/>
</shipBlueprint>
"""

AUTO = """
<shipBlueprint name="TEST_RAIDER" layout="raider" img="raider">
  <class>Placeholder Raider</class>
  <systemList>
    <pilot power="1" max="3" room="0"/>
    <shields power="2" max="8" room="1"/>
    <engines power="1" max="8" room="2"/>
    <weapons power="3" max="8" room="3"/>
    <oxygen power="1" max="3" room="4"/>
    <cloaking power="1" max="3" room="5"/>
  </systemList>
  <weaponSlots>3</weaponSlots>
  <weaponList missiles="4" load="TEST_ENEMY_WEAPONS"/>
  <health amount="12"/>
  <maxPower amount="7"/>
</shipBlueprint>
<blueprintList name="TEST_ENEMY_SHIPS"><name>TEST_RAIDER</name></blueprintList>
<shipBlueprint name="TEST_BOSS_IGNORED" layout="raider" img="raider">
  <systemList><weapons power="2" room="3"/></systemList>
  <health amount="99"/><maxPower amount="9"/>
</shipBlueprint>
"""

ANIMS = """
<animSheet name="test_gun" w="160" h="48" fw="20" fh="48">weapons/test_gun_strip8.png</animSheet>
<weaponAnim name="test_gun">
  <sheet>test_gun</sheet>
  <desc length="8" x="0" y="0"/>
  <chargedFrame>4</chargedFrame>
  <fireFrame>5</fireFrame>
  <firePoint x="10" y="2"/>
  <mountPoint x="10" y="44"/>
</weaponAnim>
<animSheet name="test_bolt" w="96" h="12" fw="24" fh="12">weapons/test_bolt_strip4.png</animSheet>
<anim name="test_bolt"><sheet>test_bolt</sheet><desc length="4" x="0" y="0"/><time>0.4</time></anim>
<animSheet name="test_rocket" w="16" h="34" fw="16" fh="34">weapons/test_rocket.png</animSheet>
<anim name="test_rocket"><sheet>test_rocket</sheet><desc length="1" x="0" y="0"/><time>1</time></anim>
"""

TEXT = '<text name="test_laser_title">Pulse Pair Mk I</text>\n'

# Original placeholder events and sectors, in the game's event format.
SECTORS = """
<sectorDescription name="STANDARD_SPACE" minSector="0" unique="false">
  <nameList><name>Test Reach</name></nameList>
  <startEvent>TEST_START</startEvent>
  <event name="TEST_HOSTILE" min="4" max="6"/>
  <event name="TEST_STORE" min="1" max="1"/>
  <event name="TEST_CACHE" min="2" max="3"/>
  <event name="TEST_BOARDERS" min="1" max="1"/>
</sectorDescription>
<sectorDescription name="TEST_SECTOR_B" minSector="1" unique="false">
  <nameList><name>Test Drift</name></nameList>
  <startEvent>TEST_START</startEvent>
  <event name="TEST_HOSTILE" min="6" max="8"/>
  <event name="TEST_CACHE" min="1" max="2"/>
</sectorDescription>
"""

EVENTS = """
<event name="TEST_START"><text>Placeholder start beacon. Systems nominal.</text></event>
<textList name="TEST_TEXTS">
  <text>A placeholder raider moves to intercept.</text>
  <text>A second placeholder hostile powers its weapons.</text>
</textList>
<eventList name="TEST_HOSTILE">
  <event><text load="TEST_TEXTS"/><ship load="TEST_RAIDER_SHIP" hostile="true"/></event>
  <event><text>A placeholder raider waits near a bright star.</text><environment type="sun"/><ship load="TEST_RAIDER_SHIP" hostile="true"/></event>
</eventList>
<event name="TEST_BOARDERS"><text>Placeholder intruders beam aboard!</text><boarders min="2" max="2" class="human"/></event>
<event name="TEST_STORE"><text>A placeholder trading post.</text><store/></event>
<event name="TEST_CACHE">
  <text>A placeholder crate drifts nearby.</text>
  <choice><text>Open it.</text>
    <event><text>Placeholder supplies.</text><autoReward level="MED">standard</autoReward>
      <item_modify><item type="fuel" min="1" max="2"/></item_modify></event>
  </choice>
  <choice req="engines" lvl="2"><text>(Engines) Chase the crate.</text><event load="TEST_CHASE"/></choice>
  <choice req="cloaking"><text>Choice that needs a missing system.</text><event/></choice>
  <choice><text>Leave it.</text><event/></choice>
</event>
<event name="TEST_SURRENDER">
  <text>The placeholder raider offers supplies if you stop firing.</text>
  <choice><text>Accept.</text><event><text>They send the supplies over.</text><ship hostile="false"/><autoReward level="LOW">fuel</autoReward></event></choice>
  <choice><text>Refuse.</text><event/></choice>
</event>
<event name="TEST_CHASE"><text>Placeholder chase result.</text><weapon name="TEST_BEAM"/><crewMember amount="1" class="human"/></event>
"""

EVENT_SHIPS = """
<ship name="TEST_RAIDER_SHIP" auto_blueprint="TEST_ENEMY_SHIPS">
  <surrender chance="1.0" min="6" max="8" load="TEST_SURRENDER"/>
  <destroyed><text>Placeholder wreckage.</text><autoReward level="LOW">scrap_only</autoReward></destroyed>
  <deadCrew><text>Placeholder empty ship.</text><autoReward level="HIGH">standard</autoReward></deadCrew>
</ship>
"""

# Player ship: a 6 x 3 tile arrangement. Rooms: id x y w h.
TESTBED_ROOMS = [(0, 6, 1, 1, 1), (1, 4, 0, 2, 1), (2, 0, 1, 2, 1), (3, 4, 2, 2, 1),
                 (4, 2, 0, 2, 2), (5, 2, 2, 2, 1), (6, 4, 1, 2, 1), (7, 0, 2, 2, 1), (8, 6, 0, 1, 1), (9, 2, 3, 2, 1)]
TESTBED_DOORS = [(2, 3, 5, 9, 0), (6, 0, 1, 8, 1), (0, 2, 2, 7, 0), (0, 1, 2, -1, 1), (2, 1, 2, 4, 1), (4, 1, 4, 6, 1), (6, 1, 6, 0, 1), (4, 2, 6, 3, 0), (2, 2, 4, 5, 0), (4, 1, 6, 1, 0)]
# Enemy: tall arrangement.
RAIDER_ROOMS = [(0, 1, 0, 1, 1), (1, 0, 1, 2, 1), (2, 0, 4, 2, 1), (3, 0, 2, 2, 2), (4, 2, 2, 1, 2), (5, 2, 4, 1, 1)]
RAIDER_DOORS = [(2, 4, 2, 5, 1), (0, 1, 1, -1, 1), (1, 1, 0, 1, 0), (1, 2, 1, 3, 0), (1, 4, 3, 2, 0), (2, 2, 3, 4, 1)]


def layout_txt(rooms, doors, ellipse):
    out = ["X_OFFSET", "1", "Y_OFFSET", "1", "HORIZONTAL", "0", "VERTICAL", "0",
           "ELLIPSE", *map(str, ellipse)]
    for r in rooms:
        out += ["ROOM", *map(str, r)]
    for d in doors:
        out += ["DOOR", *map(str, d)]
    return "\n".join(out) + "\n"


def layout_xml(img, mounts):
    m = "\n".join(
        f'<mount x="{x}" y="{y}" rotate="{str(rot).lower()}" mirror="false" gib="1" slide="up"/>'
        for x, y, rot in mounts)
    return f'<img x="{img[0]}" y="{img[1]}" w="{img[2]}" h="{img[3]}"/>\n<weaponMounts>\n{m}\n</weaponMounts>\n'


def png(im):
    b = io.BytesIO()
    im.save(b, "PNG")
    return b.getvalue()


def hull_image(w, h, color):
    im = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([4, 4, w - 5, h - 5], radius=min(w, h) // 3, fill=color, outline=(220, 225, 240, 255), width=4)
    return im


def tone_wav():
    import math, wave
    b = io.BytesIO()
    with wave.open(b, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(22050)
        frames = b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * (880 - i / 30) * i / 22050) * (1 - i / 4410)))
                          for i in range(4410))
        w.writeframes(frames)
    return b.getvalue()


def drone_img():
    im = Image.new("RGBA", (30, 30), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.regular_polygon((15, 15, 13), 6, fill=(200, 210, 120, 255), outline=(60, 60, 40, 255))
    return im


def gun_strip():
    im = Image.new("RGBA", (160, 48), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    for k in range(8):
        x = k * 20
        d.rectangle([x + 6, 4, x + 14, 46], fill=(150, 160, 180, 255))
        glow = int(60 + 190 * min(k, 4) / 4)
        d.rectangle([x + 8, 6, x + 12, 6 + 4 * min(k, 4)], fill=(glow, 220, 255, 255))
    return im


def files():
    hull_p = hull_image(330, 170, (70, 90, 120, 255))
    hull_e = hull_image(150, 250, (120, 70, 70, 255))
    bolt = Image.new("RGBA", (96, 12), (0, 0, 0, 0))
    bd = ImageDraw.Draw(bolt)
    for k in range(4):
        bd.ellipse([k * 24 + 2, 2, k * 24 + 22, 10], fill=(120 + k * 30, 255, 160, 255))
    rocket = Image.new("RGBA", (16, 34), (0, 0, 0, 0))
    ImageDraw.Draw(rocket).polygon([(8, 0), (15, 12), (15, 33), (1, 33), (1, 12)], fill=(255, 210, 90, 255))
    room = Image.new("RGBA", (70, 35), (40, 140, 220, 120))
    person = Image.new("RGBA", (70, 35), (0, 0, 0, 0))
    ImageDraw.Draw(person).ellipse([10, 6, 25, 29], fill=(90, 230, 140, 255))

    data = {
        "data/blueprints.xml": BLUEPRINTS,
        "data/autoBlueprints.xml": AUTO,
        "data/animations.xml": ANIMS,
        "data/text_blueprints.xml": TEXT,
        "data/sector_data.xml": SECTORS,
        "data/events.xml": EVENTS,
        "data/events_ships.xml": EVENT_SHIPS,
        "data/sounds.xml": "<sounds><testZap>test_zap.wav</testZap></sounds>\n",
        "data/testbed.txt": layout_txt(TESTBED_ROOMS, TESTBED_DOORS, (190, 110, 0, 0)),
        "data/testbed.xml": layout_xml((-40, -15, 330, 170), [(250, 20, True), (250, 150, True), (120, 10, True)]),
        "data/raider.txt": layout_txt(RAIDER_ROOMS, RAIDER_DOORS, (100, 150, 0, 0)),
        "data/raider.xml": layout_xml((-22, -40, 150, 250), [(40, 30, False), (110, 30, False), (75, 20, False)]),
    }
    res = {
        "img/ship/testbed_base.png": png(hull_p),
        "img/ships_glow/raider_base.png": png(hull_e),
        "img/weapons/test_gun_strip8.png": png(gun_strip()),
        "img/weapons/test_bolt_strip4.png": png(bolt),
        "img/weapons/test_rocket.png": png(rocket),
        "img/ship/interior/test_room.png": png(room),
        "img/people/human_base.png": png(person),
        "img/ship/drones/test_drone_base.png": png(drone_img()),
        "audio/waves/test_zap.wav": tone_wav(),
    }
    return data, res


def write_pkg(path, entries, deflate=()):
    names = b""
    offsets = {}
    for p in entries:
        offsets[p] = len(names)
        names += p.encode() + b"\0"
    blobs = []
    for p, body in entries.items():
        raw = body.encode() if isinstance(body, str) else body
        stored = zlib.compress(raw) if p in deflate else raw
        blobs.append((p, raw, stored))
    header_size, entry_size = 16, 20
    pos = header_size + entry_size * len(entries) + len(names)
    index = b""
    data = b""
    for p, raw, stored in blobs:
        flags = (1 << 24) if p in deflate else 0
        index += struct.pack(">IIIII", 0, offsets[p] | flags, pos + len(data), len(stored), len(raw))
        data += stored
    with open(path, "wb") as f:
        f.write(b"PKG\n" + struct.pack(">HHII", header_size, entry_size, len(entries), len(names)))
        f.write(index + names + data)


def write_legacy(path, entries):
    items = list(entries.items())
    slots = len(items) + 2  # include empty slots, as real files do
    pos = 4 + 4 * slots
    table = []
    body = b""
    for p, content in items:
        raw = content.encode() if isinstance(content, str) else content
        name = p.encode()
        table.append(pos + len(body))
        body += struct.pack("<II", len(raw), len(name)) + name + raw
    table += [0, 0]
    with open(path, "wb") as f:
        f.write(struct.pack("<I", slots) + b"".join(struct.pack("<I", o) for o in table) + body)


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else "test/fixtures"
    os.makedirs(os.path.join(out, "legacy"), exist_ok=True)
    data, res = files()
    # Newer versions wrap each XML file in a root element.
    wrapped = {p: (f"<?xml version=\"1.0\"?>\n<FTL>\n{b}</FTL>\n" if p.endswith(".xml") else b) for p, b in data.items()}
    write_pkg(os.path.join(out, "ftl.dat"), {**wrapped, **res}, deflate={"data/blueprints.xml"})
    write_legacy(os.path.join(out, "legacy", "data.dat"), {p.replace("/", "\\") if p.endswith(".txt") else p: b for p, b in data.items()})
    write_legacy(os.path.join(out, "legacy", "resource.dat"), res)
    print("wrote", out)


if __name__ == "__main__":
    main()
