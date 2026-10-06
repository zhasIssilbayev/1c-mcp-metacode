"""Full rebuild of BSL CALLS edges from stored file artifacts.

Use after a change in CallsitesResolver: incremental cycles re-resolve calls only for
changed files, so existing edges keep the old resolution until the files change.

Callsites and routine indexes are already persisted per BSL file in
`bsl_file_artifacts`, so no parsing is needed: resolve the whole corpus with the
current resolver and replace outgoing CALLS of every caller. Embeddings, metadata
and other graph parts are not touched.

Runs inside the metacode container:
    python tools/rebuild_bsl_calls.py [--dry-run]

Holds the `incremental_main` scheduler lock for the duration, so scheduled cycles
skip (`SKIP reason=lock_held`). Exit codes: 0 ok, 2 lock busy, 1 error.
"""
from __future__ import annotations

import argparse
import logging
import sys
import time
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from config import settings  # noqa: E402
from incremental.state import IncrementalLoadingState  # noqa: E402
from indexer.callsites_resolver import CallsitesResolver  # noqa: E402

LOCK_NAME = "incremental_main"
LOCK_OWNER = "rebuild-bsl-calls"
LOCK_STALE_SECONDS = 2 * 60 * 60

logger = logging.getLogger("rebuild_bsl_calls")


def _bsl_scopes(state: IncrementalLoadingState) -> list[str]:
    rows = state._connect().execute(
        "SELECT DISTINCT source_scope FROM bsl_file_artifacts WHERE project_name=?",
        (state.project_name,),
    ).fetchall()
    return sorted(r[0] for r in rows)


def _current_kind_counts(loader, project_name: str) -> Counter:
    rows = loader.execute_query_readonly(
        "MATCH (a:Routine {project_name: $p})-[r:CALLS]->() RETURN r.kind AS kind, count(*) AS n",
        {"p": project_name},
    )
    return Counter({(r.get("kind") or ""): r.get("n", 0) for r in rows})


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dry-run", action="store_true", help="resolve and report, do not write")
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
    project_name = settings.project_name
    state = IncrementalLoadingState(Path(settings.incremental_loading_state_path), project_name)

    if not state.try_acquire_lock(LOCK_NAME, LOCK_OWNER, LOCK_STALE_SECONDS):
        logger.error("scheduler lock '%s' is held by another owner; retry after the cycle ends", LOCK_NAME)
        state.close()
        return 2
    try:
        t0 = time.monotonic()
        scopes = _bsl_scopes(state)
        routines_indexes: list = []
        callsites: list = []
        for scope in scopes:
            arts = state.all_bsl_file_artifacts(scope)
            for art in arts:
                routines_indexes.extend(art["routines_index"])
                callsites.extend(art["callsites"])
            logger.info("scope %s: files=%d", scope, len(arts))
        state.heartbeat_lock(LOCK_NAME, LOCK_OWNER)

        call_rows, callers = CallsitesResolver().resolve_calls(routines_indexes, callsites, project_name)
        new_counts = Counter(r.get("kind") or "" for r in call_rows)
        state.heartbeat_lock(LOCK_NAME, LOCK_OWNER)

        from mcpsrv.neo4j_init import initialize_neo4j, get_loader

        if not initialize_neo4j():
            logger.error("Neo4j is not reachable")
            return 1
        loader = get_loader()
        old_counts = _current_kind_counts(loader, project_name)
        for kind in sorted(set(old_counts) | set(new_counts)):
            logger.info("CALLS kind=%-12s before=%7d after=%7d", kind, old_counts[kind], new_counts[kind])

        if args.dry_run:
            logger.info("dry run: nothing written (%.1fs)", time.monotonic() - t0)
            return 0

        class _Lease:
            def heartbeat(self) -> None:
                state.heartbeat_lock(LOCK_NAME, LOCK_OWNER)

        loader.load_bsl_calls(project_name, call_rows, callers, lease=_Lease())
        logger.info("rebuilt CALLS for %d callers in %.1fs", len(callers), time.monotonic() - t0)
        return 0
    except Exception:
        logger.exception("rebuild failed")
        return 1
    finally:
        state.release_lock(LOCK_NAME, LOCK_OWNER)
        state.close()


if __name__ == "__main__":
    sys.exit(main())
