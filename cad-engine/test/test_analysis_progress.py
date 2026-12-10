"""Progress of an analysis: its step and time always; percent and time left only from what an analysis of its kind took before."""
from shared import analysis_progress
from shared.analysis_progress import AnalysisProgress
from shared.kept_results import KeptResults


class _Clock:
    def __init__(self):
        self.now = 100.0

    def __call__(self):
        return self.now


def _progress(tmp_path, clock):
    return AnalysisProgress(KeptResults(tmp_path, ttl_seconds=3600, max_files=10), clock=clock)


def _run(progress, clock, run_id, kind, steps, completed=True):
    """A whole run: (step, seconds) in order."""
    token = progress.begin(run_id, kind, steps[0][0])
    for (_, seconds), following in zip(steps, steps[1:] + [None]):
        clock.now += seconds
        if following is not None:
            analysis_progress.step(following[0])
    progress.end(run_id, token, completed)


def test_the_first_analysis_of_a_kind_gives_its_step_and_time_and_no_made_up_numbers(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)
    token = progress.begin("r1", "forged", "Reading the model")
    clock.now += 2
    analysis_progress.step("Measuring the geometry")
    clock.now += 5
    assert progress.read("r1") == {"step": "Measuring the geometry", "elapsed_seconds": 7.0, "percent": None, "remaining_seconds": None}
    progress.end("r1", token, True)
    assert progress.read("r1") is None


def test_the_next_one_is_measured_against_what_the_last_took(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)
    _run(progress, clock, "r1", "forged", [("Reading the model", 10), ("Measuring the geometry", 60), ("Relating the features to each other", 30)])
    token = progress.begin("r2", "forged", "Reading the model")
    clock.now += 5
    assert progress.read("r2") == {"step": "Reading the model", "elapsed_seconds": 5.0, "percent": 5, "remaining_seconds": 95}
    clock.now += 5
    analysis_progress.step("Measuring the geometry")
    clock.now += 30
    assert progress.read("r2") == {"step": "Measuring the geometry", "elapsed_seconds": 40.0, "percent": 40, "remaining_seconds": 60}
    progress.end("r2", token, True)


def test_a_slower_part_has_proportionally_more_time_left(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)
    _run(progress, clock, "r1", "forged", [("Reading the model", 10), ("Measuring the geometry", 60), ("Relating the features to each other", 30)])
    token = progress.begin("r2", "forged", "Reading the model")
    clock.now += 20                                   # twice as long as last time
    analysis_progress.step("Measuring the geometry")
    clock.now += 60                                   # half way through a step now expected to take 120
    state = progress.read("r2")
    assert state["percent"] == 40 and state["remaining_seconds"] == 60 + 60
    progress.end("r2", token, True)


def test_a_step_that_overruns_never_reads_as_finished_and_gives_no_time_left(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)
    _run(progress, clock, "r1", "forged", [("Reading the model", 10), ("Measuring the geometry", 90)])
    token = progress.begin("r2", "forged", "Reading the model")
    clock.now += 10
    analysis_progress.step("Measuring the geometry")
    clock.now += 500
    state = progress.read("r2")
    assert state["percent"] == 95 and state["remaining_seconds"] is None
    progress.end("r2", token, True)


def test_kinds_are_learned_apart_and_a_failed_run_teaches_nothing(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)
    _run(progress, clock, "r1", "forged", [("Reading the model", 10), ("Measuring the geometry", 90)])
    _run(progress, clock, "r2", "die_cast", [("Reading the model", 1), ("Measuring the geometry", 1)], completed=False)
    token = progress.begin("r3", "die_cast", "Reading the model")
    clock.now += 3
    assert progress.read("r3")["percent"] is None
    progress.end("r3", token, True)


def test_what_was_learned_outlives_the_process(tmp_path):
    clock = _Clock()
    _run(_progress(tmp_path, clock), clock, "r1", "", [("Reading the model", 10), ("Measuring the geometry", 30)])
    later = _progress(tmp_path, clock)
    token = later.begin("r2", "", "Reading the model")
    clock.now += 5
    assert later.read("r2")["percent"] == 12
    later.end("r2", token, True)


def test_a_step_named_outside_a_run_does_nothing():
    analysis_progress.step("Measuring the geometry")


