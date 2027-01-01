"""The pictures of the plans in the bucket: how they are compressed and sent, and how another computer shows them."""
import base64
import http.client
import json
import os
import struct
import subprocess
import time
import unittest
import zlib

from .case import NODE, PACKAGES
from .sync_case import Driver, SyncCase
from .test_sync_command import Computer as Home, SyncCommandCase

needs_sharp = unittest.skipUnless((PACKAGES / "sharp").exists() or os.environ.get("CI"), "the package sharp is missing")
PLACE = {"IFD0": {"Make": "INVENTED-CAMERA"}, "IFD3": {"GPSLatitudeRef": "N", "GPSLatitude": "51/1 30/1 3230/100", "GPSLongitudeRef": "W", "GPSLongitude": "0/1 7/1 4366/100"}}


class PictureCase(SyncCase):
    def setUp(self):
        super().setUp()
        for who in (self.ann, self.bob):
            who.write("trains/STATE.md", "# Trains\n")

    def draw(self, name, who=None, **how):
        path = (who or self.ann).plans / name
        self.driver.ask("draw", path=str(path), **how)
        return path

    def send(self, who=None, **times):
        self.driver.ask("picturesOnce", place=(who or self.ann).place, times=times)

    def restart(self, who=None):
        self.driver.ask("picturesStop", place=(who or self.ann).place)

    def shown(self, who=None, plan="trains"):
        """What the board of Bob shows of other computers."""
        who = who or self.bob
        self.send(who)
        return self.driver.ask("picturesOf", place=who.place, plan=plan)

    def open(self, picture, who=None):
        return self.driver.ask("pictureOpen", place=(who or self.bob).place, picture=picture)

    def look(self, data):
        return self.driver.ask("look", bytes=data)

    def objects(self):
        """The pictures in the bucket, without the lists."""
        return {o["key"].split("/")[-1]: o for o in self.bucket("list", "pictures/") if not o["key"].endswith(".json")}

    def writes(self):
        return [r for r in self.driver.ask("requests") if not r.startswith("GET")]


