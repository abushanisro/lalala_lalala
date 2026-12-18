import numpy as np
import pytest

from injection_molding.fill_mesh import FillMesh, check, components, joined_at_nodes


def square(n=2, thickness=2.0):
    x, y = np.meshgrid(np.arange(n + 1.0), np.arange(n + 1.0), indexing="ij")
    nodes = 10.0 * np.column_stack([x.ravel(), y.ravel(), np.zeros(x.size)])
    ids = np.arange(x.size).reshape(n + 1, n + 1)
    a, b, c, d = ids[:-1, :-1].ravel(), ids[1:, :-1].ravel(), ids[1:, 1:].ravel(), ids[:-1, 1:].ravel()
    tri = np.vstack([np.column_stack([a, b, c]), np.column_stack([a, c, d])])
    return FillMesh(nodes, tri, np.full(len(tri), thickness), np.arange(len(tri)) % 3)


def codes(mesh):
    return {i.code for i in check(mesh)}


def with_(mesh, **kw):
    return FillMesh(**{**mesh.__dict__, **kw})


def test_a_clean_mesh_has_no_issues_and_reports_its_volume():
    m = square(3)
    assert check(m) == []
    assert m.volume_mm3() == 3 * 3 * 100 * 2.0


def test_slivers_zero_area_and_bad_thickness_are_flagged_with_the_offending_triangles():
    m = square(2)
    nodes = m.nodes_mm.copy()
    nodes[4] = nodes[3] + [1e-9, 0, 0]
    assert "degenerate_triangle" in codes(with_(m, nodes_mm=nodes))
    for bad in (np.nan, 0.0, -1.0, 500.0):
        t = m.thickness_mm.copy()
        t[0] = bad
        issue = [i for i in check(with_(m, thickness_mm=t)) if i.code == "invalid_thickness"][0]
        assert issue.triangles == [0]


def test_two_separate_regions_are_reported_with_their_sizes():
    a, b = square(2), square(2)
    both = FillMesh(np.vstack([a.nodes_mm, b.nodes_mm + [100, 0, 0]]), np.vstack([a.triangles, b.triangles + len(a.nodes_mm)]),
                    np.full(16, 2.0), np.zeros(16, int))
    issue = [i for i in check(both) if i.code == "disconnected"][0]
    assert "[8, 8]" in issue.message


def test_three_triangles_on_one_edge_is_non_manifold_and_a_flipped_triangle_is_inconsistent():
    m = square(1)
    nodes = np.vstack([m.nodes_mm, [[5.0, 5.0, 10.0]]])
    third = np.vstack([m.triangles, [[0, 3, 4]]])
    mesh = FillMesh(nodes, third, np.full(3, 2.0), np.zeros(3, int))
    assert "non_manifold" in codes(mesh)
    flipped = m.triangles.copy()
    flipped[1] = flipped[1][::-1]
    assert "inconsistent_orientation" in codes(with_(m, triangles=flipped))


def test_an_empty_mesh_is_an_issue_not_a_crash():
    empty = FillMesh(np.zeros((0, 3)), np.zeros((0, 3), int), np.zeros(0), np.zeros(0, int))
    assert codes(empty) == {"no_triangles"}


def shape_ratio(mesh):
    c = mesh.corners()
    longest = np.linalg.norm(c[:, [1, 2, 0]] - c, axis=2).max(axis=1)
    return 2 * mesh.areas_mm2() / longest ** 2


def test_refinement_meets_the_edge_target_and_keeps_the_mesh_watertight_oriented_and_the_volume():
    m = square(1, thickness=1.5)
    r = m.refined(3.0, 10000)
    assert r.longest_edge_mm() <= 3.0 and check(r) == []
    assert r.volume_mm3() == pytest.approx(m.volume_mm3())
    up = np.cross(r.corners()[:, 1] - r.corners()[:, 0], r.corners()[:, 2] - r.corners()[:, 0])[:, 2]
    assert (up > 0).all()
    assert len(np.unique(r.nodes_mm, axis=0)) == len(r.nodes_mm)
    assert len(m.refined(0.01, 40).triangles) <= 40


def test_refinement_turns_a_fan_of_needles_into_well_shaped_triangles():
    arc = np.radians(np.linspace(180, 270, 7))
    nodes = np.vstack([[0.0, 0.0, 0.0], np.column_stack([60 + 12 * np.cos(arc), 60 + 12 * np.sin(arc), np.zeros(7)])])
    tri = np.column_stack([np.zeros(6, int), np.arange(2, 8), np.arange(1, 7)])
    fan = FillMesh(nodes, tri, np.full(6, 2.0), np.zeros(6, int))
    assert shape_ratio(fan).max() < 0.08
    r = fan.refined(4.0, 20000)
    assert np.percentile(shape_ratio(r), 5) > 0.2 and check(r) == []
    assert r.longest_edge_mm() <= 4.0 and r.volume_mm3() == pytest.approx(fan.volume_mm3())


