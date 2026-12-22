from __future__ import annotations

import re
from dataclasses import dataclass

OSM_COLOR_MAP: dict[str, str] = {
    "white": "#e8e6e0",
    "beige": "#dfd2ba",
    "cream": "#eae2cd",
    "ivory": "#ede7d8",
    "grey": "#adb2b8",
    "gray": "#adb2b8",
    "lightgrey": "#cfd2d6",
    "lightgray": "#cfd2d6",
    "darkgrey": "#6c7178",
    "darkgray": "#6c7178",
    "silver": "#c4c9ce",
    "black": "#3f4247",
    "red": "#b55748",
    "darkred": "#823c31",
    "brown": "#966a4f",
    "lightbrown": "#bf9371",
    "darkbrown": "#6b4a3a",
    "tan": "#d4b894",
    "ochre": "#d4a259",
    "orange": "#d48450",
    "yellow": "#e0c678",
    "lightyellow": "#ebe0a8",
    "green": "#638a62",
    "lightgreen": "#96b88a",
    "darkgreen": "#436646",
    "blue": "#6689ad",
    "lightblue": "#94b5cf",
    "darkblue": "#435d7d",
    "pink": "#d49f9d",
    "maroon": "#854444",
    "sand": "#decba6",
    "terracotta": "#b46049", "brickred": "#a64b3e", "burgundy": "#863e40",
    "lightbeige": "#e6dac5", "darkbeige": "#b29e82", "lightred": "#d7937e",
    "turquoise": "#65a6a6", "creamwhite": "#ece6d5", "gold": "#cda357",
    "silvergrey": "#b4b8b8", "anthracite": "#484b50", "purple": "#9478a9",
    "красный": "#b55748", "белый": "#e8e6e0", "бежевый": "#dfd2ba",
    "серый": "#adb2b8", "зелёный": "#638a62", "жёлтый": "#e0c678",
    "желтый": "#e0c678", "зеленый": "#638a62", "синий": "#6689ad", "голубой": "#94b5cf",
    "коричневый": "#966a4f", "розовый": "#d49f9d", "чёрный": "#3f4247", "черный": "#3f4247",
    "lightpink": "#e0b7ad", "salmon": "#d28e76", "wheat": "#dac8a6",
    "goldenrod": "#cf9c44", "blanchedalmond": "#e4d7bf",
    "steelblue": "#53798d", "slategray": "#647380", "slategrey": "#647380",
}

VALID_MATERIALS = {
    "brick", "plaster", "panel", "concrete", "cement_block", "metal",
    "metal_plates", "glass", "mirror", "wood", "stone", "vinyl", "tile", "slate",
}

MATERIAL_TYPOS = {
    "meral": "metal",
    "metall": "metal",
    "brik": "brick",
    "concete": "concrete",
    "plastr": "plaster", "vplaster": "plaster", "wooden": "wood", "кирпич": "brick",
    "панель": "panel", "стекло": "glass", "металл": "metal", "concrete_panels": "panel",
}


