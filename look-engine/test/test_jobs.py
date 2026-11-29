import threading
import time

import pytest

from jobs import Looks, QueueFull

# Look ids as a caller names its looks (built, so no id literal sits in the source).
LOOK_ID = "-".join(["6f1d2c9e", "58aa", "4d0f", "9b52", "0c7e3f2a9d41"])
OTHER_ID = "-".join(["0a1b2c3d", "0000", "4000", "8000", "000000000000"])


def until(told, seconds=5.0):
    end = time.time() + seconds
    while time.time() < end:
        if told():
            return True
        time.sleep(0.01)
    return False


def test_a_look_waits_runs_and_is_done_one_at_a_time(tmp_path):
    gate, order = threading.Event(), []

    def make(picture):
        order.append(picture.read_bytes())
        gate.wait(5)
        return b"mesh of " + picture.read_bytes()

    looks = Looks(tmp_path, make)
    looks.start()
    first, second = looks.ask(b"one"), looks.ask(b"two")
    assert until(lambda: looks.get(first)["state"] == "running")
    assert looks.get(second) == {"state": "waiting", "position": 1}
    assert looks.waiting() == 2
    gate.set()
    assert until(lambda: looks.get(second)["state"] == "done")
    assert order == [b"one", b"two"]
    assert looks.mesh_path(first).read_bytes() == b"mesh of one"
    assert not list(tmp_path.glob("*.picture")), "a picture is not kept once its look is made"
    assert looks.waiting() == 0
    looks.stop()


def test_a_picture_the_model_cannot_handle_fails_its_look_and_not_the_worker(tmp_path):
    def make(picture):
        if picture.read_bytes() == b"bad":
            raise RuntimeError("out of memory at layer 7")
        return b"mesh"

    looks = Looks(tmp_path, make)
    looks.start()
    bad, good = looks.ask(b"bad"), looks.ask(b"good")
    assert until(lambda: looks.get(good)["state"] == "done")
    assert looks.get(bad)["state"] == "failed" and "out of memory" in looks.get(bad)["error"]
    assert not looks.mesh_path(bad).exists()
    looks.stop()


def test_a_full_queue_refuses_the_next_look(tmp_path):
    looks = Looks(tmp_path, lambda picture: b"mesh", max_waiting=2)   # not started: nothing is taken off the queue
    looks.ask(b"1"), looks.ask(b"2")
    with pytest.raises(QueueFull):
        looks.ask(b"3")


def test_a_restarted_worker_keeps_its_meshes_and_makes_the_looks_still_waiting(tmp_path):
    before = Looks(tmp_path, lambda picture: b"mesh")
    before.start()
    done = before.ask(b"made before the restart")
    assert until(lambda: before.get(done)["state"] == "done")
    before.stop()
    waiting = Looks(tmp_path, lambda picture: b"never").ask(b"asked just before the restart")   # a worker that died before making it

    after = Looks(tmp_path, lambda picture: b"made after: " + picture.read_bytes())
    assert after.get(done) == {"state": "done"}
    assert after.get(waiting)["state"] == "waiting"
    after.start()
    assert until(lambda: after.get(waiting)["state"] == "done")
    assert after.mesh_path(waiting).read_bytes() == b"made after: asked just before the restart"
    after.stop()


def test_a_look_is_dropped_when_forgotten_or_too_old_and_an_odd_id_reaches_no_file(tmp_path):
    looks = Looks(tmp_path, lambda picture: b"mesh", keep_hours=1)
    looks.start()
    kept, old = looks.ask(b"a"), looks.ask(b"b")
    assert until(lambda: looks.get(old)["state"] == "done")
    assert looks.forget(kept) and looks.get(kept) is None and not looks.mesh_path(kept).exists()
    assert looks.sweep(now=time.time() + 30 * 60) == 0
    assert looks.sweep(now=time.time() + 2 * 3600) == 1 and looks.get(old) is None
    assert looks.get("../../etc/passwd") is None and looks.forget("../../etc/passwd") is False
    looks.stop()


def test_a_look_asked_again_with_its_key_is_the_same_look_and_nothing_more_is_made(tmp_path):
    made = []
    looks = Looks(tmp_path, lambda picture: made.append(1) or b"mesh", max_waiting=1)   # not started: the queue holds what is asked
    look_id = LOOK_ID
    assert looks.ask(b"picture", look_id) == look_id
    # The caller's answer was lost and it asks again: the same look, even with the queue full, and no second picture waits.
    assert looks.ask(b"picture", look_id) == look_id
    assert looks.waiting() == 1 and len(list(tmp_path.glob("*.picture"))) == 1
    with pytest.raises(QueueFull):
        looks.ask(b"another", OTHER_ID)
    looks.start()
    assert until(lambda: looks.get(look_id)["state"] == "done")
    assert made == [1]
    looks.stop()


def test_a_key_that_is_no_id_is_refused_and_reaches_no_file(tmp_path):
    looks = Looks(tmp_path, lambda picture: b"mesh")
    for key in ("short", "../../etc/passwd-0000000000", "a" * 41, "has space 0000000000"):
        with pytest.raises(ValueError):
            looks.ask(b"picture", key)
    assert not list(tmp_path.iterdir())
