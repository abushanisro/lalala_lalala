"""POST /analyze/near-net: two STEP files in, the surface-by-surface comparison out; a model that is not a STEP, or two models that
are not in one frame, are answered plainly and nothing is measured."""
import os

os.environ.setdefault("NODE_ENV", "development")
os.environ["LOG_LEVEL"] = "WARNING"

import main  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox  # noqa: E402
from OCC.Core.gp import gp_Pnt  # noqa: E402
from OCC.Core.IFSelect import IFSelect_RetDone  # noqa: E402
from OCC.Core.STEPControl import STEPControl_AsIs, STEPControl_Writer  # noqa: E402

AUTH = {"X-API-Key": main._CAD_API_KEY}


def step_of(tmp_path, name, x, y, z, at=(0.0, 0.0, 0.0)) -> bytes:
    writer = STEPControl_Writer()
    writer.Transfer(BRepPrimAPI_MakeBox(gp_Pnt(*at), x, y, z).Shape(), STEPControl_AsIs)
    path = str(tmp_path / name)
    assert writer.Write(path) == IFSelect_RetDone
    return open(path, "rb").read()


@pytest.fixture
def client():
    with TestClient(main.app) as c:
        yield c


def post(client, part: bytes, blank: bytes, **form):
    return client.post("/analyze/near-net", headers=AUTH, data=form,
                       files={"target": ("part.step", part, "application/step"), "source": ("forging.step", blank, "application/step")})


def test_two_models_come_back_compared_surface_by_surface(client, tmp_path):
    # A 100 x 80 x 40 part in a forging with 6 mm on one side and 2 mm on top.
    r = post(client, step_of(tmp_path, "part.step", 100, 80, 40), step_of(tmp_path, "forging.step", 106, 80, 42))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["aligned"] is True and body["comparison_version"] == "near-net-2"
    assert body["removed_volume_mm3"] == pytest.approx(106 * 80 * 42 - 100 * 80 * 40, rel=1e-6)
    assert sorted(round(f["allowance_mm"]["mean"], 2) for f in body["faces"] if f["state"] == "allowance") == [2.0, 6.0]
    assert len(body["as_supplied_face_ids"]) == 4


def test_models_in_different_frames_are_answered_as_not_aligned(client, tmp_path):
    r = post(client, step_of(tmp_path, "part.step", 100, 80, 40, at=(900, 0, 0)), step_of(tmp_path, "forging.step", 106, 80, 42))
    assert r.status_code == 200
    assert r.json()["aligned"] is False and "outside the blank" in r.json()["misalignment"]


def test_a_file_that_is_not_a_step_is_refused(client, tmp_path):
    r = post(client, b"this is not a model", step_of(tmp_path, "forging.step", 106, 80, 42))
    assert r.status_code in (400, 422)


def test_it_needs_the_engine_key(client, tmp_path):
    part = step_of(tmp_path, "part.step", 100, 80, 40)
    r = client.post("/analyze/near-net", files={"target": ("part.step", part), "source": ("forging.step", part)})
    assert r.status_code in (401, 403)
