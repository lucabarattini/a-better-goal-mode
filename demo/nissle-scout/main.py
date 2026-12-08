#!/usr/bin/env python3
"""Build the two cut-down Nissle-Scout repositories the online tutorial loads.

The research code is never committed here: build writes two tarballs outside the repo and
upload puts them in the private cache bucket, where the server reads them like the demo papers.

Usage:
    python3 demo/nissle-scout/main.py build --source ~/Coding/nissle-scout
    python3 demo/nissle-scout/main.py upload
"""

import argparse
import json
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

BUILD_DIR = Path.home() / ".cache" / "a-better-goal-mode" / "demo-repos"
BUCKET_PREFIX = "gs://agentic-ai-for-data-science-abgm-cache/demo/repos"

SKIP_NAMES = {
    ".git",
    ".pixi",
    ".pytest_cache",
    ".claude",
    ".agents",
    ".research",
    ".venv",
    "__pycache__",
    ".DS_Store",
    "Papers",
    "papers",
    "apps",
    "docs",
    "00_development-only",
}

CASES = {
    "de-genes": {
        "title": "Nissle-Scout, pipeline up to counting",
        "restore": (),
        "drop": (
            "scripts/50_differential_expression.py",
            "scripts/60_candidates_gene.py",
            "scripts/70_upstream_promoters.py",
            "notebooks/50_differential_expression.ipynb",
            "notebooks/60_candidates_genes.ipynb",
            "notebooks/70_upstream_promoters.ipynb",
            "src/regulondb.py",
        ),
    },
    "promoters": {
        "title": "Nissle-Scout, pipeline up to candidate genes",
        "restore": (
            "scripts/50_differential_expression.py",
            "scripts/60_candidates_gene.py",
        ),
        "drop": (
            "scripts/70_upstream_promoters.py",
            "notebooks/70_upstream_promoters.ipynb",
            "src/regulondb.py",
        ),
    },
}

EXCLUDED_MEDIA = re.compile(r"hct116|snu16", re.IGNORECASE)
SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+")


# ----- Copy one repository tree, skipping private and heavy folders -----
def copy_tree(source, target):
    def ignore(folder, names):
        return [name for name in names if name in SKIP_NAMES]

    shutil.copytree(source, target, ignore=ignore, symlinks=False)


# ----- Bring back the stage files a case is allowed to show -----
def restore_files(root, relatives, full):
    missing = []
    for relative in relatives:
        source = full / relative
        if not source.exists():
            missing.append(relative)
            continue
        target = root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)

    return missing


# ----- Drop the stage files a case must not reveal -----
def drop_files(root, relatives):
    for relative in relatives:
        path = root / relative
        if path.exists():
            path.unlink()


# ----- Remove prose sentences about the media that left the cohort -----
def clean_markdown_text(text):
    kept = [part for part in SENTENCE_SPLIT.split(text) if not EXCLUDED_MEDIA.search(part)]
    return " ".join(kept).strip()


# ----- Drop the code lines that name a medium outside the cohort -----
def clean_code_text(text):
    kept = [line for line in text.splitlines() if not EXCLUDED_MEDIA.search(line)]
    return "\n".join(kept)


# ----- Rewrite every notebook so no cell mentions the dropped media -----
def clean_notebooks(root):
    changed = 0
    for path in sorted(root.rglob("*.ipynb")):
        notebook = json.loads(path.read_text(encoding="utf-8"))
        touched = False

        for cell in notebook.get("cells", []):
            text = "".join(cell.get("source", []))
            if not EXCLUDED_MEDIA.search(text):
                continue
            clean = clean_markdown_text(text) if cell.get("cell_type") == "markdown" else clean_code_text(text)
            cell["source"] = [clean]
            touched = True

        if touched:
            path.write_text(json.dumps(notebook, indent=1) + "\n", encoding="utf-8")
            changed += 1

    return changed