@needs_sharp
class Sent(PictureCase):
    def test_a_picture_from_one_computer_opens_on_another(self):
        path = self.draw("trains/shots/01-map.png", width=800, height=600, noise=True)
        before = (path.read_bytes(), path.stat().st_mtime_ns)
        self.send()
        (picture,) = self.shown()
        self.assertEqual((picture["name"], picture["width"], picture["height"]), ("shots/01-map.png", 800, 600))
        opened = self.open(picture)["image"]
        self.assertEqual(self.look(opened)["type"], "image/webp")
        self.assertLess(len(base64.b64decode(opened)), len(before[0]) / 2)
        self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), before)
        # Bob has no copy among his plans, and sends nothing. The second time it comes from his disk.
        self.assertFalse((self.bob.plans / "trains/shots").exists())
        self.assertEqual(len(self.objects()), 1)
        self.driver.ask("requests")
        self.assertEqual(self.open(picture)["image"], opened)
        self.assertEqual(self.driver.ask("requests"), [])

    def test_nothing_is_sent_twice(self):
        path = self.draw("trains/a.png")
        self.draw("trains/b.png", width=70)
        self.send()
        self.assertEqual(len(self.objects()), 2)
        self.writes()
        self.send()
        self.restart()
        self.send()
        self.assertEqual(self.writes(), [])
        # The same bytes with another time, and under another name: only the list and the index are new.
        os.utime(path, (1_700_000_000, 1_700_000_000))
        (self.ann.plans / "trains/c.png").write_bytes(path.read_bytes())
        self.send()
        self.assertEqual([w.rsplit("/", 1)[1] for w in self.writes()], ["trains.json", "index.json"])
        self.assertEqual(len(self.objects()), 2)

    def test_a_crash_at_any_step_sends_each_picture_once_and_leaves_a_good_list(self):
        for name in ("a", "b"):
            self.draw(f"trains/{name}.png", width=60 + ord(name))
        for step in range(1, 90, 4):
            victim = self.new_driver()
            try:
                victim.ask("killAt", step=step)
                victim.ask("picturesOnce", place=self.ann.place)
                victim.close()
                break
            except (EOFError, BrokenPipeError):
                victim.close()
        else:
            self.fail("it never came to the end")
        self.send()
        self.assertEqual(len(self.objects()), 2)
        self.assertEqual({p["name"] for p in self.shown()}, {"a.png", "b.png"})

    def test_a_picture_that_both_have_shows_once(self):
        path = self.draw("trains/a.png")
        (self.bob.plans / "trains/copy.png").write_bytes(path.read_bytes())
        self.send()
        self.send(self.bob)
        self.assertEqual(self.shown(), [])

    def test_only_the_newest_sixty_of_a_plan_show(self):
        for who, first in ((self.ann, 0), (self.bob, 1)):
            for i in range(40):
                path = self.draw(f"trains/{i}.png", who, width=20 + 2 * i + first)
                os.utime(path, (1_700_000_000 + 2 * i + first,) * 2)
        self.send()
        names = {p["name"] for p in self.shown()}
        self.assertEqual(names, {f"{i}.png" for i in range(10, 40)})

    def test_what_the_board_stopped_to_show_goes_after_thirty_days(self):
        path = self.draw("trains/a.png")
        self.draw("trains/b.png", width=70)
        self.send()
        data = path.read_bytes()
        path.unlink()
        self.send()
        self.assertEqual([p["name"] for p in self.shown()], ["b.png"])
        self.assertEqual(len(self.objects()), 2)
        # It came back before its time.
        path.write_bytes(data)
        self.send()
        self.restart()
        self.send(keep=0)
        self.assertEqual(len(self.objects()), 2)
        path.unlink()
        self.send(keep=0)
        time.sleep(0.01)
        self.send(keep=0)
        self.assertEqual(len(self.objects()), 1)
        # And after its time.
        path.write_bytes(data)
        self.send()
        self.assertEqual(len(self.shown()), 2)
        self.assertEqual(len(self.objects()), 2)

    def test_a_plan_that_is_gone_takes_its_list_away(self):
        self.draw("trains/a.png")
        self.send()
        (self.ann.plans / "trains/STATE.md").unlink()
        self.send()
        self.assertEqual(self.shown(), [])
        self.assertEqual([o["key"] for o in self.bucket("list", "pictures/") if "/lists/" in o["key"]], [])

    def test_a_plans_folder_that_is_away_changes_nothing(self):
        self.draw("trains/a.png")
        self.send()
        self.ann.plans.rename(self.dir / "away")
        self.writes()
        self.driver.ask("picturesStart", place=self.ann.place)
        time.sleep(0.4)
        self.assertEqual(self.writes(), [])

    def test_another_bucket_gets_everything(self):
        self.draw("trains/a.png")
        self.send()
        self.new_driver().ask("empty", address=self.address)
        self.send()
        self.assertEqual(len(self.objects()), 1)
        self.assertEqual(len(self.shown()), 1)

    def test_computers_that_write_at_once_keep_both_lists(self):
        drivers = [self.new_driver() for _ in range(3)]
        homes = []
        for i, driver in enumerate(drivers):
            place = {**self.ann.place, "plans": str(self.dir / f"{i}/plans"), "state": str(self.dir / f"{i}/state")}
            homes.append(place)
            for plan in ("trains", "boats"):
                driver.ask("draw", path=f"{place['plans']}/{plan}/{i}.png", width=40 + i)
                (self.dir / f"{i}/plans/{plan}/STATE.md").write_text("# Plan\n")
        for driver, place in zip(drivers, homes):
            driver.send("picturesOnce", place=place)
        for driver in drivers:
            driver.answer()
        self.assertEqual({p["name"] for p in self.shown()}, {"0.png", "1.png", "2.png"})

    def test_a_pause_stops_it_between_two_pictures(self):
        self.draw("trains/a.png")
        self.driver.ask("picturesStart", place=self.ann.place)
        self.until(lambda: len(self.objects()) == 1)
        self.driver.ask("picturesMaySend", place=self.ann.place, may=False)
        time.sleep(0.2)
        self.draw("trains/b.png", width=70)
        time.sleep(0.4)
        self.assertEqual(len(self.objects()), 1)
        self.driver.ask("picturesMaySend", place=self.ann.place, may=True)
        self.until(lambda: len(self.objects()) == 2)

    def test_an_hour_without_changes(self):
        """A hundred times as fast: 300 milliseconds between two looks, for 36 seconds."""
        self.draw("trains/a.png")
        self.send()
        self.restart()
        self.driver.ask("picturesStart", place=self.ann.place, times={"look": 300})
        time.sleep(1)
        self.driver.ask("requests")
        time.sleep(36)
        asked = self.driver.ask("requests")
        self.assertEqual({r.rsplit("/", 1)[1] for r in asked}, {"index.json"})
        self.assertEqual({r.split()[0] for r in asked}, {"GET"})
        self.assertLessEqual(len(asked), 121)
        self.assertGreater(len(asked), 60)
        print(f"\n{len(asked)} requests for pictures in an hour without changes")

    def test_the_preview_counts_what_is_not_sent(self):
        for i in range(9):
            self.draw(f"trains/{i}.png", width=300 + i, height=200, noise=True)
        told = self.driver.ask("picturePreview", place=self.ann.place)
        self.assertEqual((told["count"], told["plans"], told["isCompressed"]), (9, 1, True))
        self.assertFalse(self.ann.state.exists())
        self.assertEqual(self.objects(), {})
        self.send()
        real = sum(o["size"] for o in self.objects().values())
        self.assertLess(abs(told["estimate"] - real), real * 0.2)
        self.draw("trains/new.png")
        self.assertEqual(self.driver.ask("picturePreview", place=self.ann.place)["count"], 1)


