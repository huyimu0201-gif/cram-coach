# -*- mode: python ; coding: utf-8 -*-
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, collect_dynamic_libs

root = Path(SPECPATH).parent
package = root / "cram_coach"
data = [
    (str(package / "static"), "cram_coach/static"),
    (str(package / "glossary.tsv"), "cram_coach"),
]
for sample in ("Atlas/sail.md", "Harbor/field.md", "Harbor/margin.md",
               "Orbit/questions.md", "Sentinel/workbook.md"):
    path = package / "demo" / sample
    data.append((str(path), str(path.parent.relative_to(root))))

for module in ("docx", "pptx", "pypdfium2", "pypdfium2_raw", "tzdata"):
    data.extend(collect_data_files(module))

a = Analysis(
    [str(root / "packaging" / "launcher.py")],
    pathex=[str(root)],
    binaries=collect_dynamic_libs("pypdfium2_raw"),
    datas=data,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name="NaiWa-Coach",
    console=True,
    upx=False,
    icon=str(root / "docs" / "assets" / "app-icon.ico"),
)
