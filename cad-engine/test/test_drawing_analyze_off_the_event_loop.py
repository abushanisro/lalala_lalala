import inspect

from shared.drawing_analyzer import analyze_drawing


def test_the_drawing_route_is_not_run_on_the_event_loop():
    assert not inspect.iscoroutinefunction(analyze_drawing)
