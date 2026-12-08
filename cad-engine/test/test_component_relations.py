"""The relations between a part's features: which are returned, and that a part of thousands of features is not gone through pair by pair."""
import random

from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCC.Core.gp import gp_Pnt

from shared.component_feature_analyzer import _MOST_RELATIONS, ComponentFeatureAnalyzer, _clusters_of_midpoints

# A blank far from every feature, so nothing "lies on" it.
BLANK = {"id": "blank_1", "face_id": None, "area_mm2": 1.0, "centroid": {"x": 1e6, "y": 1e6, "z": 0.0}}


def _holes(n):
    """n holes in a row, 100 mm apart: no faces, no normal."""
    features = [{"id": f"hole{i}", "feature_type": "SimpleHole", "radius_mm": 1.0, "occurrences": [{"centroid": [100.0 * i, 0.0, 0.0]}]} for i in range(n)]
    return {"feature_graph_v2": {"features": features}}


def _relations(n, shape=None):
    return ComponentFeatureAnalyzer()._compute_gcd_relations(shape, _holes(n), BLANK, [])


def _expected(n):
    blank = [{"type": "intersects", "source_id": "blank_1", "target_id": f"hole{i}_1"} for i in range(n)]
    pairs = [
        {"type": "lies_outside", "source_id": f"hole{i}_1", "target_id": f"hole{j}_1", "distance_mm": 100.0 * (j - i)}
        for i in range(n) for j in range(i + 1, n)
    ]
    return blank + pairs


def test_every_pair_of_features_is_related_when_they_are_few():
    assert _relations(5) == _expected(5) and len(_expected(5)) == 15


def test_the_relations_returned_are_the_first_ones_in_the_same_order_when_there_are_more():
    assert len(_expected(30)) > _MOST_RELATIONS
    assert _relations(30) == _expected(30)[:_MOST_RELATIONS]


def test_a_part_of_thousands_of_features_gives_the_same_number_of_relations():
    # 4,000 features are 8 million pairs: they are not gone through once the relations returned are written
    got = _relations(4000)
    assert len(got) == _MOST_RELATIONS and got == _expected(_MOST_RELATIONS)[:_MOST_RELATIONS]


def test_the_faces_of_a_box_are_adjacent_along_its_twelve_edges():
    adjacent = [r for r in _relations(1, BRepPrimAPI_MakeBox(50.0, 40.0, 20.0).Shape()) if r["type"] == "adjacent"]
    assert len(adjacent) == 12 and all(r["angle_deg"] == 90.0 for r in adjacent)


def _first_fit(face_edges, tolerance):
    """The grouping as it is defined: every midpoint against every cluster, in the order the clusters were made."""
    clusters = []
    for fi, mid in face_edges:
        for cluster in clusters:
            if cluster[0][1].Distance(mid) < tolerance:
                cluster.append((fi, mid))
                break
        else:
            clusters.append([(fi, mid)])
    return clusters


def test_midpoints_are_grouped_as_by_measuring_each_against_every_cluster():
    rng = random.Random(7)
    # points on a 0.05 mm lattice, moved a little: many pairs sit just inside and just outside the 0.1 mm tolerance, on both sides of zero
    points = [gp_Pnt(*(0.05 * rng.randint(-12, 12) + rng.uniform(-0.004, 0.004) for _ in range(3))) for _ in range(3000)]
    points += [gp_Pnt(float("nan"), 0.0, 0.0), gp_Pnt(0.0, 0.0, 0.0), gp_Pnt(float("nan"), 0.0, 0.0)]
    face_edges = list(enumerate(points))
    got, expected = _clusters_of_midpoints(face_edges, 0.1), _first_fit(face_edges, 0.1)
    assert [[fi for fi, _ in c] for c in got] == [[fi for fi, _ in c] for c in expected]
    assert len(got) < len(points) and max(len(c) for c in got) > 1