@needs_sharp
class Kinds(PictureCase):
    def compress(self, path):
        return self.driver.ask("compress", path=str(path))

    def test_transparent(self):
        got = self.look(self.compress(self.draw("trains/a.png", width=300, height=300, alpha=0.5, noise=True))["bytes"])
        self.assertEqual((got["type"], got["hasAlpha"]), ("image/webp", True))

    def test_animated(self):
        got = self.look(self.compress(self.draw("trains/a.gif", kind="gif", width=200, height=100, frames=5))["bytes"])
        self.assertEqual((got["pages"], got["width"], got["height"]), (5, 200, 100))

    def test_very_small(self):
        path = self.draw("trains/a.png", width=1, height=1)
        got = self.compress(path)
        self.assertEqual((got["width"], got["height"]), (1, 1))
        self.assertLessEqual(len(base64.b64decode(got["bytes"])), path.stat().st_size)

    def test_longer_than_a_webp_can_be(self):
        got = self.compress(self.draw("trains/a.png", width=300, height=20_000))
        self.assertEqual((got["type"], got["height"]), ("image/webp", 16383))
        self.assertIn(got["width"], (245, 246))
        got = self.compress(self.draw("trains/b.jpg", kind="jpeg", width=300, height=20_000, turned=6))
        self.assertEqual((got["width"], got["height"] in (245, 246)), (16383, True))

    def test_too_many_pixels(self):
        # A header that promises a picture of 60,000 by 60,000.
        path = self.draw("trains/a.png")
        data = bytearray(path.read_bytes())
        data[16:24] = struct.pack(">II", 60_000, 60_000)
        data[29:33] = struct.pack(">I", zlib.crc32(data[12:29]))
        path.write_bytes(data)
        self.assertIn("million pixels", self.compress(path)["why"])

    def test_broken_ones_stay_here_and_are_named(self):
        good = self.draw("trains/good.png", noise=True).read_bytes()
        (self.ann.plans / "trains/half.png").write_bytes(good[:len(good) // 2])
        (self.ann.plans / "trains/noise.jpg").write_bytes(b"\xff\xd8\xff" + b"no picture" * 50)
        self.send()
        self.assertEqual(len(self.objects()), 1)
        self.writes()
        self.send()
        self.assertEqual(self.writes(), [])
        self.assertEqual([p["name"] for p in self.shown()], ["good.png"])

    def test_the_place_of_a_photo_does_not_leave(self):
        path = self.draw("trains/photo.jpg", kind="jpeg", width=400, height=200, exif=PLACE, noise=True)
        self.assertIn(b"INVENTED-CAMERA", path.read_bytes())
        got = self.compress(path)["bytes"]
        self.assertEqual(self.look(got)["metadata"], 0)
        self.assertNotIn(b"INVENTED-CAMERA", base64.b64decode(got))

    def test_a_turned_photo_stands_right(self):
        got = self.compress(self.draw("trains/photo.jpg", kind="jpeg", width=400, height=200, turned=6))
        self.assertEqual((got["type"], got["width"], got["height"]), ("image/webp", 200, 400))

    def test_metadata_goes_and_the_pixels_stay(self):
        for kind, frames in (("png", 1), ("jpeg", 1), ("webp", 1), ("webp", 3), ("gif", 3)):
            with self.subTest(kind=kind, frames=frames):
                path = self.draw(f"trains/{kind}{frames}.{kind}", kind=kind, width=120, height=90, frames=frames, noise=True, **({} if kind == "gif" else {"exif": PLACE}))
                data = path.read_bytes()
                if kind == "gif":
                    start = 13 + (3 * 2 ** ((data[10] & 7) + 1) if data[10] & 128 else 0)
                    data = data[:start] + b"\x21\xfe\x0fINVENTED-CAMERA\x00" + data[start:]
                self.assertIn(b"INVENTED-CAMERA", data)
                data += b"INVENTED-TAIL"
                whole = base64.b64encode(data).decode()
                bare = self.driver.ask("bare", bytes=whole)
                self.assertNotIn(b"INVENTED", base64.b64decode(bare))
                before, after = self.look(whole), self.look(bare)
                self.assertEqual(after["metadata"], 0)
                for key in ("pixels", "width", "height", "pages"):
                    self.assertEqual(before[key], after[key])
                for end in range(0, len(base64.b64decode(bare)) - 1, 97):
                    self.assertIsNone(self.driver.ask("bare", bytes=base64.b64encode(base64.b64decode(bare)[:end]).decode()))


@needs_sharp
class Opened(PictureCase):
    def setUp(self):
        super().setUp()
        self.draw("trains/a.png", width=300, height=200, noise=True)
        self.send()
        (self.picture,) = self.shown()
        self.key = f"pictures/{self.picture['from']}/{self.picture['file']}"

    def put(self, key, body):
        self.driver.ask("bucketPut", address=self.address, key=key, body=base64.b64encode(body).decode())

    def test_gone(self):
        self.bucket("remove", self.key)
        got = self.open(self.picture)
        self.assertEqual(got["status"], 404)
        self.assertIn("not in the bucket any more", got["error"])

    def test_no_picture(self):
        for body in (b"<svg onload='alert(1)'/>", b"<html>", b"", b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff" + b"0" * 9):
            self.put(self.key, body)
            got = self.open(self.picture)
            self.assertEqual(got["status"], 502, body)
            self.assertNotIn("image", got)

    def test_the_bucket_is_away(self):
        self.r2.stop()
        try:
            self.assertEqual(self.open(self.picture)["status"], 503)
        finally:
            self.r2.start()
        self.assertIn("image", self.open(self.picture))

    def test_a_list_that_cannot_be_trusted(self):
        good = {k: v for k, v in self.picture.items() if k not in ("from", "path")}
        bad = [{"file": "../../plans/trains/STATE.md"}, {"file": "a" * 32 + ".svg"}, {"id": "x"}, {"id": "<b>"}, {"name": "a\u0000.png"}, {"name": 5}, {"at": "soon"}, {"at": "2026-99-01T00:00:00.000Z"}]
        pictures = [{**good, "id": f"{i:020x}", **b} for i, b in enumerate(bad) ] + [None, 5, "x", {**good, "width": -1, "nn": "../", "evil": "<script>"}]
        list_key = f"pictures/{self.picture['from']}/lists/trains.json"
        self.put(list_key, json.dumps({"pictures": pictures}).encode())
        index = json.loads(self.bucket("get", "pictures/index.json")["body"])
        index["lists"][f"{self.picture['from']}/trains"] = '"new"'
        index["lists"]["../plans"] = index["lists"]["0123456789ab/.."] = '"x"'
        self.put("pictures/index.json", json.dumps(index).encode())
        (got,) = self.shown()
        self.assertEqual(got, {**self.picture, "width": None, "nn": None})

    def test_the_cache_has_a_limit(self):
        script = f"""import {{ PictureCache }} from "{PACKAGES.parent}/server/sync/picture-cache.ts";
import {{ readdirSync, utimesSync }} from "node:fs";
const folder = process.argv[1], cache = new PictureCache(folder, 1000);
for (let i = 0; i < 9; i++) {{ cache.put(`p${{i}}`, Buffer.alloc(100)); utimesSync(`${{folder}}/p${{i}}`, 1000 + i, 1000 + i); }}
cache.get("p0");
cache.put("p9", Buffer.alloc(300));
console.log(JSON.stringify(readdirSync(folder).sort()));"""
        got = subprocess.run([NODE, "--input-type=module", "-e", script, str(self.dir / "cache")], capture_output=True, text=True, timeout=30)
        self.assertEqual(json.loads(got.stdout), ["p0", "p5", "p6", "p7", "p8", "p9"], got.stderr)


@needs_sharp
class Boards(SyncCommandCase):
    """Whole boards, started with the command."""

    def setUp(self):
        super().setUp()
        self.ann.write("trains/STATE.md", "# Trains\n")
        self.shot = self.ann.plans / "trains/shots/map.png"
        self.shot.parent.mkdir()
        driver = Driver()
        self.addCleanup(driver.close)
        driver.ask("draw", path=str(self.shot), width=500, height=300, noise=True)
        os.utime(self.shot, (time.time() - 60,) * 2)

    def ask(self, who, path):
        connection = http.client.HTTPConnection("127.0.0.1", who.port, timeout=10)
        self.addCleanup(connection.close)
        connection.request("GET", path)
        answer = connection.getresponse()
        return answer.status, answer.headers["Content-Type"], answer.read()

    def shots(self, who, query=""):
        return json.loads(self.ask(who, f"/api/snapshot{query}")[2])["shots"]

    def pictures_in_bucket(self):
        return [key for key in self.keys() if key.startswith("pictures/") and not key.endswith(".json")]

    def keys(self):
        return list(self.in_bucket())

    def test_a_picture_goes_from_board_to_board(self):
        said = self.remote()
        self.assertRegex(said, r"1 picture of 1 plan to send, about \d+ KB after compression \(\d+ KB on disk\)")
        self.assertIn("--pictures off", said)
        self.until(self.pictures_in_bucket)
        bob = Home(self, "bob")
        self.remote(bob)
        (shot,) = self.until(lambda: self.shots(bob), 50)
        status, kind, body = self.ask(bob, f"/api/shots/{shot['id']}")
        self.assertEqual((status, kind, body[8:12]), (200, "image/webp", b"WEBP"))
        self.assertEqual((shot["workstreamId"], shot["width"]), ("trains", 500))
        # Another board gets it from the bucket, and not from Bob.
        self.assertEqual(self.shots(bob, "?own=1"), [])
        self.assertIn("Pictures of this computer in the bucket: 1", self.ann.sync("status"))

    def test_boards_that_are_connected_too_show_it_once(self):
        self.remote()
        self.until(self.pictures_in_bucket)
        bob = Home(self, "bob")
        self.remote(bob, "--peer", f"ann=http://127.0.0.1:{self.ann.port}")
        self.until(lambda: any("~" not in s["id"] for s in self.shots(bob)), 50)
        (shot,) = self.shots(bob)
        self.assertEqual(self.ask(bob, f"/api/shots/{shot['id']}")[1], "image/webp")

    def test_pictures_can_stay_here(self):
        said = self.remote(self.ann, "--pictures", "off")
        self.assertIn("No pictures, as you chose", said)
        self.assertIn("pictures off", (self.ann.state / "options").read_text())
        self.until(self.plans_in_bucket)
        time.sleep(2)
        self.assertFalse([key for key in self.keys() if key.startswith("pictures/")])
        self.assertFalse((self.ann.state / "sync/pictures.db").exists())
        self.assertIn("No pictures, as you chose", self.ann.sync("--dry-run"))
        # Who turns them on sees first what goes.
        self.assertIn("1 picture of 1 plan to send", self.ann.run("--no-open", "--pictures", "on", "--yes"))
        self.until(self.pictures_in_bucket)
        self.ann.run("--no-open", "--pictures", "some", code=2)

    def test_without_a_board(self):
        self.assertIn("1 picture of 1 plan to send", self.ann.sync("--bucket", self.address, "--dry-run"))
        self.assertEqual(self.keys(), [])
        self.assertIn("1 picture of 1 plan", self.ann.once())
        self.assertEqual(len(self.pictures_in_bucket()), 1)
        self.assertEqual(self.ann.once(), "Synced\n")
        self.assertIn("0 pictures to send", self.ann.sync("--bucket", self.address, "--dry-run"))

    def test_without_the_package_it_goes_as_it_is(self):
        for name in ("sharp", "@img"):
            (self.copy.app / "node_modules" / name).unlink()
        said = self.ann.once()
        self.assertIn("not compressed, because the package sharp is missing", said)
        (key,) = self.pictures_in_bucket()
        self.assertTrue(key.endswith(".png"))


if __name__ == "__main__":
    unittest.main()
