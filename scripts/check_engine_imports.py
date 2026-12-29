#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Moni Visual Pro
"""Static integrity check of the CorridorKey engine folder (needs only the standard library).

Walks every Python file of the engine and verifies that each *first-party* import
(corridorkey.*, the vendored moge.*, and relative imports) points at a file that exists
and defines the imported names. It finds "No module named ..." crashes before a render
starts instead of halfway through loading the model.

    python check_engine_imports.py <engine folder>   ->  JSON on stdout, exit code 0
"""
import ast
import json
import os
import sys

# Package roots as the engine puts them on sys.path.
ROOTS = ["", os.path.join("third_party", "MoGe")]
SCAN = ["infer.py", "run_interactive.py", "corridorkey", os.path.join("third_party", "MoGe", "moge")]


def module_file(base, parts):
    """Resolve dotted parts under base to a .py file or package __init__.py."""
    p = os.path.join(base, *parts)
    if os.path.isfile(p + ".py"):
        return p + ".py"
    if os.path.isfile(os.path.join(p, "__init__.py")):
        return os.path.join(p, "__init__.py")
    if os.path.isdir(p):
        return p  # namespace package
    return None


def top_level_names(path):
    """Names a module defines or re-exports at top level (None means 'cannot tell')."""
    if os.path.isdir(path):
        return None
    try:
        tree = ast.parse(open(path, encoding="utf-8").read())
    except (SyntaxError, UnicodeDecodeError):
        return None
    names = set()
    star = False
    for node in tree.body:
        for n in ast.walk(node) if isinstance(node, (ast.If, ast.Try)) else [node]:
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                names.add(n.name)
            elif isinstance(n, ast.Assign):
                for t in n.targets:
                    for x in ast.walk(t):
                        if isinstance(x, ast.Name):
                            names.add(x.id)
            elif isinstance(n, (ast.AnnAssign, ast.AugAssign)) and isinstance(n.target, ast.Name):
                names.add(n.target.id)
            elif isinstance(n, ast.Import):
                for a in n.names:
                    names.add((a.asname or a.name).split(".")[0])
            elif isinstance(n, ast.ImportFrom):
                for a in n.names:
                    if a.name == "*":
                        star = True
                    names.add(a.asname or a.name)
    return None if star else names


def guarded_lines(tree):
    """Line numbers inside try blocks that catch ImportError (optional imports)."""
    lines = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Try):
            catches = False
            for h in node.handlers:
                t = h.type
                names = [t] if t is not None and not isinstance(t, ast.Tuple) else (list(t.elts) if t is not None else [None])
                for x in names:
                    if x is None or (isinstance(x, ast.Name) and x.id in ("ImportError", "ModuleNotFoundError", "Exception")):
                        catches = True
            if catches:
                for b in node.body:
                    lines.update(range(b.lineno, (b.end_lineno or b.lineno) + 1))
    return lines


def pyfiles(engine, entry):
    p = os.path.join(engine, entry)
    if os.path.isfile(p):
        yield p
    for d, _, fs in os.walk(p):
        for f in fs:
            if f.endswith(".py"):
                yield os.path.join(d, f)


def check(engine):
    problems = []
    first_party = set()
    for r in ROOTS:
        base = os.path.join(engine, r)
        if os.path.isdir(base):
            for e in os.listdir(base):
                if os.path.isdir(os.path.join(base, e)) and os.path.isfile(os.path.join(base, e, "__init__.py")):
                    first_party.add(e)
    first_party.discard("third_party")

    def rel(path):
        return os.path.relpath(path, engine).replace(os.sep, "/")

    seen = set()
    for entry in SCAN:
        for path in pyfiles(engine, entry):
            try:
                tree = ast.parse(open(path, encoding="utf-8").read())
            except (SyntaxError, UnicodeDecodeError) as e:
                problems.append({"file": rel(path), "line": 0, "kind": "syntax", "detail": str(e)})
                continue
            skip = guarded_lines(tree)
            pkg_parts = os.path.relpath(os.path.dirname(path), engine).split(os.sep)
            if pkg_parts[:2] == ["third_party", "MoGe"]:
                pkg_parts = pkg_parts[2:]
            for node in ast.walk(tree):
                if isinstance(node, (ast.Import, ast.ImportFrom)) and node.lineno in skip:
                    continue
                targets = []  # (base dir, dotted parts, imported names or None)
                if isinstance(node, ast.ImportFrom):
                    names = [a.name for a in node.names]
                    if node.level:
                        up = pkg_parts[: len(pkg_parts) - (node.level - 1)] if node.level > 1 else pkg_parts
                        parts = list(up) + (node.module.split(".") if node.module else [])
                        root = ROOTS[1] if rel(path).startswith("third_party/MoGe") else ROOTS[0]
                        targets.append((os.path.join(engine, root), parts, names))
                    elif node.module and node.module.split(".")[0] in first_party:
                        for r in ROOTS:
                            if os.path.isdir(os.path.join(engine, r, node.module.split(".")[0])):
                                targets.append((os.path.join(engine, r), node.module.split("."), names))
                                break
                elif isinstance(node, ast.Import):
                    for a in node.names:
                        if a.name.split(".")[0] in first_party:
                            for r in ROOTS:
                                if os.path.isdir(os.path.join(engine, r, a.name.split(".")[0])):
                                    targets.append((os.path.join(engine, r), a.name.split("."), None))
                                    break
                for base, parts, names in targets:
                    f = module_file(base, parts)
                    key = (rel(path), node.lineno, tuple(parts))
                    if key in seen:
                        continue
                    seen.add(key)
                    if f is None:
                        missing = rel(os.path.join(base, *parts)) + ".py"
                        problems.append({"file": rel(path), "line": node.lineno, "kind": "missing_module",
                                         "module": ".".join(parts), "expected": missing})
                        continue
                    if names:
                        defined = top_level_names(f)
                        for n in names:
                            if n == "*" or defined is None or n in defined:
                                continue
                            if module_file(base, parts + [n]):  # a submodule import
                                continue
                            problems.append({"file": rel(path), "line": node.lineno, "kind": "missing_name",
                                             "module": ".".join(parts), "name": n, "expected": rel(f)})
    return problems


def main():
    if len(sys.argv) != 2 or not os.path.isdir(sys.argv[1]):
        print(json.dumps({"ok": False, "error": "engine folder not found", "problems": []}))
        return 0
    problems = check(os.path.abspath(sys.argv[1]))
    missing_files = sorted({p["expected"] for p in problems if p["kind"] == "missing_module"})
    print(json.dumps({"ok": not problems, "problems": problems, "missingFiles": missing_files}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
