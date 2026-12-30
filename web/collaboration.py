"""Community build hooks. No external collaboration provider is loaded."""
from contextlib import nullcontext

PREFACE = LEGACY_PREFACE = ""


def identity(kind, sid):
    return kind, sid


def reserve(key):
    return nullcontext()


def load(key):
    return {"remaining": 0}


def annotate(page, kind, sid):
    pass


def fork_members(parent, child):
    pass


def cli_flags(kind, token):
    return []


def handle(data):
    raise ValueError("Collaboration is unavailable in this build.")
