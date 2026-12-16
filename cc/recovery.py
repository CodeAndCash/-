"""Одна локальная проверенная копия перед первым запуском закрытого релиза."""
from contextlib import closing
import logging
import os
from pathlib import Path
import shutil
import sqlite3
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

log = logging.getLogger("cc.recovery")
SNAPSHOT = "before-family-preview-v2.zip"


def prepare_snapshot(directory: Path) -> Path:
    vault = directory / ".cc-recovery"
    # В Windows используем наследуемые права каталога данных.
    vault.mkdir(mode=0o700 if os.name == "posix" else 0o777, exist_ok=True)
    target = vault / SNAPSHOT
    if not (directory / "family.db").is_file() or not (directory / "parser.db").is_file():
        raise RuntimeError("Не обнаружены рабочие базы C&C. Проверьте DATA_DIR и том.")
    if target.exists():
        with ZipFile(target) as old:
            if not {"family.db", "parser.db"} <= set(old.namelist()) or old.testzip():
                raise RuntimeError("Повреждён архив перед обновлением")
        log.info("CC_RECOVERY verified previous snapshot")
        return target
    with TemporaryDirectory(prefix="family-") as tmp:
        tmp = Path(tmp)
        bundle = tmp / SNAPSHOT
        with ZipFile(bundle, "x", ZIP_DEFLATED, compresslevel=4) as archive:
            for name in ("family.db", "parser.db", "evaluation.db"):
                source = directory / name
                if not source.is_file():
                    continue
                copy = tmp / name
                with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as live, \
                        closing(sqlite3.connect(copy)) as dest:
                    live.backup(dest)
                    if dest.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                        raise RuntimeError("Ошибка проверки копии " + name)
                archive.write(copy, name)
            uploads = directory / "uploads"
            for item in uploads.rglob("*"):
                if item.is_file() and not item.is_symlink() and item.resolve().is_relative_to(directory.resolve()):
                    archive.write(item, item.relative_to(directory))
        if shutil.disk_usage(vault).free < bundle.stat().st_size + 8 * 1024**2:
            raise RuntimeError("Недостаточно места для копии C&C на томе")
        partial = target.with_suffix(".tmp")
        try:
            shutil.copyfile(bundle, partial)
            if os.name == "posix":
                partial.chmod(0o600)
            with ZipFile(partial) as check:
                if check.testzip() or not {"family.db", "parser.db"} <= set(check.namelist()):
                    raise RuntimeError("Ошибка проверки архива C&C")
            partial.replace(target)
        finally:
            partial.unlink(missing_ok=True)
    log.info("CC_RECOVERY snapshot verified, %s bytes", target.stat().st_size)
    return target
