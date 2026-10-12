"""Default locations of inputs and outputs (all relative to the repository checkout)."""

from pathlib import Path

ANALYSIS_DIR = Path(__file__).resolve().parents[1]
REPO_DIR = ANALYSIS_DIR.parent

OUT_DIR = ANALYSIS_DIR / "out"
LOGS_DIR = REPO_DIR / "data" / "logs"
SYNTH_LOGS_DIR = OUT_DIR / "synth_logs"
PHRASES_JSON = REPO_DIR / "web" / "public" / "data" / "phrases.json"
# Written by `npm run simulate` and `npm run ambiguity` in web/ (ARCHITECTURE §11).
OFFLINE_SIM_CSV = OUT_DIR / "offline_sim.csv"
AMBIGUITY_CSV = OUT_DIR / "ambiguity.csv"
