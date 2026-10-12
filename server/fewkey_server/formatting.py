"""Turn the client's lowercase word lists into the raw strings the language model scores.

The web client sends committed words and candidate words as plain lowercase strings
(ARCHITECTURE.md sections 8-9); how they are shown to the model is model-specific, so it lives here,
next to the model, where bench/benchmark.py can tune it. The scorer always places the model's
document token (BOS, or EOS for models without BOS such as Qwen) before the context string returned
here; see :meth:`fewkey_server.scorer.LMScorer.score_raw`.

Layout of one scored sequence for context words ``c1 .. cn`` and candidate ``w``::

    <doc> [prime] C1 c2 ... cn| w<boundary>        (n > 0: continuation is " w", with a leading space)
    <doc> [prime]|W<boundary>                      (n = 0: sentence-initial, capitalised, no space)

where ``|`` separates the context from the continuation, and ``<boundary>`` is the end-of-word
term added by the scorer (docs/research/llm-decoding.md section 3).

Variants (``FormatSpec``) differ in two independent choices, compared in server/BENCHMARK.md:

* **prime**: nothing after the document token, or a short priming line that tells a base model a
  single everyday sentence follows (MacKenzie and Soukoreff's phrases are short, lowercase,
  unpunctuated sentences).
* **cased**: standard English casing (sentence-initial word and the pronoun "I" capitalised) versus
  everything lowercase exactly as typed.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

PRIMING_TEXT = "Here is a short sentence in plain English:\n"


@dataclass(frozen=True)
class FormatSpec:
    name: str
    #: Text placed right after the document token, before the sentence ("" for none).
    prime: str
    #: Apply standard English casing (sentence-initial capital, pronoun "I").
    cased: bool


FORMATS: dict[str, FormatSpec] = {
    spec.name: spec
    for spec in (
        FormatSpec("doc-cap", prime="", cased=True),
        FormatSpec("doc-lower", prime="", cased=False),
        FormatSpec("prime-cap", prime=PRIMING_TEXT, cased=True),
        FormatSpec("prime-lower", prime=PRIMING_TEXT, cased=False),
    )
}


def get_format(name: str) -> FormatSpec:
    try:
        return FORMATS[name]
    except KeyError as exc:
        raise ValueError(f"unknown format {name!r}; choose one of {sorted(FORMATS)}") from exc


def _capitalize(word: str) -> str:
    return word[:1].upper() + word[1:]


def _case_word(word: str, sentence_initial: bool, cased: bool) -> str:
    if not cased:
        return word
    if sentence_initial or word == "i":
        return _capitalize(word)
    return word


def format_words(
    spec: FormatSpec, context: Sequence[str], candidates: Sequence[str]
) -> tuple[str, list[str]]:
    """Return ``(context_string, continuations)`` for :meth:`LMScorer.score_raw`.

    ``context`` holds the committed words of the current sentence (possibly empty) and
    ``candidates`` the words to score as the next word. Both are plain words without whitespace.
    """
    cased_context = [_case_word(w, i == 0, spec.cased) for i, w in enumerate(context)]
    if cased_context:
        context_string = spec.prime + " ".join(cased_context)
        continuations = [" " + _case_word(w, False, spec.cased) for w in candidates]
    else:
        context_string = spec.prime
        continuations = [_case_word(w, True, spec.cased) for w in candidates]
    return context_string, continuations