def test_an_edge_is_never_flipped_across_a_crease_or_between_two_cad_faces():
    flat = square(1)
    wall = flat.nodes_mm[:, [2, 1, 0]] + [10, 0, 0]
    nodes, remap = np.unique(np.round(np.vstack([flat.nodes_mm, wall]), 9), axis=0, return_inverse=True)
    tri = remap.ravel()[np.vstack([flat.triangles, flat.triangles + 4])]
    folded = FillMesh(nodes, tri, np.full(4, 2.0), np.array([0, 0, 1, 1]))
    assert check(folded) == []
    r = folded.refined(2.0, 20000)
    in_floor, in_wall = np.abs(r.nodes_mm[:, 2]) < 1e-9, np.abs(r.nodes_mm[:, 0] - 10) < 1e-9
    assert in_floor[r.triangles[r.face_id == 0]].all() and in_wall[r.triangles[r.face_id == 1]].all()
    assert check(r) == [] and r.volume_mm3() == pytest.approx(400.0)


def test_gate_mapping_by_click_radius_and_face():
    m = square(4)
    assert m.nearest_node([21, 20, 3]) == int(np.flatnonzero((m.nodes_mm[:, 0] == 20) & (m.nodes_mm[:, 1] == 20))[0])
    assert len(m.nodes_near([20, 20, 0], 10.0)) == 5
    assert len(m.nodes_near([24, 24, 0], 0.01)) == 1
    assert set(m.nodes_on_face(0)) <= set(np.unique(m.triangles))


def split_edge(mesh, u, v, share):
    nodes = np.vstack([mesh.nodes_mm, mesh.nodes_mm[u] + share * (mesh.nodes_mm[v] - mesh.nodes_mm[u])])
    w, tri, thickness, face = len(mesh.nodes_mm), [], [], []
    for t, h, f in zip(mesh.triangles.tolist(), mesh.thickness_mm, mesh.face_id):
        if u in t and v in t:
            for old, new in ((v, w), (u, w)):
                tri.append([new if n == old else n for n in t])
                thickness.append(h)
                face.append(f)
        else:
            tri.append(t)
            thickness.append(h)
            face.append(f)
    return FillMesh(nodes, np.array(tri), np.array(thickness), np.array(face))


def test_pieces_that_touch_at_one_node_are_separate_because_melt_cannot_pass_through_a_point():
    a, b = square(2), square(2)
    corner = int(np.flatnonzero((a.nodes_mm[:, 0] == 20) & (a.nodes_mm[:, 1] == 20))[0])
    nodes = np.vstack([a.nodes_mm, b.nodes_mm + [20, 20, 0]])
    other = b.triangles + len(a.nodes_mm)
    other[other == len(a.nodes_mm)] = corner
    touching = FillMesh(nodes, np.vstack([a.triangles, other]), np.full(16, 2.0), np.zeros(16, int))
    assert len(np.unique(joined_at_nodes(touching.triangles))) == 1
    assert len(np.unique(components(touching.triangles))) == 2
    assert "disconnected" in codes(touching)
    assert len(np.unique(components(square(3).triangles))) == 1


def test_cleaning_merges_an_edge_far_shorter_than_the_rest_and_leaves_the_part_as_it_was():
    m = square(4)
    u, v = 6, 7
    dirty = split_edge(m, u, v, 0.002)
    assert "degenerate_triangle" in codes(dirty) and len(dirty.triangles) == len(m.triangles) + 2
    clean = dirty.cleaned(1.0)
    assert check(clean) == [] and len(clean.triangles) == len(m.triangles) and len(clean.nodes_mm) == len(m.nodes_mm)
    assert clean.volume_mm3() == pytest.approx(m.volume_mm3(), rel=1e-3)
    corners = clean.corners()
    assert np.linalg.norm(corners[:, [1, 2, 0]] - corners, axis=2).min() >= 1.0
    assert m.cleaned(1.0).triangles.shape == m.triangles.shape


def test_cutting_a_nearly_flat_triangle_leaves_a_short_edge_that_the_second_clean_removes():
    flat = FillMesh(np.array([[0, 0, 0], [20, 0, 0], [10.3, 0.05, 0], [10, 10, 0], [10, -10, 0]], float),
                    np.array([[0, 1, 2], [0, 2, 3], [2, 1, 3], [1, 0, 4]]), np.full(4, 2.0), np.zeros(4, int))
    cut = flat.refined(6.0, 1000)
    corners = cut.corners()
    assert np.linalg.norm(corners[:, [1, 2, 0]] - corners, axis=2).min() < 0.5
    done = cut.cleaned(2.0)
    corners = done.corners()
    assert np.linalg.norm(corners[:, [1, 2, 0]] - corners, axis=2).min() >= 2.0 and "degenerate_triangle" not in codes(done)
