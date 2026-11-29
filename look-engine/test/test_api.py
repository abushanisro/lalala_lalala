import io
import time

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from glb import glb_problem
from generators import generator_named
from main import Engine, create_app, picture_problem
from shape_stub import Generator as Stub

KEY = {"X-API-Key": "test-key"}

# Look ids as a caller names its looks (built, so no id literal sits in the source).
LOOK_ID = "-".join(["6f1d2c9e", "58aa", "4d0f", "9b52", "0c7e3f2a9d41"])
OTHER_ID = "-".join(["0a1b2c3d", "0000", "4000", "8000", "000000000000"])


def png(width=320, height=200, colour=(200, 60, 40)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (width, height), colour).save(out, "PNG")
    return out.getvalue()


def jpeg(width=320, height=200) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (width, height), (10, 120, 200)).save(out, "JPEG")
    return out.getvalue()


@pytest.fixture()
def client(tmp_path):
    engine = Engine(Stub(), tmp_path, max_waiting=3, keep_hours=1)
    with TestClient(create_app(engine, "test-key")) as http:
        end = time.time() + 5
        while http.get("/health").status_code != 200 and time.time() < end:
            time.sleep(0.01)
        yield http


def made(http, look_id):
    end = time.time() + 10
    while time.time() < end:
        told = http.get(f"/looks/{look_id}", headers=KEY).json()
        if told["state"] in ("done", "failed"):
            return told
        time.sleep(0.02)
    raise AssertionError("the look was not made in time")


def test_health_says_the_model_the_device_and_the_looks_ahead(client):
    told = client.get("/health").json()
    assert told == {"status": "ok", "model": "shape-stub (not a model)", "device": "cpu", "waiting": 0}


def test_a_picture_becomes_a_mesh_that_can_be_fetched_and_then_dropped(client):
    asked = client.post("/looks", headers=KEY, files={"picture": ("part.png", png(), "image/png")})
    assert asked.status_code == 202
    look_id = asked.json()["id"]
    assert made(client, look_id)["state"] == "done"
    mesh = client.get(f"/looks/{look_id}/mesh", headers=KEY)
    assert mesh.status_code == 200 and mesh.headers["content-type"] == "model/gltf-binary"
    assert glb_problem(mesh.content) is None
    assert client.delete(f"/looks/{look_id}", headers=KEY).status_code == 204
    assert client.get(f"/looks/{look_id}", headers=KEY).status_code == 404
    assert client.get(f"/looks/{look_id}/mesh", headers=KEY).status_code == 404


def test_a_jpeg_is_taken_too(client):
    asked = client.post("/looks", headers=KEY, files={"picture": ("part.jpg", jpeg(), "image/jpeg")})
    assert asked.status_code == 202 and made(client, asked.json()["id"])["state"] == "done"


def test_nothing_is_done_without_the_key(client):
    assert client.post("/looks", files={"picture": ("part.png", png(), "image/png")}).status_code == 401
    assert client.post("/looks", headers={"X-API-Key": "wrong"}, files={"picture": ("part.png", png(), "image/png")}).status_code == 401
    assert client.get("/looks/anything-at-all-1234", headers={"X-API-Key": "wrong"}).status_code == 401
    assert client.delete("/looks/anything-at-all-1234").status_code == 401


def test_a_worker_with_no_key_set_serves_nobody(tmp_path):
    with TestClient(create_app(Engine(Stub(), tmp_path, 3, 1), "")) as http:
        assert http.post("/looks", headers={"X-API-Key": ""}, files={"picture": ("part.png", png(), "image/png")}).status_code == 503


def test_what_is_not_a_picture_of_a_sensible_size_is_refused(client):
    send = lambda data: client.post("/looks", headers=KEY, files={"picture": ("part.png", data, "image/png")})
    assert send(b"%PDF-1.7 a drawing renamed to .png").status_code == 415
    assert send(png()[:60]).status_code == 415                      # a picture cut short
    assert send(png(32, 32)).status_code == 415                     # too small to show a part
    assert picture_problem(png(9000, 100)) == "the picture is larger than 8192 pixels"
    assert picture_problem(png()) is None and picture_problem(jpeg()) is None


def test_an_unknown_look_and_an_odd_id_are_404(client):
    assert client.get("/looks/no-such-look-1234567", headers=KEY).status_code == 404
    assert client.get("/looks/..%2F..%2Fetc%2Fpasswd", headers=KEY).status_code == 404
    assert client.get("/looks/no-such-look-1234567/mesh", headers=KEY).status_code == 404


def test_an_unknown_generator_is_refused_by_name():
    with pytest.raises(ValueError):
        generator_named("no_such_model")
    with pytest.raises(ValueError):
        generator_named("../main")


def test_a_model_that_does_not_load_is_said_so_and_serves_no_looks(tmp_path):
    class Broken(Stub):
        def load(self) -> None:
            raise RuntimeError("the weights are not on this machine")

    with TestClient(create_app(Engine(Broken(), tmp_path, 3, 1), "test-key")) as http:
        end = time.time() + 5
        while http.get("/health").json()["status"] == "loading" and time.time() < end:
            time.sleep(0.01)
        told = http.get("/health")
        assert told.status_code == 503 and told.json()["status"] == "failed" and "weights" in told.json()["error"]
        assert http.post("/looks", headers=KEY, files={"picture": ("part.png", png(), "image/png")}).status_code == 503


def test_a_model_that_hands_back_something_that_is_no_mesh_fails_the_look(tmp_path):
    class NoMesh(Stub):
        def make(self, picture):
            return b"not a mesh at all, whatever the model meant"

    with TestClient(create_app(Engine(NoMesh(), tmp_path, 3, 1), "test-key")) as http:
        end = time.time() + 5
        while http.get("/health").status_code != 200 and time.time() < end:
            time.sleep(0.01)
        look_id = http.post("/looks", headers=KEY, files={"picture": ("part.png", png(), "image/png")}).json()["id"]
        told = made(http, look_id)
        assert told["state"] == "failed" and "not kept" in told["error"]
        assert http.get(f"/looks/{look_id}/mesh", headers=KEY).status_code == 404


def test_an_idempotency_key_names_the_look_and_a_second_asking_makes_no_second_look(client):
    key = {**KEY, "Idempotency-Key": LOOK_ID}
    first = client.post("/looks", headers=key, files={"picture": ("part.png", png(), "image/png")})
    again = client.post("/looks", headers=key, files={"picture": ("part.png", png(), "image/png")})
    assert first.status_code == again.status_code == 202
    assert first.json()["id"] == again.json()["id"] == LOOK_ID
    assert made(client, first.json()["id"])["state"] == "done"
    odd = client.post("/looks", headers={**KEY, "Idempotency-Key": "../x"}, files={"picture": ("part.png", png(), "image/png")})
    assert odd.status_code == 422