def sanitize_osm_building_tags(raw_tags: dict[str, str]) -> tuple[dict[str, str], list[str]]:
    tags = {k: str(v).strip() for k,v in raw_tags.items() if isinstance(k,str) and v is not None}
    for key in ("building", "building:part", "building:use"):
        if key in tags:
            tags[key] = {"appartments":"apartments", "apartment":"apartments",
                         "apartements":"apartments", "warehous":"warehouse"}.get(tags[key].lower(),tags[key].lower())
    fixes: list[str] = []
    for src, dst in (("building:color", "building:colour"), ("roof:color", "roof:colour"),
                     ("building:height", "height"), ("building:roof:shape", "roof:shape"),
                     ("building:facade:colour", "building:colour"), ("facade:colour", "building:colour"),
                     ("building:levels:aboveground", "building:levels"), ("building:min_height", "min_height"),
                     ("building:roof:height", "roof:height"), ("building:roof:material", "roof:material"),
                     ("building:roof:colour", "roof:colour"), ("building:facade:material", "building:material"),
                     ("facade:material", "building:material")):
        if tags.get(src) and not tags.get(dst):
            tags[dst] = tags[src]
            fixes.append(f"alias:{src}->{dst}")
    mat = (tags.get("building:material") or "").strip().lower()
    col = (tags.get("building:colour") or "").strip().lower()

    if mat:
        tags["building:material"] = mat
    if mat in MATERIAL_TYPOS:
        tags["building:material"] = MATERIAL_TYPOS[mat]
        fixes.append(f"material:{mat}->{tags['building:material']}")
        mat = tags["building:material"]

    if mat and all(parse_osm_color_to_hex(v) for v in mat.split(";")) and not col:
        tags["building:colour"] = mat
        tags.pop("building:material", None)
        fixes.append(f"moved_color_from_material:{mat}")
        mat = ""
    if mat in OSM_COLOR_MAP and (col in VALID_MATERIALS or col in MATERIAL_TYPOS):
        new_mat = MATERIAL_TYPOS.get(col, col)
        tags["building:material"] = new_mat
        tags["building:colour"] = mat
        fixes.append(f"swapped:mat={mat},col={col}")
        mat, col = new_mat, mat

    if col in VALID_MATERIALS:
        if not mat:
            tags["building:material"] = col
        tags.pop("building:colour", None)
        fixes.append(f"dropped_material_in_colour:{col}")

    shape = str(tags.get("roof:shape") or "").strip().lower()
    if shape:
        if parse_osm_color_to_hex(shape):
            if not tags.get("roof:colour"):
                tags["roof:colour"] = shape
            tags.pop("roof:shape")
            fixes.append("moved_color_from_roof_shape")
        else:
            tags["roof:shape"] = {"gable":"gabled", "hip":"hipped", "pitched":"gabled",
                                  "pyramid":"pyramidal","flat_roof":"flat","shed":"skillion"}.get(shape,shape)
    if "addr:street" in tags:
        tags["addr:street"] = tags["addr:street"].replace("\u200b", "").strip()
    return tags, fixes


def parse_osm_color_to_hex(val: str | None) -> list[str]:
    if not val or not isinstance(val,str):
        return []
    def rgb(m):
        parts = [int(c) for c in m.groups()]
        return "#" + "".join(f"{n:02x}" for n in parts) if max(parts) <= 255 else ""
    val = re.sub(r"(?i)rgb\(\s*(\d{1,3})\s*[,]?\s+(\d{1,3})\s*[,]?\s+(\d{1,3})\s*\)",rgb,val)
    val = re.sub(r"(?i)rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)",rgb,val)
    out: list[str] = []
    for part in re.split(r"[;,/]+", val.strip().lower()):
        p = re.sub(r"[ _-]", "", part.strip())
        if not p:
            continue
        if re.fullmatch(r"#[0-9a-f]{6}", p):
            out.append(p)
        elif re.fullmatch(r"#[0-9a-f]{3}", p):
            out.append("#" + "".join(c * 2 for c in p[1:]))
        elif re.fullmatch(r"[0-9a-f]{6}", p):
            out.append("#" + p)
        elif p in OSM_COLOR_MAP:
            out.append(OSM_COLOR_MAP[p])
    return out


@dataclass(frozen=True)
class BuildingArchetype:
    id: str
    arch_class: str  # brick_historic | brick_soviet | panel_soviet | modern_residential | glass_modern | industrial_service
    floor_height_m: float
    default_levels: int
    default_roof_shape: str
    default_roof_hex: str
    default_facade_zones: dict[str, str]
    balconies: str  # "none" | "loggia" | "balcony" | "mixed"
    wall_material: str


