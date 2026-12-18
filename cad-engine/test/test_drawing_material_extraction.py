from shared.drawing_analyzer import _extract_material, _is_label, _is_placeholder


def test_material_specification_label_is_never_returned_as_a_material():
    flat = "MATERIAL SPECIFICATION\nSEE DRAWING NOTES FOR FULL CALLOUT"
    material, confidence = _extract_material({}, flat)
    assert material == "Not specified"
    assert confidence == 0.0


def test_material_specification_recognized_as_a_label_not_a_value():
    assert _is_label("MATERIAL SPECIFICATION") is True
    assert _is_label("MATERIAL") is True
    assert _is_placeholder("SPECIFICATION") is True
    assert _is_placeholder("SPEC") is True


def test_real_material_value_still_extracted_from_title_block_pass():
    tb = {"material": "6061-T6"}
    material, confidence = _extract_material(tb, "")
    assert material == "AA6061-T6"
    assert confidence == 0.92


def test_real_inline_material_still_extracted_from_flat_text():
    flat = "TITLE BLOCK\nMATERIAL: STAINLESS 304\nREV A"
    material, confidence = _extract_material({}, flat)
    assert material == "SS304"
    assert confidence == 0.85


def test_the_rest_of_a_compound_label_is_never_returned_as_a_material():
    for label in ("MATERIAL AND HEAT TREATMENT-", "MATERIAL OF CONSTRUCTION", "MATERIAL & FINISH", "MATL / FINISH", "MATERIAL PER SPEC"):
        assert _extract_material({}, label + "\nSEE NOTES") == ("Not specified", 0.0), label


def test_a_material_stated_after_a_compound_label_is_still_read():
    material, confidence = _extract_material({}, "MATERIAL AND HEAT TREATMENT- 6061-T6 SOLUTION TREATED")
    assert material == "AA6061-T6"
    assert confidence == 0.80


def test_a_plain_material_after_its_label_is_read_as_before():
    assert _extract_material({}, "MATERIAL: EN8") == ("EN8", 0.85)
    assert _extract_material({}, "MATERIAL\nBRASS") == ("BRASS", 0.85)

