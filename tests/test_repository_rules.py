import contextlib
import io
import re
import subprocess
import tempfile
import tomllib
import unittest
from pathlib import Path

from tools.check_repository import MIGRATIONS, check_files, check_migrations, check_workspace


class RepositoryRuleTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def git(self, *args):
        subprocess.run(["git", "-C", str(self.root), *args], check=True, capture_output=True)

    def test_strict_line_limits_include_new_files(self):
        self.git("init", "--quiet")
        self.write("src.rs", "// line\n" * 600)
        self.write("tests/fixture.rs", "// line\n" * 1000)
        errors = []
        with contextlib.redirect_stderr(io.StringIO()) as warnings:
            check_files(self.root, errors)
        self.assertEqual(errors, [])
        self.assertIn("src.rs lines: 600", warnings.getvalue())

        self.write("src.rs", "// line\n" * 601)
        self.write("tests/fixture.rs", "// line\n" * 1001)
        check_files(self.root, errors)
        self.assertEqual(errors, [
            "src.rs lines: 601 exceeds 600",
            "tests/fixture.rs lines: 1001 exceeds 1000",
        ])

    def test_renamed_infrastructure_and_reverse_dependencies_are_rejected(self):
        self.write("Cargo.toml", """
[workspace]
members = ["crates/fire-core", "crates/fire-web"]
[workspace.dependencies]
database = { package = "sqlx", version = "0.8" }
""")
        self.write("crates/fire-core/Cargo.toml", """
[package]
name = "fire-core"
[target.'cfg(unix)'.dev-dependencies]
database.workspace = true
web = { package = "fire-web", path = "../fire-web" }
""")
        self.write("crates/fire-web/Cargo.toml", '[package]\nname = "fire-web"\n')
        errors = []
        check_workspace(self.root, errors)
        self.assertIn("fire-core: infrastructure dependency sqlx", errors)
        self.assertIn("fire-core: disallowed local dependency fire-web (../fire-web)", errors)

    def test_migrations_are_additive_and_have_unique_versions(self):
        self.git("init", "--quiet")
        first = f"{MIGRATIONS}/0001_first.sql"
        self.write(first, "SELECT 1;\n")
        self.git("add", ".")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.com",
                 "commit", "-qm", "base")
        self.write(f"{MIGRATIONS}/0002_next.sql", "SELECT 2;\n")
        errors = []
        check_migrations(self.root, "HEAD", errors)
        self.assertEqual(errors, [])

        self.write(first, "SELECT 3;\n")
        self.write(f"{MIGRATIONS}/02_duplicate.sql", "SELECT 4;\n")
        check_migrations(self.root, "HEAD", errors)
        self.assertIn(f"published SQLx migration changed: {first}; add a new version", errors)
        self.assertIn("duplicate SQLx version or duplicate/empty migration: 02_duplicate.sql", errors)


def check_rust_config(root):
    """Match the actual build image and inherited manifest policy to the pin."""
    pin = tomllib.loads((root / "rust-toolchain.toml").read_text())["toolchain"]["channel"]
    workspace = tomllib.loads((root / "Cargo.toml").read_text())["workspace"]
    package = workspace["package"]
    errors = []
    if not isinstance(pin, str) or not re.fullmatch(r"1\.\d+\.\d+", pin):
        errors.append("Rust compiler must be an exact release")
    if workspace.get("resolver") != "3":
        errors.append("Cargo resolver must be 3")
    if package.get("edition") != "2024":
        errors.append("Workspace edition must be 2024")
    if package.get("rust-version") != pin:
        errors.append("Workspace rust-version must match the compiler pin")
    for member in workspace["members"]:
        manifest = tomllib.loads((root / member / "Cargo.toml").read_text())["package"]
        for field in ("edition", "rust-version"):
            if manifest.get(field) != {"workspace": True}:
                errors.append(f"{member}: inherit {field} from workspace")
    docker = (root / "Dockerfile").read_text()
    builders = re.findall(r"^FROM\s+rust:([^\s]+)\s+AS\s+build\s*$", docker, re.M | re.I)
    if builders != [f"{pin}-bookworm"]:
        errors.append("Docker Rust build image must match the exact compiler pin")
    return errors


class RustConfigTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def test_accepted_repository_rust_config(self):
        self.assertEqual(check_rust_config(Path(__file__).resolve().parents[1]), [])

    def test_rust_config_detects_version_edition_and_resolver_drift(self):
        self.write("rust-toolchain.toml", '[toolchain]\nchannel = "1.100.1"\n')
        workspace = (
            '[workspace]\nmembers = ["crates/fixture"]\nresolver = "3"\n'
            '[workspace.package]\nedition = "2024"\nrust-version = "1.100.1"\n'
        )
        self.write("Cargo.toml", workspace)
        member = '[package]\nedition.workspace = true\nrust-version.workspace = true\n'
        self.write("crates/fixture/Cargo.toml", member)
        self.write("Dockerfile", "FROM rust:1.100.1-bookworm AS build\n")
        self.assertEqual(check_rust_config(self.root), [])
        self.write("Cargo.toml", workspace.replace('resolver = "3"', 'resolver = "2"'))
        self.write("crates/fixture/Cargo.toml", member.replace(
            "edition.workspace = true", 'edition = "2021"'
        ))
        self.write("Dockerfile", "FROM rust:1.99.0-bookworm AS build\n")
        self.assertEqual(check_rust_config(self.root), [
            "Cargo resolver must be 3",
            "crates/fixture: inherit edition from workspace",
            "Docker Rust build image must match the exact compiler pin",
        ])
        self.write("rust-toolchain.toml", '[toolchain]\nchannel = "stable"\n')
        errors = check_rust_config(self.root)
        self.assertIn("Rust compiler must be an exact release", errors)
        self.assertIn("Workspace rust-version must match the compiler pin", errors)
