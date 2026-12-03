"""Headless smoke test: load the placeholder pack, fight, take screenshots.
Usage: python3 tools/e2e.py  (expects `npm run fixtures` to have run)"""
import os, subprocess, sys, time
from playwright.sync_api import sync_playwright

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
srv = subprocess.Popen([sys.executable, "-m", "http.server", "8765"], cwd=root,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
os.makedirs(os.path.join(root, "shots"), exist_ok=True)
errors = []
try:
    with sync_playwright() as pw:
        b = pw.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        for name, vp, files in [
            ("portrait", {"width": 390, "height": 844}, ["test/fixtures/ftl.dat"]),
            ("landscape", {"width": 844, "height": 390}, ["test/fixtures/legacy/data.dat", "test/fixtures/legacy/resource.dat"]),
        ]:
            ctx = b.new_context(viewport=vp, device_scale_factor=2, has_touch=True)
            page = ctx.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: m.type == "error" and errors.append(m.text))
            page.goto("http://localhost:8765/index.html")
            if name == "portrait":
                page.wait_for_timeout(800)
                print("service worker:", page.evaluate("async () => !!(await navigator.serviceWorker.getRegistration())"))
            page.set_input_files("#file", [os.path.join(root, f) for f in files])
            page.wait_for_selector("#pick:not([hidden])", timeout=10000)
            page.screenshot(path=f"{root}/shots/{name}-setup.png")
            page.click("#start")
            page.wait_for_selector("#game:not([hidden])", timeout=10000)
            page.wait_for_timeout(300)
            if page.is_visible("#helpcard"):
                page.click("#help-close")
            print(name, "starts paused:", page.inner_text("#pause"))
            page.click("#pause")
            page.wait_for_timeout(1200)
            # Select weapon 1 and tap the enemy shields room.
            page.evaluate("() => { const p = window.openftl.world.ships[0]; p.systems.get('medbay').power = 0; }")
            page.click("#weapons .drone >> nth=0")
            print(name, "drone powered:", page.evaluate("() => window.openftl.world.ships[0].drones[0].powered"))
            page.click("#weapons .wpn >> nth=0")
            pt = page.evaluate("""() => {
              const w = window.openftl.world, e = w.ships[1], v = e.view;
              const room = e.systems.get('shields').room;
              const r = e.layout.rooms.find(r => r.id === room);
              return {x: v.ox + (r.x + r.w/2)*35*v.s, y: v.oy + (r.y + r.h/2)*35*v.s};
            }""")
            page.mouse.click(pt["x"], pt["y"])
            aimed = page.evaluate("() => window.openftl.world.ships[0].weapons[0].target")
            print(name, "aimed at room", aimed)
            # Tap the first crew chip, then a room on our own ship.
            page.click(".tabs button[data-tab=crew]")
            page.click("#crew .crew >> nth=0")
            pt2 = page.evaluate("""() => {
              const p = window.openftl.world.ships[0], v = p.view;
              const r = p.layout.rooms.find(r => r.id === p.systems.get('medbay').room);
              return {x: v.ox + (r.x + r.w/2)*35*v.s, y: v.oy + (r.y + r.h/2)*35*v.s};
            }""")
            page.mouse.click(pt2["x"], pt2["y"])
            moving = page.evaluate("() => window.openftl.world.ships[0].interior.crew[0].path.length")
            print(name, "crew path length", moving, "teleporter button:", page.is_visible("#tele"))
            for k in range(12):
                page.wait_for_timeout(500)
                hit = page.evaluate("() => window.openftl.world.events.some(e => e.type === 'hit' && window.openftl.world.time - e.t < 0.3)")
                if hit:
                    break
            page.screenshot(path=f"{root}/shots/{name}-fight.png")
            st = page.evaluate("""() => { const [p,e] = window.openftl.world.ships;
              return {p: p.hull, e: e.hull, eShields: e.shieldLayers, proj: window.openftl.world.projectiles.length,
                      art: {hull: !!p.art.hull, gun: !!p.art.weapons[0].img, proj: !!p.art.weapons[0].proj}}; }""")
            print(name, st)
            ctx.close()
        # A short run: start event, a few jumps, any fights forced to a quick win.
        ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, has_touch=True)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and errors.append(m.text))
        page.goto("http://localhost:8765/index.html")
        page.set_input_files("#file", [os.path.join(root, "test/fixtures/ftl.dat")])
        page.wait_for_selector("#pick:not([hidden])", timeout=10000)
        page.click("#start-run")
        page.wait_for_selector("#modal:not([hidden])", timeout=10000)
        page.screenshot(path=f"{root}/shots/run-event.png")
        log = []
        for step in range(14):
            if page.is_visible("#helpcard"):
                page.click("#help-close")
            if page.is_visible("#game"):
                if page.inner_text("#pause") == "Resume":
                    page.click("#pause")
                page.wait_for_timeout(800)
                if step == 2:
                    page.screenshot(path=f"{root}/shots/run-fight.png")
                page.evaluate("() => { const w = window.openftl.world; if (!w) return; const e = w.ships[1]; if (e) { e.hull = 0; e.dead = true; e.lostBy = 'hull'; e.deadT = 5; } else { for (const c of w.ships[0].interior.crew) if (c.team === 'enemy') c.hp = 0; } }")
                page.wait_for_timeout(400)
                log.append("fight")
                continue
            if page.is_visible("#modal"):
                txt = page.inner_text("#modal .card")[:60].replace("\n", " ")
                log.append("modal:" + txt)
                btns = page.locator("#modal button.choice, #modal .mbtns button")
                btns.first.click()
                page.wait_for_timeout(200)
                continue
            reach = page.locator("#run-map g.reach")
            if reach.count():
                reach.first.dispatch_event("click")
                log.append("jump")
                page.wait_for_timeout(300)
        page.screenshot(path=f"{root}/shots/run-map.png")
        print("run log:", log)
        print("run stats:", page.inner_text("#run-stats"))
        ctx.close()
        b.close()
finally:
    srv.terminate()
print("errors:", errors)
sys.exit(1 if errors else 0)