ARCHETYPES: dict[str, BuildingArchetype] = {
    "soviet_panel_p44": BuildingArchetype(
        id="soviet_panel_p44",
        arch_class="panel_soviet",
        floor_height_m=2.85,
        default_levels=17,
        default_roof_shape="flat",
        default_roof_hex="#929089",
        default_facade_zones={"base": "#73787e", "low": "#dad4c8", "mid": "#e3ded2", "top": "#ded9cd"},
        balconies="loggia",
        wall_material="concrete_panel",
    ),
    "soviet_panel_ii68": BuildingArchetype(
        id="soviet_panel_ii68",
        arch_class="panel_soviet",
        floor_height_m=2.85,
        default_levels=16,
        default_roof_shape="flat",
        default_roof_hex="#9a978e",
        default_facade_zones={"base": "#6c7278", "low": "#ccc8be", "mid": "#d8d4ca", "top": "#d2cec4"},
        balconies="loggia",
        wall_material="concrete_panel",
    ),
    "soviet_panel_9_12": BuildingArchetype(
        id="soviet_panel_9_12",
        arch_class="panel_soviet",
        floor_height_m=2.80,
        default_levels=9,
        default_roof_shape="flat",
        default_roof_hex="#84837f",
        default_facade_zones={"base": "#70747a", "low": "#d4d2cc", "mid": "#e0ded8", "top": "#dad8d2"},
        balconies="balcony",
        wall_material="concrete_panel",
    ),
    "khrushchevka_5": BuildingArchetype(
        id="khrushchevka_5",
        arch_class="brick_soviet",
        floor_height_m=2.75,
        default_levels=5,
        default_roof_shape="hipped",
        default_roof_hex="#86837d",
        default_facade_zones={"base": "#756d65", "low": "#d4cbb6", "mid": "#dfd6c1", "top": "#d9d0bb"},
        balconies="balcony",
        wall_material="brick",
    ),
    "stalinka_brick": BuildingArchetype(
        id="stalinka_brick",
        arch_class="brick_soviet",
        floor_height_m=3.30,
        default_levels=5,
        default_roof_shape="hipped",
        default_roof_hex="#96897e",
        default_facade_zones={"base": "#78574c", "low": "#d6c1a0", "mid": "#e2cfa9", "top": "#dcc9a4"},
        balconies="balcony",
        wall_material="brick",
    ),
    "pre_rev_brick": BuildingArchetype(
        id="pre_rev_brick",
        arch_class="brick_historic",
        floor_height_m=3.40,
        default_levels=4,
        default_roof_shape="gabled",
        default_roof_hex="#96897e",
        default_facade_zones={"base": "#705d52", "low": "#b86b54", "mid": "#c4745c", "top": "#ba6d56"},
        balconies="none",
        wall_material="brick",
    ),
    "modern_monolith": BuildingArchetype(
        id="modern_monolith",
        arch_class="modern_residential",
        floor_height_m=3.10,
        default_levels=16,
        default_roof_shape="flat",
        default_roof_hex="#7e8287",
        default_facade_zones={"base": "#5b6068", "low": "#d4cfc6", "mid": "#e6e2da", "top": "#dedad2"},
        balconies="loggia",
        wall_material="ventilated_facade",
    ),
    "glass_tower": BuildingArchetype(
        id="glass_tower",
        arch_class="glass_modern",
        floor_height_m=3.60,
        default_levels=6,
        default_roof_shape="flat",
        default_roof_hex="#5d6875",
        default_facade_zones={"base": "#3f4954", "low": "#526c84", "mid": "#5c7a96", "top": "#6685a3"},
        balconies="none",
        wall_material="glass",
    ),
    "industrial": BuildingArchetype(
        id="industrial",
        arch_class="industrial_service",
        floor_height_m=4.20,
        default_levels=2,
        default_roof_shape="flat",
        default_roof_hex="#828480",
        default_facade_zones={"base": "#666a6e", "low": "#a8aaad", "mid": "#b8babd", "top": "#b0b2b5"},
        balconies="none",
        wall_material="concrete",
    ),
    "retail_commercial": BuildingArchetype(
        id="retail_commercial",
        arch_class="retail",
        floor_height_m=3.80,
        default_levels=1,
        default_roof_shape="flat",
        default_roof_hex="#8a8d91",
        default_facade_zones={"base": "#5c6066", "low": "#c8ccd2", "mid": "#dadde2", "top": "#d0d3d8"},
        balconies="none",
        wall_material="metal_plates",
    ),
    "public_civic": BuildingArchetype(
        id="public_civic",
        arch_class="brick_soviet",
        floor_height_m=3.50,
        default_levels=3,
        default_roof_shape="hipped",
        default_roof_hex="#868580",
        default_facade_zones={"base": "#756e65", "low": "#d4c8b4", "mid": "#dfd4c0", "top": "#d8cdb9"},
        balconies="none",
        wall_material="brick",
    ),
    "transport_station": BuildingArchetype(
        id="transport_station",
        arch_class="transport_hub",
        floor_height_m=4.50,
        default_levels=1,
        default_roof_shape="flat",
        default_roof_hex="#c6cacd",
        default_facade_zones={"base": "#5b6168", "low": "#6b859c", "mid": "#7a97b0", "top": "#e2e5ea"},
        balconies="none",
        wall_material="glass",
    ),
    "generic_lowrise": BuildingArchetype(
        id="generic_lowrise",
        arch_class="generic_lowrise",
        floor_height_m=3.00,
        default_levels=2,
        default_roof_shape="gabled",
        default_roof_hex="#8a8781",
        default_facade_zones={"base": "#6e6c68", "low": "#c4beb4", "mid": "#d0cac0", "top": "#c9c3b9"},
        balconies="none",
        wall_material="brick",
    ),
}


