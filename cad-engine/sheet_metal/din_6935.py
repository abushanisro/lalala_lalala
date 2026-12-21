import math

DIN_6935 = "DIN 6935:2011-10"

LOG_LIMIT_RATIO = 5.0


def k_factor(inside_radius_mm: float, thickness_mm: float) -> float:
    if not thickness_mm > 0:
        raise ValueError(f"{DIN_6935} needs a positive sheet thickness, not {thickness_mm} mm")
    ratio = inside_radius_mm / thickness_mm
    if ratio >= LOG_LIMIT_RATIO:
        k = 1.0
    elif ratio > 0:
        k = 0.65 + 0.5 * math.log10(ratio)
    else:
        k = 0.0
    return min(1.0, max(0.0, k)) / 2.0


def bend_allowance_mm(angle_rad: float, inside_radius_mm: float, thickness_mm: float) -> float:
    return angle_rad * (inside_radius_mm + k_factor(inside_radius_mm, thickness_mm) * thickness_mm)
