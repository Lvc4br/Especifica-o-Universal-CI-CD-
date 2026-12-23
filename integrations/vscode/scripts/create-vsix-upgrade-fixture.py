#!/usr/bin/env python3
"""Create a synthetic older-version VSIX for automated upgrade testing.

The fixture reuses the exact current package contents and changes only the
extension version metadata. It is test input, not a distributable release.
"""
from __future__ import annotations

import json
import re
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

EXPECTED_PUBLISHER = "Lvc4br"
EXPECTED_NAME = "universal-cicd-vscode"


def fail(message: str) -> None:
    raise SystemExit(f"VSIX upgrade fixture failed: {message}")


def main() -> None:
    if len(sys.argv) != 4:
        fail("Usage: create-vsix-upgrade-fixture.py <current.vsix> <output.vsix> <older-version>")

    source = Path(sys.argv[1]).resolve()
    destination = Path(sys.argv[2]).resolve()
    older_version = sys.argv[3]

    if not source.is_file():
        fail(f"Current VSIX does not exist: {source}")
    if source == destination:
        fail("Output path must differ from the current VSIX path.")
    if not re.fullmatch(r"^(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)$", older_version):
        fail(f"Invalid stable SemVer version: {older_version}")

    with zipfile.ZipFile(source, "r") as archive:
        bad_entry = archive.testzip()
        if bad_entry:
            fail(f"Current VSIX contains a corrupt ZIP entry: {bad_entry}")
        entries = {item.filename: item for item in archive.infolist()}
        required = {"extension/package.json", "extension.vsixmanifest"}
        if not required.issubset(entries):
            fail("Current VSIX is missing its package or extension manifest.")

        package = json.loads(archive.read("extension/package.json").decode("utf-8"))
        if package.get("publisher") != EXPECTED_PUBLISHER or package.get("name") != EXPECTED_NAME:
            fail("Current VSIX identity does not match the expected extension.")
        current_version = package.get("version")
        if not isinstance(current_version, str):
            fail("Current package manifest has no version.")
        if older_version == current_version:
            fail("Fixture version must differ from the current package version.")

        manifest = ET.fromstring(archive.read("extension.vsixmanifest"))
        identity = next((node for node in manifest.iter() if node.tag.rsplit("}", 1)[-1] == "Identity"), None)
        if identity is None:
            fail("VSIX manifest has no Identity element.")
        if identity.attrib.get("Publisher") != EXPECTED_PUBLISHER or identity.attrib.get("Id") != EXPECTED_NAME:
            fail("VSIX manifest identity does not match package.json.")
        if identity.attrib.get("Version") != current_version:
            fail("VSIX manifest and package.json versions do not match.")

        package["version"] = older_version
        package_bytes = (json.dumps(package, ensure_ascii=False, indent=2) + "\\n").encode("utf-8")
        identity.set("Version", older_version)
        manifest_bytes = ET.tostring(manifest, encoding="utf-8", xml_declaration=True)

        destination.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as output:
            for item in archive.infolist():
                if item.filename == "extension/package.json":
                    output.writestr(item, package_bytes)
                elif item.filename == "extension.vsixmanifest":
                    output.writestr(item, manifest_bytes)
                else:
                    output.writestr(item, archive.read(item.filename))

    with zipfile.ZipFile(destination, "r") as check:
        if check.testzip():
            fail("Generated older-version fixture is corrupt.")
        package_check = json.loads(check.read("extension/package.json").decode("utf-8"))
        manifest_check = ET.fromstring(check.read("extension.vsixmanifest"))
        identity_check = next(node for node in manifest_check.iter() if node.tag.rsplit("}", 1)[-1] == "Identity")
        if package_check.get("version") != older_version or identity_check.attrib.get("Version") != older_version:
            fail("Generated fixture version metadata is inconsistent.")

    print(f"PASS: synthetic upgrade fixture created: {EXPECTED_PUBLISHER}.{EXPECTED_NAME}@{older_version}")
    print("NOTE: fixture reuses current code and changes only package version metadata; it is not a historical release.")


if __name__ == "__main__":
    main()
