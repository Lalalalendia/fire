#!/usr/bin/env python3
"""Check file size, Cargo boundaries and committed SQLx migration history."""

import argparse
import re
import subprocess
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCES = {
    ".rs", ".py", ".sh", ".sql", ".html", ".css", ".js", ".cjs", ".mjs",
    ".ts", ".tsx", ".jsx", ".toml", ".yml", ".yaml",
}
LOCAL_DEPENDENCIES = {"fire-core": set(), "fire-web": {"fire-core"}}
CORE_INFRASTRUCTURE = {"axum", "sqlx", "tokio", "reqwest"}
MIGRATIONS = "crates/fire-web/migrations"
MIGRATION_NAME = re.compile(r"([0-9]+)_[a-z0-9_]+\.sql")


def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args])


def budget(label, count, warning, limit, errors):
    if count > limit:
        errors.append(f"{label}: {count} exceeds {limit}")
    elif count > warning:
        print(f"WARN: {label}: {count} (target {warning})", file=sys.stderr)


def check_files(root, errors):
    paths = git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    for path in sorted(set(paths.decode("utf-8").split("\0"))):
        relative = Path(path)
        if relative.suffix not in SOURCES:
            continue
        source = root / relative
        if source.is_symlink():
            errors.append(f"source is a symlink: {path}")
            continue
        if not source.is_file():
            continue
        test = (
            "tests" in relative.parts
            or ".test." in relative.name
            or relative.name.startswith("test_")
        )
        warning, limit = (800, 1000) if test else (400, 600)
        budget(f"{path} lines", len(source.read_text(encoding="utf-8").splitlines()),
               warning, limit, errors)


def dependencies(manifest, inherited):
    for scope in (manifest, *manifest.get("target", {}).values()):
        for section in ("dependencies", "dev-dependencies", "build-dependencies"):
            for alias, spec in scope.get(section, {}).items():
                workspace = isinstance(spec, dict) and spec.get("workspace")
                if workspace:
                    spec = inherited[alias]
                fields = spec if isinstance(spec, dict) else {}
                yield fields.get("package", alias), fields.get("path"), workspace


def check_workspace(root, errors):
    workspace = tomllib.loads((root / "Cargo.toml").read_text(encoding="utf-8"))["workspace"]
    members = workspace["members"]
    expected = {f"crates/{name}" for name in LOCAL_DEPENDENCIES}
    actual = {p.parent.relative_to(root).as_posix() for p in (root / "crates").glob("*/Cargo.toml")}
    if set(members) != expected or actual != expected:
        errors.append(f"register all workspace crates and their allowed edges: {sorted(actual)}")
        return
    for name in ("src", "services", "repositories"):
        if (root / name).exists():
            errors.append(f"{name}/ at the root bypasses workspace boundaries")
    for member in sorted(expected):
        directory = root / member
        name = directory.name
        manifest = tomllib.loads((directory / "Cargo.toml").read_text(encoding="utf-8"))
        if manifest["package"]["name"] != name:
            errors.append(f"{member}: expected package name {name}")
        packages = set()
        for package, path, inherited in dependencies(manifest, workspace.get("dependencies", {})):
            packages.add(package)
            if path is not None or package in LOCAL_DEPENDENCIES:
                location = ((root if inherited else directory) / path).resolve() if path else None
                if package not in LOCAL_DEPENDENCIES[name] or location != root / "crates" / package:
                    errors.append(f"{name}: disallowed local dependency {package} ({path})")
            if name == "fire-core" and package in CORE_INFRASTRUCTURE:
                errors.append(f"{name}: infrastructure dependency {package}")
        budget(f"{name} direct Cargo dependencies", len(packages), 15, 20, errors)


def check_migrations(root, base, errors):
    directory = root / MIGRATIONS
    versions, payloads = set(), set()
    files = sorted(directory.glob("*.sql"))
    if not files:
        errors.append(f"missing SQLx migrations in {MIGRATIONS}")
    for file in files:
        match = MIGRATION_NAME.fullmatch(file.name)
        if not match or file.is_symlink() or not file.is_file():
            errors.append(f"invalid SQLx migration: {file.name}")
            continue
        version = int(match[1])
        payload = file.read_bytes()
        if version in versions or payload in payloads or not payload.strip():
            errors.append(f"duplicate SQLx version or duplicate/empty migration: {file.name}")
        versions.add(version)
        payloads.add(payload)
    if base:
        changed = git(root, "diff", "--no-renames", "--name-only", "-z",
                      "--diff-filter=DMRTUXB", base, "--", MIGRATIONS)
        for path in changed.decode("utf-8").split("\0"):
            if path.endswith(".sql"):
                errors.append(f"published SQLx migration changed: {path}; add a new version")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-ref", help="PR base or previous main to freeze SQLx history against")
    args = parser.parse_args()
    errors = []
    try:
        check_files(ROOT, errors)
        check_workspace(ROOT, errors)
        check_migrations(ROOT, args.base_ref, errors)
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        errors.append(str(error))
    for error in errors:
        print(f"FAIL: {error}", file=sys.stderr)
    if errors:
        return 1
    print("Repository layout, growth limits and SQLx history: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