# ----- Rewrite every Python file the same way and report the ones that stop parsing -----
def clean_python(root):
    broken = []
    for path in sorted(root.rglob("*.py")):
        text = path.read_text(encoding="utf-8")
        if not EXCLUDED_MEDIA.search(text):
            continue

        clean = clean_code_text(text) + "\n"
        path.write_text(clean, encoding="utf-8")
        try:
            compile(clean, str(path), "exec")
        except SyntaxError:
            broken.append(path.relative_to(root).as_posix())

    return broken


# ----- Report the files where the dropped media still appear, for the owner to check -----
def list_remaining_media(root):
    hits = []
    for path in sorted(root.rglob("*")):
        if not path.is_file() or path.suffix not in {".py", ".ipynb", ".md", ".tsv", ".toml"}:
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        if EXCLUDED_MEDIA.search(text):
            hits.append(path.relative_to(root).as_posix())

    return hits


# ----- Write one case as a gzipped tarball with a single top folder -----
def write_tarball(root, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(destination, "w:gz") as archive:
        archive.add(root, arcname="project")

    return destination.stat().st_size


# ----- Command: build both cases from a local Nissle-Scout checkout -----
def run_build_command(args):
    source = Path(args.source).expanduser().resolve()
    full = Path(args.full).expanduser().resolve()
    if not (source / "scripts").is_dir():
        print(f"ERROR: {source} does not look like the Nissle-Scout checkout")
        return 2

    for name, case in CASES.items():
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / name
            copy_tree(source, root)
            missing = restore_files(root, case["restore"], full)
            drop_files(root, case["drop"])
            cleaned = clean_notebooks(root)
            broken = clean_python(root)
            remaining = list_remaining_media(root)
            files = sum(1 for path in root.rglob("*") if path.is_file())
            size = write_tarball(root, BUILD_DIR / f"{name}.tar.gz")

        print(f"{name}: {files} files, {size / 1024:.0f} KB, {cleaned} notebooks cleaned")
        for relative in missing:
            print(f"    MISSING from --full: {relative}")
        for relative in broken:
            print(f"    no longer parses after the cleanup: {relative}")
        for hit in remaining:
            print(f"    still mentions a dropped medium: {hit}")

    print(f"\nTarballs in {BUILD_DIR}")
    print(f"Upload them with: python3 {Path(__file__).name} upload")
    return 0


# ----- Command: copy the tarballs into the private cache bucket -----
def run_upload_command(args):
    tarballs = sorted(BUILD_DIR.glob("*.tar.gz"))
    if not tarballs:
        print("ERROR: nothing to upload. Run build first.")
        return 2

    for path in tarballs:
        command = ["gcloud", "storage", "cp", str(path), f"{BUCKET_PREFIX}/{path.name}"]
        print(" ".join(command))
        if not args.dry_run:
            subprocess.run(command, check=True)

    if args.dry_run:
        print("\nDry run. Remove --dry-run to upload, or run the commands above yourself.")
    return 0


# ----- Command line with one subcommand per step -----
def build_parser():
    parser = argparse.ArgumentParser(prog="main.py", description="Demo repositories for the online tutorial")
    commands = parser.add_subparsers(dest="command", required=True)

    build = commands.add_parser("build", help="build both cases from a local checkout")
    build.add_argument("--source", default="~/Coding/nissle-scout-2.0", help="base checkout, already trimmed")
    build.add_argument("--full", default="~/Coding/nissle-scout", help="checkout holding the later stages")
    build.set_defaults(handler=run_build_command)

    upload = commands.add_parser("upload", help="copy the tarballs into the cache bucket")
    upload.add_argument("--dry-run", action="store_true")
    upload.set_defaults(handler=run_upload_command)

    return parser


# ----- Entry point -----
def main(argv=None):
    args = build_parser().parse_args(argv)

    return args.handler(args)


if __name__ == "__main__":
    sys.exit(main())
