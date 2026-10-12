"""Command line: `uv run python -m fewkey_analysis <command>` (or `uv run fewkey-analysis`).

    synth     write synthetic participants in the server's log format
    report    load logs -> cross-check -> exclusions -> stats -> entry-rate model -> plots -> report.md
              (--include paused decoder_fallback: robustness run with those exclusion rules waived)
    pointing  theoretical WPM vs pointing error per K and decoder (the sweet spot)
    offline   summarise offline_sim.csv and ambiguity.csv
"""

import argparse
import sys
from dataclasses import replace
from pathlib import Path

from . import paths


def _common(p: argparse.ArgumentParser, out_default: Path) -> None:
    p.add_argument("--out", type=Path, default=out_default, help=f"output directory (default {out_default})")
    p.add_argument("--offline", type=Path, default=paths.OFFLINE_SIM_CSV, help="offline_sim.csv from `npm run simulate`")
    p.add_argument("--ambiguity", type=Path, default=paths.AMBIGUITY_CSV, help="ambiguity.csv from `npm run ambiguity`")
    p.add_argument("--phrases", type=Path, default=paths.PHRASES_JSON, help="web/public/data/phrases.json")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="fewkey_analysis", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)

    s = sub.add_parser("synth", help="write synthetic participants")
    s.add_argument("--out", type=Path, default=paths.SYNTH_LOGS_DIR, help=f"log directory (default {paths.SYNTH_LOGS_DIR})")
    s.add_argument("--participants", type=int, default=12)
    s.add_argument("--sessions", type=int, default=2)
    s.add_argument("--seed", type=int, default=518)
    s.add_argument("--pointer-hz", type=float, default=5.0, help="pointer samples per second (the app logs ~30)")
    s.add_argument("--no-truncate", action="store_true", help="keep the last participant's final session complete")
    s.add_argument("--overwrite", action="store_true", help="replace an earlier synthetic set in --out")
    s.add_argument("--offline", type=Path, default=paths.OFFLINE_SIM_CSV)
    s.add_argument("--phrases", type=Path, default=paths.PHRASES_JSON)

    from .load import WAIVABLE_REASONS

    r = sub.add_parser("report", help="analyse a log directory")
    r.add_argument("--logs", type=Path, default=paths.LOGS_DIR, help=f"log directory (default {paths.LOGS_DIR})")
    r.add_argument(
        "--include",
        nargs="+",
        action="extend",
        default=[],
        choices=WAIVABLE_REASONS,
        metavar="REASON",
        help="robustness analysis: analyse the trials excluded by these rules instead of excluding them "
        f"({' / '.join(WAIVABLE_REASONS)}; repeatable). Use a separate --out: the pre-registered analysis "
        "applies every rule (STUDY_PROTOCOL §7)",
    )
    _common(r, paths.OUT_DIR)

    _common(sub.add_parser("pointing", help="theoretical sweet spot"), paths.OUT_DIR)
    _common(sub.add_parser("offline", help="offline decoder summary"), paths.OUT_DIR)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.command == "synth":
        from .synth import SynthConfig, generate_study

        cfg = replace(
            SynthConfig(),
            participants=args.participants,
            sessions=args.sessions,
            seed=args.seed,
            pointer_hz=args.pointer_hz,
            truncate_last_session=not args.no_truncate,
            offline_sim_csv=args.offline,
            phrases_json=args.phrases,
        )
        truth = generate_study(args.out, cfg, overwrite=args.overwrite)
        print(f"wrote {truth['participant'].nunique()} synthetic participants to {args.out}")
        return 0

    from .report import write_offline, write_pointing, write_report

    if args.command == "report":
        include = tuple(args.include)
        path = write_report(args.logs, args.out, args.offline, args.ambiguity, args.phrases, include=include)
    elif args.command == "pointing":
        path = write_pointing(args.out, args.offline, args.ambiguity, args.phrases)
    else:
        path = write_offline(args.out, args.offline, args.ambiguity)
    print(f"wrote {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
