import os
import re
import tempfile

from OCC.Core.BRepPrimAPI import BRepPrimAPI_MakeBox  # type: ignore
from OCC.Core.IFSelect import IFSelect_RetDone  # type: ignore
from OCC.Core.STEPControl import STEPControl_AsIs, STEPControl_Reader, STEPControl_Writer  # type: ignore

from shared.stable_face_id import compute_stable_face_id
from shared.step_pmi import read_step_gdt

AP242_WITH_GDT = """ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('gdt.stp','2026-09-27T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }'));
ENDSEC;
DATA;
#1=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#2=DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);
#3=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#1);
#4=(CONVERSION_BASED_UNIT('INCH',#3)LENGTH_UNIT()NAMED_UNIT(#2));
#10=APPLICATION_CONTEXT('managed model based 3d engineering');
#11=PRODUCT_CONTEXT('',#10,'mechanical');
#12=PRODUCT('part','part','',(#11));
#13=PRODUCT_DEFINITION_FORMATION('','',#12);
#14=PRODUCT_DEFINITION_CONTEXT('part definition',#10,'design');
#15=PRODUCT_DEFINITION('design','',#13,#14);
#16=PRODUCT_DEFINITION_SHAPE('','',#15);
#17=SHAPE_ASPECT('top face','',#16,.T.);
#18=SHAPE_ASPECT('bore','',#16,.T.);
#20=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.05),#1);
#21=FLATNESS_TOLERANCE('flatness','',#20,#17);
#30=DATUM('','',#16,.F.,'A');
#31=DATUM_REFERENCE_COMPARTMENT('','',#16,.F.,#30,$);
#32=DATUM_SYSTEM('','',#16,.F.,(#31));
#33=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.004),#4);
#34=(GEOMETRIC_TOLERANCE('position','',#33,#18)GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE((#32))POSITION_TOLERANCE());
ENDSEC;
END-ISO-10303-21;
"""


def test_reads_semantic_gdt_with_unit_conversion():
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "gdt.stp")
        with open(path, "w") as fh:
            fh.write(AP242_WITH_GDT)
        result = read_step_gdt(path)

    assert result["status"] == "read", result
    assert result["unresolved"] == []
    by_type = {c["type"]: c["tolerance"] for c in result["gdt_callouts"]}
    assert by_type == {"flatness": 0.05, "position": 0.1016}
    assert all(c["face_ids"] == [] for c in result["gdt_callouts"])


def test_plain_step_reports_no_gdt():
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "plain.step")
        writer = STEPControl_Writer()
        writer.Transfer(BRepPrimAPI_MakeBox(40.0, 30.0, 20.0).Shape(), STEPControl_AsIs)
        assert writer.Write(path) == IFSelect_RetDone
        result = read_step_gdt(path)

    assert result == {"status": "no_tolerance_entities", "gdt_callouts": [], "unresolved": []}


def test_flatness_resolves_its_real_toleranced_face():
    with tempfile.TemporaryDirectory() as tmp:
        box_path = os.path.join(tmp, "box.stp")
        writer = STEPControl_Writer()
        box_shape = BRepPrimAPI_MakeBox(40.0, 30.0, 20.0).Shape()
        writer.Transfer(box_shape, STEPControl_AsIs)
        assert writer.Write(box_path) == IFSelect_RetDone
        text = open(box_path, encoding="utf-8", errors="replace").read()

        face_id = re.findall(r"#(\d+)\s*=\s*ADVANCED_FACE\(", text)[0]
        rep_id = re.findall(r"#(\d+)\s*=\s*ADVANCED_BREP_SHAPE_REPRESENTATION\(", text)[0]
        n = max(int(m) for m in re.findall(r"#(\d+)\s*=", text)) + 1
        sa, giu, tol, lu, lm = n, n + 1, n + 2, n + 3, n + 4
        extra = (
            f"#{lu}=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));\n"
            f"#{lm}=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.05),#{lu});\n"
            f"#{sa}=SHAPE_ASPECT('top face','',$,.T.);\n"
            f"#{giu}=GEOMETRIC_ITEM_SPECIFIC_USAGE('','',#{sa},#{rep_id},(#{face_id}));\n"
            f"#{tol}=FLATNESS_TOLERANCE('flatness','',#{lm},#{sa});\n"
        )
        gdt_path = os.path.join(tmp, "gdt_box.stp")
        with open(gdt_path, "w", encoding="utf-8") as fh:
            fh.write(text.replace("ENDSEC;\nEND-ISO-10303-21;", extra + "ENDSEC;\nEND-ISO-10303-21;"))

        result = read_step_gdt(gdt_path)

        from OCC.Core.TopAbs import TopAbs_FACE  # type: ignore
        from OCC.Core.TopExp import TopExp_Explorer  # type: ignore
        from OCC.Core.TopoDS import topods  # type: ignore

        reader = STEPControl_Reader()
        assert reader.ReadFile(box_path) == IFSelect_RetDone
        reader.TransferRoots()
        real_face_ids = set()
        exp = TopExp_Explorer(reader.Shape(), TopAbs_FACE)
        while exp.More():
            real_face_ids.add(compute_stable_face_id(topods.Face(exp.Current())))
            exp.Next()

    assert result["status"] == "read", result
    assert len(result["gdt_callouts"]) == 1
    callout = result["gdt_callouts"][0]
    assert callout["type"] == "flatness"
    assert len(real_face_ids) == 6
    assert len(callout["face_ids"]) == 1
    assert callout["face_ids"][0] in real_face_ids
