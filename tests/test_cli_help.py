"""`timelog --help` is the command reference agents read (AGENTS.md points to it)."""
import argparse

import timelog


def _commands(parser, prefix=""):
    for action in parser._actions:
        if isinstance(action, argparse._SubParsersAction):
            for name, sub in action.choices.items():
                yield from _commands(sub, f"{prefix}{name} ")
    if prefix:
        yield prefix.strip(), parser


def test_every_command_has_help_with_an_example():
    names = []
    for name, p in _commands(timelog.build_parser()):
        names.append(name)
        text = p.format_help()
        if any(isinstance(a, argparse._SubParsersAction) for a in p._actions):
            continue  # a group such as `alias`: its commands carry the examples
        assert p.description, name
        assert "Examples:" in text and "timelog " in text.split("Examples:", 1)[1], name
        for a in p._actions:
            if not isinstance(a, argparse._HelpAction):
                assert a.help, f"{name}: {a.dest} has no help"
    assert {"add", "entries", "edit", "delete", "alias set", "alias list", "projects", "meetings", "week", "spp", "resolve"} <= set(names)


def test_top_level_help_names_conflicts():
    text = timelog.build_parser().format_help()
    assert "timelog spp" in text and "timelog resolve" in text and "<command> --help" in text