def test_a_measurement_is_a_step_of_its_own_and_the_step_around_it_goes_on_after(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)

    @analysis_progress.named("Measuring the wall thickness")
    def measure():
        clock.now += 40
        assert progress.read("r1")["step"] == "Measuring the wall thickness"
        return "measured"

    def analyse(run_id):
        token = progress.begin(run_id, "forged", "Finding the process features")
        clock.now += 10
        assert measure() == "measured"
        assert progress.read(run_id)["step"] == "Finding the process features"
        clock.now += 50
        return token

    progress.end("r1", analyse("r1"), True)
    # The next run is measured against the three parts in their order: 10 s, 40 s inside the measurement, 50 s after it.
    token = progress.begin("r2", "forged", "Finding the process features")
    clock.now += 5
    assert progress.read("r2")["percent"] == 5
    clock.now += 5

    @analysis_progress.named("Measuring the wall thickness")
    def measure_again():
        clock.now += 20
        half_way = progress.read("r2")
        clock.now += 20
        return half_way

    assert measure_again() == {"step": "Measuring the wall thickness", "elapsed_seconds": 30.0, "percent": 30, "remaining_seconds": 70}
    clock.now += 25
    assert progress.read("r2") == {"step": "Finding the process features", "elapsed_seconds": 75.0, "percent": 75, "remaining_seconds": 25}
    progress.end("r2", token, True)


def test_a_step_that_says_how_much_of_its_work_is_done_is_timed_by_this_run(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)
    _run(progress, clock, "r1", "forged", [("Reading the model", 10), ("Measuring the wall thickness", 60), ("Relating the features to each other", 30)])
    token = progress.begin("r2", "forged", "Reading the model")
    clock.now += 10
    analysis_progress.step("Measuring the wall thickness")
    clock.now += 100                                  # already past the 60 s it took last time
    analysis_progress.share(1, 4)                     # and a quarter of the rays are done: 400 s in all, the part is that much slower
    state = progress.read("r2")
    assert state["percent"] == 25                     # 10 + a quarter of 60, of 100
    assert state["remaining_seconds"] == 300 + round(30 * (10 + 400) / (10 + 60))
    # too small a share says nothing yet: the time spent against last time's is used
    analysis_progress.step("Relating the features to each other")
    clock.now += 3
    analysis_progress.share(1, 1000)
    assert progress.read("r2")["percent"] == 70 + int(30 * 3 / (30 * (10 + 100) / (10 + 60)))
    progress.end("r2", token, True)


def test_a_measurement_outside_a_run_just_runs():
    @analysis_progress.named("Measuring the wall thickness")
    def measure(a, b=2):
        analysis_progress.share(1, 2)
        return a + b

    assert measure(1) == 3 and measure.__name__ == "measure"



def _whole_run(progress, clock, run_id, model_bytes, seconds):
    token = progress.begin(run_id, "forged", "Reading the model", model_bytes)
    clock.now += seconds
    progress.end(run_id, token, True)


def _time_left_at_the_start(progress, run_id, model_bytes):
    token = progress.begin(run_id, "forged", "Reading the model", model_bytes)
    left = progress.read(run_id)["remaining_seconds"]
    progress.end(run_id, token, False)
    return left


def test_a_model_is_measured_against_what_one_of_its_own_size_took(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)
    _whole_run(progress, clock, "small", 300_000, 6.0)
    _whole_run(progress, clock, "large", 3_000_000, 50.0)

    # The large model was the last analysed, and the small one is still measured against the small one's time (and so the other way).
    assert _time_left_at_the_start(progress, "r3", 400_000) == 6
    assert _time_left_at_the_start(progress, "r4", 3_500_000) == 50


def test_with_nothing_learned_for_its_size_a_model_is_measured_against_the_nearest_size(tmp_path):
    clock = _Clock()
    progress = _progress(tmp_path, clock)
    _whole_run(progress, clock, "small", 300_000, 6.0)
    _whole_run(progress, clock, "large", 3_000_000, 50.0)

    assert _time_left_at_the_start(progress, "r3", 1_500_000) == 50     # one doubling under the large model, three over the small one
    assert _time_left_at_the_start(progress, "r4", 40_000) == 6
    assert _time_left_at_the_start(progress, "r5", 0) is None           # too far from anything learned to be like it
