import contextlib
import io
import subprocess
import tempfile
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
