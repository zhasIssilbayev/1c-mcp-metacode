"""
Main attribute of an ordinary form (Form.bin) and the metadata object behind it.

In an ordinary form the context of the form module includes its main attribute
(e.g. ДокументОбъект of type DocumentObject.ЧекККМ), so exported routines of that
object's ObjectModule are callable without a qualifier. This module finds the main
attribute's type in Form.bin and maps it to the metadata object folder/name.

Form.bin attribute block layout (text container, NULs stripped):

    {<main_id>},<n>,
    {<count>,
    {
    {<id>},<flags...>,"<Name>",
    {"Pattern",
    {"#",<TypeId>}
    }
    },
    ...

<main_id> is the id of the main attribute (-1 when the form has none). Entries have
two to four numeric fields after the id depending on the platform version.
"""
from __future__ import annotations

import logging
import re
from functools import lru_cache
from pathlib import Path
from typing import Dict, Optional, Tuple

logger = logging.getLogger(__name__)

_ENTRY_HEAD = r'\{\s*\{\d+\}(?:,\d+){1,3},"'
_BLOCK_RE = re.compile(r'\{(-?\d+)\},\d+,\s*\{(\d+),\s*(?=' + _ENTRY_HEAD + r')')
_ENTRY_RE = re.compile(
    r'\{\s*\{(\d+)\}(?:,\d+){1,3},"([^"]*)",\s*\{"Pattern"\s*(?:,\s*\{"#",([0-9a-fA-F-]{36})\})?'
)
_GENERATED_TYPE_RE = re.compile(
    r'<xr:GeneratedType\s+name="([A-Za-z]+Object)\.([^"]+)"\s+category="Object"\s*>\s*<xr:TypeId>([0-9a-fA-F-]{36})</xr:TypeId>'
)
_HEX_LINE = r'[0-9a-fA-F]{8}\s+[0-9a-fA-F]{8}\s+7fffffff[ \t]*\r?\n'
_MODULE_START_RE = re.compile(r'm\s*o\s*d\s*u\s*l\s*e[ \t]*\r?\n' + _HEX_LINE, re.IGNORECASE)
_MODULE_END_RE = re.compile(r'(?m)^(?:' + _HEX_LINE + r'|\{)')
# GeneratedType sits in InternalInfo at the top of an object's XML file.
_XML_HEAD_BYTES = 16384


def _strip_module_section(text: str) -> str:
    """Cut out the module code so that code text can not be mistaken for the attribute block.

    Uses the same markers as FormBinParser: the code starts after a line ending with "module"
    followed by a "<hex8> <hex8> 7fffffff" line, and ends at the next such hex line or at a line
    starting with "{".
    """
    start = _MODULE_START_RE.search(text)
    if not start:
        return text
    end = _MODULE_END_RE.search(text, start.end())
    return text[:start.end()] + (text[end.start():] if end else "")


def main_attribute_type_id(form_text: str) -> Optional[str]:
    """Return TypeId (GUID) of the form's main attribute, or None if it has none or it is untyped."""
    text = _strip_module_section(form_text.replace("\x00", ""))
    block = _BLOCK_RE.search(text)
    if not block:
        return None
    main_id = int(block.group(1))
    if main_id < 0:
        return None
    count = int(block.group(2))
    pos = block.end()
    for _ in range(count):
        entry = _ENTRY_RE.search(text, pos)
        if not entry:
            break
        if int(entry.group(1)) == main_id:
            return (entry.group(3) or "").lower() or None
        pos = entry.end()
    return None


@lru_cache(maxsize=8)
def _object_types_by_id(code_root: str) -> Dict[str, Tuple[str, str]]:
    """TypeId -> (category folder, object name) for every *Object generated type in the dump."""
    mapping: Dict[str, Tuple[str, str]] = {}
    root = Path(code_root)
    for xml_path in root.glob("*/*.xml"):
        try:
            with open(xml_path, "rb") as f:
                head = f.read(_XML_HEAD_BYTES).decode("utf-8", errors="ignore")
        except OSError:
            continue
        for match in _GENERATED_TYPE_RE.finditer(head):
            mapping[match.group(3).lower()] = (xml_path.parent.name, match.group(2))
    logger.info("Form main attribute: %d object types indexed under %s", len(mapping), root)
    return mapping


def form_main_object(form_text: str, code_root: Path) -> Optional[str]:
    """
    Metadata object whose ObjectModule is in the form's context, as "<CategoryFolder>/<Name>"
    (e.g. "Documents/ЧекККМ"). None when the main attribute is missing or is not an *Object type
    (lists, record managers and so on).
    """
    type_id = main_attribute_type_id(form_text)
    if not type_id:
        return None
    target = _object_types_by_id(str(code_root)).get(type_id)
    if not target:
        return None
    return f"{target[0]}/{target[1]}"
