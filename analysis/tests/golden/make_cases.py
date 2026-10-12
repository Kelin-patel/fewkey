"""Writes tests/golden/trial_cases.json: trial event logs for the TS-vs-Python metric check.

The cases are hand-written edge cases (the reviewer's mismatches A and B, window boundaries,
malformed fields), randomised event streams with malformed fields mixed in, and a sample of
synthetic trials. `ts_golden.ts` runs the app's `analyzeTrial` on them; tests/test_metrics.py checks
that `compute_trial_metrics` gives the same numbers.

    uv run python tests/golden/make_cases.py
    cd ../web && npx tsx ../analysis/tests/golden/ts_golden.ts
"""

import json
import random
import tempfile
from dataclasses import replace
from pathlib import Path

from fewkey_analysis.design import LAYOUTS, Keymap
from fewkey_analysis.synth import SynthConfig, generate_study

HERE = Path(__file__).resolve().parent
ACD3 = list(LAYOUTS["acd-3"])  # the = [2,1,0], cat = [0,0,2], no = in = on = [1,1]


def ev(t: float, type_: str, **data) -> dict:
    return {"t": t, "type": type_, **data}


def select(t: float, role: str, index: int | None = None, repeat: bool = False) -> dict:
    target = f"letter-{index}" if role == "letter" else f"ctl-{role}"
    data = {"ev": "select", "id": target, "role": role, "repeat": repeat}
    if index is not None:
        data["index"] = index
    return ev(t, "dwell", **data)


def decode(t: float, word_index, keys, top, latency=2.0, fallback=False) -> dict:
    return ev(t, "decode", wordIndex=word_index, keys=keys, n=len(top), top=top[:5], stem=None,
              latencyMs=latency, cached=False, fallback=fallback)  # fmt: skip


START = ev(0, "trial_start", trial={"index": 0, "phrase": "", "practice": False})
END = ev(99_999, "trial_end", trial={"index": 0, "phrase": "", "practice": False}, metrics={})


