"""The API key is required in every environment, and an unexpected failure answers with an error id, never exception text."""
import logging

import pytest
from fastapi.testclient import TestClient

import main
from shared import analysis_progress

STEP = {"file": ("part.step", b"ISO-10303-21;", "application/step")}


@pytest.fixture
def client() -> TestClient:
    return TestClient(main.app)


def test_an_engine_without_a_key_refuses_protected_routes_outside_production(client, monkeypatch):
    monkeypatch.setattr(main.config, "environment", "development")
    monkeypatch.setattr(main, "_CAD_API_KEY", "")
    response = client.post("/nest", json={}, headers={"X-API-Key": ""})
    assert response.status_code == 503
    assert "CAD_ENGINE_API_KEY" in response.json()["detail"]


@pytest.mark.parametrize("headers", [{}, {"X-API-Key": "wrong"}])
def test_a_missing_or_wrong_key_is_refused(client, headers):
    assert client.post("/nest", json={}, headers=headers).status_code == 403


def test_a_failed_analysis_returns_an_error_id_and_logs_the_traceback(client, monkeypatch, caplog):
    def boom(**kwargs):
        raise RuntimeError("secret detail: /srv/customer-acme/bracket.step")

    monkeypatch.setattr(main.StepReader, "read", lambda self, path: object())
    monkeypatch.setattr(main, "analyze_part", boom)
    with caplog.at_level(logging.ERROR):
        with client:  # startup builds app.state; then let any upload through validation
            monkeypatch.setattr(client.app.state.file_validator, "validate_file", lambda *a: (".step", 1))
            response = client.post("/analyze/geometry", files=STEP, headers={"X-API-Key": main._CAD_API_KEY})
    assert response.status_code == 500
    detail = response.json()["detail"]
    assert "secret" not in detail and "/srv" not in detail
    error_id = detail.split("(error ")[1].rstrip(").")
    assert len(error_id) == 32
    logged = [r for r in caplog.records if error_id in r.getMessage()]
    assert logged and logged[0].exc_info is not None and "secret detail" in str(logged[0].exc_info[1])


def test_the_same_model_asked_the_same_way_is_analysed_once(client, monkeypatch, tmp_path):
    calls = []

    def analyse(**kwargs):
        calls.append(kwargs["family_hint"])
        return {"success": True, "family": kwargs["family_hint"], "analysis": len(calls)}

    monkeypatch.setattr(main.config, "temp_dir", str(tmp_path))
    monkeypatch.setattr(main.StepReader, "read", lambda self, path: object())
    monkeypatch.setattr(main, "analyze_part", analyse)
    key = {"X-API-Key": main._CAD_API_KEY}
    with client:
        monkeypatch.setattr(client.app.state.file_validator, "validate_file", lambda *a: (".step", 1))

        def ask(hint, **more):
            return client.post("/analyze/geometry", files=STEP, data={"family_hint": hint, **more}, headers=key).json()

        machined = ask("machined")
        forged = ask("forged")
        # back to a process already analysed, and to the other: neither is worked again, and each gets its own answer
        assert ask("machined") == machined and ask("forged") == forged
        assert calls == ["machined", "forged"]
        # another model, or the same one along a fixed pull axis, is another analysis
        other = client.post("/analyze/geometry", files={"file": ("part.step", b"ISO-10303-21; other", "application/step")}, data={"family_hint": "machined"}, headers=key)
        assert other.json()["analysis"] == 3 and ask("machined", pull_direction="z")["analysis"] == 4
        # and it is worked again when asked to be
        assert ask("machined", force_reanalysis="true")["analysis"] == 5 and ask("machined")["analysis"] == 5


def test_a_parts_nc_programs_are_planned_once_and_given_again_when_asked_again(client, monkeypatch, tmp_path):
    """Planning a large part's programs takes minutes: a caller that stopped waiting and asks again must get them, not start them again."""
    import cam.generate as cam_generate

    planned = []

    def plan(shape, material, max_rpm, *rest, **more):
        planned.append((material, max_rpm))
        return {"programs": [{"name": f"SETUP {len(planned)}"}], "material": material}

    monkeypatch.setattr(main.config, "temp_dir", str(tmp_path))
    monkeypatch.setattr(main.StepReader, "read", lambda self, path: object())
    monkeypatch.setattr(cam_generate, "generate", plan)
    key = {"X-API-Key": main._CAD_API_KEY}
    with client:
        monkeypatch.setattr(client.app.state.file_validator, "validate_file", lambda *a: (".step", 1))

        def ask(**asked):
            return client.post("/cam/generate", files=STEP, data={"material": "aluminium", **asked}, headers=key)

        first = ask()
        assert first.status_code == 200 and ask().json() == first.json()
        assert planned == [("aluminium", 12000.0)]
        # Anything asked differently is other programs: another material, another machine, another model.
        assert ask(material="steel").json()["material"] == "steel"
        assert ask(max_rpm="8000").json()["programs"] == [{"name": "SETUP 3"}]
        other = client.post("/cam/generate", files={"file": ("part.step", b"ISO-10303-21; other", "application/step")}, data={"material": "aluminium"}, headers=key)
        assert other.json()["programs"] == [{"name": "SETUP 4"}] and len(planned) == 4
        # Programs that could not be planned are not kept: asked again, they are tried again.
        monkeypatch.setattr(cam_generate, "generate", lambda *a, **k: (_ for _ in ()).throw(ValueError("the model has no surface to machine")))
        assert ask(material="titanium").status_code == 422
        monkeypatch.setattr(cam_generate, "generate", plan)
        assert ask(material="titanium").json()["material"] == "titanium"


def test_an_analysis_can_be_followed_by_its_run_id_while_it_runs(client, monkeypatch, tmp_path):
    seen = {}
    key = {"X-API-Key": main._CAD_API_KEY}

    def analyse(**kwargs):
        analysis_progress.step("Measuring the geometry")
        seen["during"] = client.get("/analyze/progress/run-1", headers=key).json()
        return {"success": True}

    monkeypatch.setattr(main.config, "temp_dir", str(tmp_path))
    monkeypatch.setattr(main.StepReader, "read", lambda self, path: object())
    monkeypatch.setattr(main, "analyze_part", analyse)
    with client:
        monkeypatch.setattr(client.app.state.file_validator, "validate_file", lambda *a: (".step", 1))
        assert client.get("/analyze/progress/run-1", headers=key).status_code == 404
        assert client.post("/analyze/geometry", files=STEP, data={"run_id": "run-1"}, headers=key).status_code == 200
        assert seen["during"]["step"] == "Measuring the geometry" and seen["during"]["percent"] is None
        assert client.get("/analyze/progress/run-1", headers=key).status_code == 404   # over
        assert client.get("/analyze/progress/run-1").status_code == 403