def _variant(base: str, key: str, arch: str, material: str, balconies: str,
             height: float, roof: str, levels: int) -> None:
    from dataclasses import replace
    ARCHETYPES[key] = replace(ARCHETYPES[base], id=key, arch_class=arch, wall_material=material,
                              balconies=balconies, floor_height_m=height, default_roof_shape=roof,
                              default_levels=levels)


_variant("generic_lowrise", "private_house", "lowrise", "wood", "none", 2.95, "gabled", 1)
_variant("industrial", "utility", "utility", "metal", "none", 2.9, "flat", 1)
_variant("industrial", "shelter", "open_structure", "metal", "none", 3.2, "flat", 1)
_variant("public_civic", "place_of_worship", "religious", "brick", "none", 5.2, "dome", 2)
_variant("retail_commercial", "shopping_centre", "retail", "metal_plates", "none", 4.65, "flat", 2)
_variant("public_civic", "business", "business", "concrete", "none", 3.65, "flat", 3)
_variant("public_civic", "school", "civic", "brick", "none", 3.55, "flat", 3)
_variant("soviet_panel_9_12", "panel_5", "panel_soviet", "concrete_panel", "balcony", 2.76, "flat", 5)
_variant("soviet_panel_9_12", "block_5", "block_soviet", "cement_block", "balcony", 2.76, "flat", 5)
_variant("soviet_panel_ii68", "block_tower", "block_soviet", "cement_block", "loggia", 2.85, "flat", 14)
_variant("khrushchevka_5", "brick_tower", "brick_soviet", "brick", "loggia", 2.95, "flat", 14)
_variant("soviet_panel_9_12", "panel_slab", "panel_soviet", "concrete_panel", "balcony", 2.8, "flat", 9)
_variant("modern_monolith", "modern_panel", "modern_residential", "concrete_panel", "loggia", 3., "flat", 17)
_variant("pre_rev_brick", "historic_gate", "brick_historic", "brick", "none", 4.1, "flat", 2)


WORSHIP = {'church','cathedral','chapel','mosque','temple','synagogue','shrine',
           'religious','place_of_worship','wayside_shrine'}
RETAIL = {'retail','store','supermarket','hypermarket','mall','kiosk','department_store'}


def normalized_series(value: str | None) -> str:
    """Canonical spelling for classification only. Preserve the original value in the dossier."""
    ser = re.sub(r"[\s.\u2010-\u2015_/-]+", "", str(value or "").upper())
    return ser.replace("П", "P").replace("КОPЭ", "KOPE").replace("I", "1").replace("К", "K")