def hand_cases() -> list[dict]:
    the_cat = [
        START,
        select(1000, "letter", 2), ev(1000, "key", group=2, wordIndex=0, keyIndex=0), decode(1001, 0, [2], ["s"]),
        select(2000, "letter", 1), ev(2000, "key", group=1, wordIndex=0, keyIndex=1), decode(2001, 0, [2, 1], ["th"]),
        select(3000, "letter", 0), ev(3000, "key", group=0, wordIndex=0, keyIndex=2), decode(3001, 0, [2, 1, 0], ["the", "rid"]),
        select(4000, "accept"), ev(4000, "accept", word="the", rank=0, keys=[2, 1, 0], top=["the", "rid"]),
        select(5000, "letter", 0), ev(5000, "key", group=0, wordIndex=1, keyIndex=0), decode(5001, 1, [0], ["a"], 40.0, True),
        select(6000, "letter", 0), ev(6000, "key", group=0, wordIndex=1, keyIndex=1), decode(6001, 1, [0, 0], ["be"]),
        select(7000, "letter", 2), ev(7000, "key", group=2, wordIndex=1, keyIndex=2), decode(7001, 1, [0, 0, 2], ["bat", "cat"], 7.5),
        select(8000, "next"), ev(8000, "next", sel=1, n=2),
        select(9000, "done"), ev(9000, "accept", word="cat", rank=1, keys=[0, 0, 2], top=["bat", "cat"]),
        ev(9000, "done", text="the cat"),
    ]  # fmt: skip
    controls_only = [START, select(500, "next"), ev(500, "noop", action="next", reason="no-keys"),
                     select(1500, "done"), ev(1500, "done", text="")]  # fmt: skip
    tracking_tail = [
        START,
        ev(100, "p", x=1, y=1, v=1, rx=1, ry=1), select(150, "letter", 1),
        ev(200, "p", x=1, y=1, v=0, rx=1, ry=1), ev(300, "p", x=1, y=1, v=1, rx=1, ry=1),
        ev(400, "p", x=1, y=1, v=0, rx=1, ry=1),
        ev(450, "dwell", ev="enter", id="ctl-next", role="next"),
        ev(475, "noop", action="next", reason="no-keys"),
        ev(900, "trial_end", trial={"index": 0, "phrase": "", "practice": False}, metrics={}),
        ev(950, "p", x=1, y=1, v=1, rx=1, ry=1),
    ]  # fmt: skip
    outside_window = [
        ev(-500, "drift", dx=3, dy=-2, distDeg=0.1, applied=False),
        ev(-400, "dwell", ev="select", id="start", role="ui", repeat=False),
        *the_cat,
        END,
        ev(100_000, "tlx", rtlx=40),
        ev(100_001, "trial_start", trial={"index": 1, "phrase": "", "practice": False}),
        select(100_500, "letter", 0),
    ]
    uncommit_no_done = [
        START,
        select(1000, "letter", 1), ev(1000, "key", group=1, wordIndex=0, keyIndex=0), decode(1001, 0, [1], ["i", "o"]),
        select(2000, "letter", 1, repeat=True), ev(2000, "key", group=1, wordIndex=0, keyIndex=1), decode(2001, 0, [1, 1], ["in", "on", "no"]),
        select(3000, "accept"), ev(3000, "accept", word="in", rank=0, keys=[1, 1], top=["in", "on", "no"]),
        select(4000, "delete"), ev(4000, "delete", mode="uncommit", word="in"), decode(4001, 0, [1, 1], ["in", "on", "no"]),
        select(5000, "next"), ev(5000, "next", sel=1, n=3),
        select(6000, "next", repeat=True), ev(6000, "next", sel=2, n=3),
        select(7000, "accept"), ev(7000, "accept", word="no", rank=2, keys=[1, 1], top=["in", "on", "no"]),
        ev(7100, "dwell", ev="exit", id="ctl-accept", role="accept", progress=0.62),
        ev(7200, "dwell", ev="exit", id="ctl-accept", role="accept", progress=0.5),
        ev(7300, "dwell", ev="exit", id="ctl-accept", role="accept", progress=0.499),
    ]  # fmt: skip
    beyond = [
        START,
        select(1000, "letter", 1), ev(1000, "key", group=1, wordIndex=0, keyIndex=0),
        select(2000, "letter", 1), ev(2000, "key", group=1, wordIndex=0, keyIndex=1),
        select(3000, "letter", 1), ev(3000, "key", group=1, wordIndex=0, keyIndex=2),
        select(4000, "letter", 0), ev(4000, "key", group=0, wordIndex=3, keyIndex=0),
        select(5000, "letter", 0), ev(5000, "key", group=0, wordIndex=1, keyIndex=0),
    ]  # fmt: skip
    malformed = [
        START,
        select(1000, "letter", 1), ev(1000, "key", group=True, wordIndex=0, keyIndex=0),
        select(2000, "letter", 1), ev(2000, "key", group=1, wordIndex="0", keyIndex=0),
        select(2500, "letter", 1), ev(2500, "key", group=1, wordIndex=0.5, keyIndex=0),
        select(2600, "letter", 1), ev(2600, "key", group=1, wordIndex=-1, keyIndex=0),
        ev(2700, "decode", wordIndex=0, keys=[True, 1], n=1, top=["no"], stem=None, latencyMs="5", cached=False, fallback=1),
        ev(2800, "decode", wordIndex=0, keys=[1, 1], n=1, top=["no"], stem=None, latencyMs=3, cached=False, fallback=True),
        ev(2900, "dwell", ev="exit", id="letter-1", role="letter", progress=None),
        ev(3000, "p", x=1, y=1, v=False, rx=1, ry=1),
        ev(3100, "p", x=1, y=1, v=0, rx=1, ry=1),
        ev(3200, "accept", word="no", rank="0", keys=[1, 1], top=["no"]),
        ev(3300, "done", text=None),
    ]  # fmt: skip
    # JS `code[-1]` and `code[0.5]` are undefined, and so is a missing group: `undefined !== undefined`
    # is false, so the app does not count these as key errors (the index 5 one is beyond the word).
    key_quirk = [
        START,
        ev(100, "key", wordIndex=0, keyIndex=-1),
        ev(200, "key", wordIndex=0, keyIndex=0.5, group=None),
        ev(300, "key", wordIndex=0, keyIndex=-1, group=1),
        ev(400, "key", wordIndex=0, keyIndex=5),
    ]
    no_start = [e for e in the_cat if e["type"] != "trial_start"]
    return [
        {"name": "the cat, Next and Done", "phrase": "the cat", "groups": ACD3, "events": the_cat},
        {"name": "A: no letter selections", "phrase": "no", "groups": ACD3, "events": controls_only},
        {"name": "B: tracking tail ends at the last event before trial_end", "phrase": "no", "groups": ACD3,
         "events": tracking_tail},  # fmt: skip
        {"name": "window: events outside trial_start..trial_end", "phrase": "the cat", "groups": ACD3,
         "events": outside_window},  # fmt: skip
        {"name": "window: no trial_start", "phrase": "the cat", "groups": ACD3, "events": no_start},
        {"name": "un-commit replay without done", "phrase": "no", "groups": ACD3, "events": uncommit_no_done},
        {"name": "keys beyond the word and the phrase", "phrase": "no", "groups": ACD3, "events": beyond},
        {"name": "untypable word", "phrase": "don't stop", "groups": ACD3, "events": beyond},
        {"name": "malformed fields", "phrase": "no", "groups": ACD3, "events": malformed},
        {"name": "key without a group at an undefined index", "phrase": "no", "groups": ACD3, "events": key_quirk},
        {"name": "empty", "phrase": "  The  Cat ", "groups": ACD3, "events": []},
    ]


