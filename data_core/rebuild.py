"""Rebuild existing tile coordinates locally without modifying the original scene cache."""
from __future__ import annotations

import argparse
import os
import traceback
from concurrent.futures import ProcessPoolExecutor, as_completed

from data_core.chunk_manager import CHUNKS_DIR, LEGACY_DIR, build_chunk_fast, list_ready_chunks


def _build(pair, force):
    import cv2
    cv2.setNumThreads(1)
    return build_chunk_fast(*pair, force=force).name


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--chunks", nargs="*", help="Explicit X,Y coordinates")
    args = parser.parse_args()
    os.environ["MAP_OFFLINE"] = "1"
    coords = {(p["cx"],p["cy"]) for directory in (LEGACY_DIR, CHUNKS_DIR) for p in list_ready_chunks(directory)}
    if args.chunks:
        coords = {tuple(map(int, item.split(","))) for item in args.chunks}
    pairs = sorted(coords, key=lambda a: (max(abs(a[0]),abs(a[1])), a[1], a[0]))
    failed = []
    with ProcessPoolExecutor(max(1, min(6, args.workers))) as ex:
        jobs = {ex.submit(_build, pair, args.force): pair for pair in pairs}
        for i, job in enumerate(as_completed(jobs), 1):
            try:
                print(f"[{i}/{len(pairs)}] {job.result()}", flush=True)
            except Exception:
                failed.append(jobs[job])
                traceback.print_exc()
    print(f"Finished {len(pairs)-len(failed)}/{len(pairs)}. Failed: {failed}")
    if failed:
        raise SystemExit(1)
    if not args.chunks:
        from data_core.audit import reconcile
        result = reconcile()
        print(f"Checked {result['counts']}. Issues: {result['issues']}")
        if result['issues']:
            print(result["examples"])
            raise SystemExit(1)


if __name__ == "__main__":
    main()
