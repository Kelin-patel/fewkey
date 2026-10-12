from __future__ import annotations

import pytest

from fewkey_server.formatting import FORMATS, PRIMING_TEXT, format_words, get_format


def test_default_variant_follows_architecture_section_9():
    spec = get_format("doc-cap")
    assert format_words(spec, [], ["water", "i"]) == ("", ["Water", "I"])
    assert format_words(spec, ["my", "watch", "fell", "in", "the"], ["water"]) == (
        "My watch fell in the",
        [" water"],
    )


def test_pronoun_i_is_capitalised_only_in_cased_variants():
    ctx = ["can", "i", "see", "it"]
    assert format_words(get_format("doc-cap"), ctx, ["i", "is"]) == ("Can I see it", [" I", " is"])
    assert format_words(get_format("doc-lower"), ctx, ["i", "is"]) == ("can i see it", [" i", " is"])


def test_lowercase_variant_keeps_text_as_typed():
    spec = get_format("doc-lower")
    assert format_words(spec, [], ["water"]) == ("", ["water"])
    assert format_words(spec, ["the"], ["water"]) == ("the", [" water"])


@pytest.mark.parametrize("name", ["prime-cap", "prime-lower"])
def test_priming_prefix_precedes_the_sentence(name):
    spec = get_format(name)
    first = "Water" if spec.cased else "water"
    assert format_words(spec, [], ["water"]) == (PRIMING_TEXT, [first])
    context, conts = format_words(spec, ["the", "cat"], ["sat"])
    assert context == PRIMING_TEXT + ("The cat" if spec.cased else "the cat")
    assert conts == [" sat"]
    assert PRIMING_TEXT.endswith("\n")  # sentence-initial candidates need no leading space


def test_variant_registry():
    assert set(FORMATS) == {"doc-cap", "doc-lower", "prime-cap", "prime-lower"}
    with pytest.raises(ValueError):
        get_format("nope")