# Values of the wrong type or range that a field may take in a randomised case.
ODD_VALUES = [None, True, False, "1", 1.5, -1, 0, -0.0, 1e9, [], {}, 2.0]
FUZZ_PHRASES = ["the cat", "no", "hello world", "a", "  The  Cat ", "don't stop", "", "fox\tin  the\nworld"]
FUZZ_WORDS = ["the", "cat", "no", "on", "in", "a", "hello", "world", "fox"]


def fuzz_case(r: random.Random) -> dict:
    """A random trial log: plausible events of every kind, with fields sometimes of the wrong type."""

    def odd(value, p=0.12):
        return r.choice(ODD_VALUES) if r.random() < p else value

    groups = list(LAYOUTS[r.choice(sorted(LAYOUTS))])
    phrase = r.choice(FUZZ_PHRASES)
    words = phrase.lower().split()
    codes = [Keymap(groups).code(w) if w.isalpha() else [] for w in words]
    t, events = round(r.uniform(0, 1000), 1), []
    for _ in range(r.randint(0, 40)):
        t = round(t + r.choice([0, r.uniform(0, 400)]), 1)
        kind = r.choices(["trial_start", "trial_end", "dwell", "key", "next", "accept", "delete", "noop", "decode",
                          "done", "p"], weights=[1, 1, 12, 8, 2, 3, 3, 1, 6, 1, 12])[0]  # fmt: skip
        wi = r.randint(-1, len(words))
        code = codes[wi] if 0 <= wi < len(words) else []
        e = {"t": t, "type": kind}
        if kind == "dwell":
            e |= {"ev": odd(r.choice(["select", "exit", "enter"])), "id": "k",
                  "role": odd(r.choice(["letter", "accept", "next", "delete", "done", "ui"])),
                  "progress": odd(r.choice([r.random(), 0.5, 0.0])), "repeat": odd(r.random() < 0.3)}  # fmt: skip
        elif kind == "key":
            ki = r.randint(-1, len(code) + 1)
            group = code[ki] if 0 <= ki < len(code) and r.random() < 0.6 else r.randint(-1, len(groups))
            e |= {"group": odd(group), "wordIndex": odd(wi), "keyIndex": odd(ki)}
        elif kind == "accept":
            e |= {"word": odd(r.choice(words + FUZZ_WORDS)), "rank": odd(r.randint(0, 3))}
        elif kind == "delete":
            e |= {"mode": odd(r.choice(["key", "uncommit"]))}
        elif kind == "decode":
            keys = code[: r.randint(0, len(code))] if r.random() < 0.3 else list(code)
            top = r.sample(FUZZ_WORDS, r.randint(0, 3))
            if 0 <= wi < len(words) and r.random() < 0.6:
                top.insert(r.randint(0, len(top)), words[wi])
            e |= {"wordIndex": odd(wi), "keys": odd(keys), "top": odd(top),
                  "latencyMs": odd(round(r.uniform(0, 80), 1)), "fallback": odd(r.random() < 0.1)}  # fmt: skip
        elif kind == "done":
            e |= {"text": odd(r.choice([" ", "  ", "\t"]).join(r.sample(FUZZ_WORDS + words, r.randint(0, 3))))}
        elif kind == "p":
            e |= {"x": 1, "y": 1, "v": r.choice([0, 1, 1, False, True, "0", 0.0, None]), "rx": 1, "ry": 1}
        events.append(e)
    return {"phrase": phrase, "groups": groups, "events": events}


def fuzz_cases(n: int = 200, seed: int = 518) -> list[dict]:
    r = random.Random(seed)
    return [{"name": f"random {i}", **fuzz_case(r)} for i in range(n)]


def synthetic_cases() -> list[dict]:
    """One synthetic test trial per channel and key count."""
    cases = []
    with tempfile.TemporaryDirectory() as tmp:
        generate_study(Path(tmp), replace(SynthConfig(), participants=2, pointer_hz=3.0, seed=7))
        files = sorted(Path(tmp).rglob("*_trial_*.json"))
        seen: set[tuple] = set()
        for f in files:
            payload = json.loads(f.read_text(encoding="utf-8"))["payload"]
            cond = payload["condition"]
            slot = (cond["channel"], cond["keys"])
            if payload["trial"]["practice"] or slot in seen:
                continue
            seen.add(slot)
            cases.append(
                {
                    "name": f"synthetic {f.stem}",
                    "phrase": payload["trial"]["phrase"],
                    "groups": list(LAYOUTS[cond["layoutId"]]),
                    "events": payload["events"],
                    "logged": payload["metrics"],
                }
            )
    return cases


def main() -> None:
    cases = hand_cases() + fuzz_cases() + synthetic_cases()
    (HERE / "trial_cases.json").write_text(json.dumps(cases, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {len(cases)} cases to {HERE / 'trial_cases.json'}")


if __name__ == "__main__":
    main()
