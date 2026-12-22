from __future__ import annotations

import argparse

from data_core.config import KOPTEVO_BBOX
from data_core.fusion.builder import build_city_tile


def main() -> None:
    parser = argparse.ArgumentParser(description="Build stylized 3D city Data Core tile.")
    parser.add_argument("--prefix", default="koptevo", help="Output file prefix (default: koptevo)")
    args = parser.parse_args()

    tile = build_city_tile(KOPTEVO_BBOX, out_prefix=args.prefix)
    st = tile["stats"]
    n = max(1, st["buildings_total"])

    print("\n================ DATA QUALITY SUMMARY ================")
    print(f"Tile ID          : {tile['tile_id']} ({tile['bounds_m']['width_m']}m x {tile['bounds_m']['height_m']}m)")
    print(f"Buildings total  : {st['buildings_total']}")
    print(f"Passports (ЖКХ)  : {st['passport_sources']}")
    print(f"Levels sources   : {st['levels_sources']}")
    print(f"Roof colors      : {st['roof_sources']} (rejected: {st['roof_rejected_reasons']})")
    print(f"Facade colors    : {st['facade_sources']}")
    yp = st["facade_sources"].get("yandex_pano", 0)
    osm_f = st["facade_sources"].get("osm", 0)
    fb_f = st["facade_sources"].get("archetype_fallback", 0)
    print(f"  -> Panoramas: {yp}/{n} ({yp/n*100:.1f}%) | OSM: {osm_f}/{n} ({osm_f/n*100:.1f}%) | Fallback: {fb_f}/{n} ({fb_f/n*100:.1f}%)")
    print(f"SegFormer avg    : {st['pano_avg_infer_ms']} ms/crop")
    print(f"Environment      : {st['trees_total']} trees | {st['roads_count']} roads | {st['railways_count']} railways/trams")
    print(f"Build time       : {st['build_time_s']} s")
    print("======================================================")


if __name__ == "__main__":
    main()
