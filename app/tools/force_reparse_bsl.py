"""Mark BSL files for re-parse by the next incremental cycle.

Use after a change in BSL parsing (e.g. line-ending normalization): incremental cycles
re-parse only files whose content changed, so already-indexed files keep the old parse.

Resets size/mtime/hash of the selected rows in `artifact_manifest` (scope
`artifact:base:bsl`); the next cycle sees a stat mismatch, re-hashes the file, finds the
hash differs and handles it as changed: re-parse, routines/CALLS update, and BSL code
search re-embeds only routines whose body actually changed.

Runs inside the metacode container:
    python tools/force_reparse_bsl.py [--all] [--dry-run]

Default selection: files with CR outside CRLF pairs. Holds the `incremental_main`
scheduler lock while writing. Exit codes: 0 ok, 2 lock busy, 1 error.
"""
from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from config import settings  # noqa: E402
from incremental.state import IncrementalLoadingState  # noqa: E402

SCOPE = "artifact:base:bsl"
LOCK_NAME = "incremental_main"
LOCK_OWNER = "force-reparse-bsl"
LOCK_STALE_SECONDS = 60 * 60

logger = logging.getLogger("force_reparse_bsl")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--all", action="store_true", help="mark every BSL file, not only CR CR LF ones")
    parser.add_argument("--dry-run", action="store_true", help="report the selection, do not write")
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
    state = IncrementalLoadingState(Path(settings.incremental_loading_state_path), settings.project_name)
    data_root = Path(settings.code_directory).parent  # manifest rel_path is "code/..."

    if not state.try_acquire_lock(LOCK_NAME, LOCK_OWNER, LOCK_STALE_SECONDS):
        logger.error("scheduler lock '%s' is held by another owner; retry after the cycle ends", LOCK_NAME)
        state.close()
        return 2
    try:
        conn = state._connect()
        rel_paths = [r[0] for r in conn.execute(
            "SELECT rel_path FROM artifact_manifest WHERE project_name=? AND source_scope=?",
            (state.project_name, SCOPE),
        )]
        selected = []
        for rel in rel_paths:
            if args.all:
                selected.append(rel)
                continue
            try:
                # CR outside CRLF pairs: CR CR LF endings or a stray CR inside a line
                if b"\r" in (data_root / rel).read_bytes().replace(b"\r\n", b""):
                    selected.append(rel)
            except OSError:
                continue
        logger.info("BSL files in manifest: %d, selected for re-parse: %d", len(rel_paths), len(selected))
        for rel in selected[:5]:
            logger.info("  %s", rel)

        if args.dry_run or not selected:
            return 0
        conn.executemany(
            "UPDATE artifact_manifest SET size=-1, mtime_ns=0, content_hash='' "
            "WHERE project_name=? AND source_scope=? AND rel_path=?",
            [(state.project_name, SCOPE, rel) for rel in selected],
        )
        logger.info("marked %d files; they are re-parsed on the next incremental cycle", len(selected))
        return 0
    except Exception:
        logger.exception("force re-parse failed")
        return 1
    finally:
        state.release_lock(LOCK_NAME, LOCK_OWNER)
        state.close()


if __name__ == "__main__":
    sys.exit(main())