def classify_archetype(
    building_type: str,
    series: str | None,
    year: int | None,
    levels: int | None,
    wall_material: str | None,
) -> BuildingArchetype:
    ser = normalized_series(series)
    mat = (wall_material or "").lower()
    bt = (building_type or "yes").lower()
    floors = levels or 0
    brick = "кирпич" in mat or "brick" in mat
    block = "блоч" in mat or "block" in mat
    panel = "панел" in mat or "panel" in mat
    # Match use first: a new transformer cabin is never a residential high rise.
    if bt in {"train_station", "transportation", "bridge", "station"}:
        key = "transport_station"
    elif bt in {"roof", "canopy", "gazebo", "carport", "shelter", "grandstand"}:
        key = "shelter"
    elif bt in WORSHIP:
        key = "place_of_worship"
    elif bt in {"garage", "garages", "shed", "sheds", "hut", "service", "transformer_tower",
                "guardhouse", "barn", "greenhouse", "outbuilding", "toilets", "ruins"}:
        key = "utility"
    elif bt in {"industrial", "warehouse", "parking", "hangar", "factory", "depot", "farm_auxiliary"}:
        key = "industrial"
    elif bt in {"school", "kindergarten", "college", "university", "hospital", "sport_hall", "sports_centre"}:
        key = "school"
    elif bt in {"house", "detached", "bungalow", "farm", "cottage", "cabin", "semidetached_house", "terrace"}:
        key = "pre_rev_brick" if brick and year and year < 1926 else "private_house"
    elif bt in RETAIL:
        key = "shopping_centre" if bt in {"mall","department_store","hypermarket"} else "retail_commercial"
    elif mat in {"glass", "mirror", "стекло"} or (bt in {"office", "commercial"} and floors >= 5 and not brick):
        key = "glass_tower"
    elif bt in {"office","commercial"}:
        key = "pre_rev_brick" if year and year < 1926 else "business"
    elif bt in {"public", "civic", "museum", "fire_station", "library", "hotel"}:
        key = "pre_rev_brick" if year and year < 1926 else "public_civic"
    elif re.search(r"(?:P44|П44)", ser):
        key = "soviet_panel_p44"
    elif ser.startswith(("1168", "P68", "И68", "II68")):
        key = "soviet_panel_ii68"
    elif ser.startswith(("И209", "1118", "P18", "И18")) or (block and floors >= 7):
        key = "block_tower"
    elif "ВУЛЫХ" in ser or ser.startswith(("1167", "СМ6", "1129")) or (brick and floors >= 8 and (year or 1970) < 2003):
        key = "brick_tower"
    elif ser.startswith(("1510", "1МГ300")) or (block and floors and floors <= 6):
        key = "block_5"
    elif ser.startswith(("1511", "1447", "1466", "1128", "1143")):
        key = "khrushchevka_5"
    elif ser.startswith(("1410", "1114", "1101", "1105", "1108")):
        key = "stalinka_brick"
    elif ser.startswith(("K7", "1515", "1464", "1МГ", "1Р303")) and floors <= 6:
        key = "panel_5"
    elif ser.startswith(("1149", "P46", "ИP46", "1515", "1605", "P3", "KOPE", "P30", "P55", "1МГ")):
        key = "modern_panel" if year and year >= 2003 else "soviet_panel_9_12"
    elif panel:
        key = "modern_panel" if year and year >= 2003 else "panel_5" if floors <= 6 else "panel_slab"
    elif bt in {"apartments", "residential", "dormitory"} or floors >= 5:
        if year and year < 1926:
            key = "pre_rev_brick"
        elif year and year <= 1958:
            key = "stalinka_brick"
        elif (year and year >= 2003) or floors >= 19 or "монолит" in mat:
            key = "modern_monolith"
        elif floors >= 7:
            key = "soviet_panel_9_12"
        else:
            key = "khrushchevka_5"
    else:
        key = "generic_lowrise"
    return ARCHETYPES[key]
