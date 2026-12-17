from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import zipfile
from fractions import Fraction
from pathlib import Path
from typing import Iterable, Optional
import xml.etree.ElementTree as ElementTree

from music21 import articulations, chord, converter, meter, midi, note, stream, tempo


PROTOCOL_VERSION = 1
MAX_INPUT_BYTES = 50 * 1024 * 1024
MAX_MXL_BYTES = 100 * 1024 * 1024
MAX_MXL_UNCOMPRESSED_BYTES = 250 * 1024 * 1024
TICKS_PER_QUARTER = 96
NOTE_GAP_TICKS = 7
MUSICXML_DOCTYPE = re.compile(
    rb'<!DOCTYPE\s+score-partwise\s+PUBLIC\s+'
    rb'"-//Recordare//DTD MusicXML 4\.0 Partwise//EN"\s+'
    rb'"http://www\.musicxml\.org/dtds/partwise\.dtd"\s*>'
)


def diagnostic(code: str, message: str, **details: object) -> dict:
    result = {
        "code": code,
        "severity": "error",
        "message": message,
    }
    result.update(details)
    return result


def fraction_from_quarter_length(value: object) -> Fraction:
    if isinstance(value, Fraction):
        return value
    if isinstance(value, int):
        return Fraction(value)
    if isinstance(value, float):
        return Fraction(str(value))
    return Fraction(str(value))


def quarter_length_to_ticks(value: object) -> Optional[int]:
    fraction = fraction_from_quarter_length(value) * TICKS_PER_QUARTER
    if fraction.denominator != 1:
        return None
    return fraction.numerator


def round_tempo(value: Optional[float]) -> int:
    if value is None:
        return 120
    supported = (30, 60, 90, 120, 150, 180, 210, 240)
    if value >= 240:
        return 240
    if value <= 30:
        return 30
    lower = int(value // 30) * 30
    remainder = value - lower
    if remainder >= 15:
        rounded = lower + 30
    else:
        rounded = lower
    return max(30, min(240, rounded))


def validate_container(path: Path) -> list[dict]:
    errors = []
    suffix = path.suffix.lower()
    if suffix not in {".xml", ".musicxml", ".mxl"}:
        errors.append(diagnostic("UNSUPPORTED_FILE_TYPE",
                                "Only .xml, .musicxml, and .mxl files are supported.",
                                partId=None, partName=None))
    try:
        size = path.stat().st_size
    except OSError as exc:
        return [diagnostic("FILE_READ_ERROR", f"Could not read input file: {exc}",
                           partId=None, partName=None)]
    if size > (MAX_MXL_BYTES if suffix == ".mxl" else MAX_INPUT_BYTES):
        errors.append(diagnostic("INPUT_TOO_LARGE",
                                 "The input file exceeds the importer size limit.",
                                 partId=None, partName=None))
    if suffix == ".mxl":
        errors.extend(validate_mxl(path))
    else:
        errors.extend(validate_xml(path))
    return errors


def validate_mxl(path: Path) -> list[dict]:
    errors = []
    try:
        with zipfile.ZipFile(path, "r") as archive:
            infos = archive.infolist()
            total = sum(info.file_size for info in infos)
            if len(infos) > 256:
                errors.append(diagnostic("RESOURCE_LIMIT",
                                         "MXL archive contains too many entries.",
                                         partId=None, partName=None))
            if total > MAX_MXL_UNCOMPRESSED_BYTES:
                errors.append(diagnostic("RESOURCE_LIMIT",
                                         "MXL archive exceeds the decompressed size limit.",
                                         partId=None, partName=None))
            for info in infos:
                member = Path(info.filename)
                if member.is_absolute() or ".." in member.parts:
                    errors.append(diagnostic("UNSAFE_ARCHIVE_PATH",
                                             f"MXL archive contains unsafe path: {info.filename}",
                                             partId=None, partName=None))
                    continue
                if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                    errors.append(diagnostic("UNSUPPORTED_ARCHIVE_COMPRESSION",
                                             f"MXL entry uses unsupported compression: {info.filename}",
                                             partId=None, partName=None))
            names = {info.filename.replace("\\", "/") for info in infos}
            if "META-INF/container.xml" not in names:
                errors.append(diagnostic("MALFORMED_MXL",
                                         "MXL archive does not contain META-INF/container.xml.",
                                         partId=None, partName=None))
    except (zipfile.BadZipFile, OSError) as exc:
        errors.append(diagnostic("MALFORMED_MXL", f"Could not read MXL archive: {exc}",
                                 partId=None, partName=None))
    return errors


def validate_xml(path: Path) -> list[dict]:
    try:
        data = path.read_bytes()
    except OSError as exc:
        return [diagnostic("FILE_READ_ERROR", f"Could not read XML: {exc}",
                           partId=None, partName=None)]
    lowered = MUSICXML_DOCTYPE.sub(b"", data).lower()
    if b"<!doctype" in lowered or b"<!entity" in lowered:
        return [diagnostic("UNSAFE_XML",
                           "Document type and external entity declarations are not allowed.",
                           partId=None, partName=None)]
    try:
        ElementTree.fromstring(data)
    except ElementTree.ParseError as exc:
        return [diagnostic("MALFORMED_XML", f"Malformed MusicXML: {exc}",
                           partId=None, partName=None)]
    return []


def extract_mxl(path: Path) -> Path:
    tempdir = tempfile.TemporaryDirectory(prefix="pw-musicxml-")
    with zipfile.ZipFile(path, "r") as archive:
        container = archive.read("META-INF/container.xml")
        root = ElementTree.fromstring(container)
        rootfile = next(
            (element for element in root.iter()
             if element.tag.rsplit("}", 1)[-1] == "rootfile"),
            None,
        )
        if rootfile is None:
            raise ValueError("MXL container.xml does not identify a rootfile")
        root_name = rootfile.attrib.get("full-path")
        if not root_name:
            raise ValueError("MXL rootfile has no full-path")
        member = Path(root_name)
        if member.is_absolute() or ".." in member.parts:
            raise ValueError("MXL rootfile path is unsafe")
        data = archive.read(root_name)
    xml_path = Path(tempdir.name) / member.name
    xml_path.write_bytes(data)
    return xml_path


def initial_tempo(score: stream.Score) -> int:
    marks = list(score.recurse().getElementsByClass(tempo.TempoIndication))
    if not marks:
        return 120
    mark = marks[0]
    number = getattr(mark, "number", None)
    if number is None:
        return 120
    if isinstance(number, float):
        return round_tempo(number)
    try:
        return round_tempo(float(number))
    except (TypeError, ValueError):
        return 120


def measure_number(element: note.Note | chord.Chord) -> Optional[int]:
    measure = element.getContextByClass(stream.Measure)
    if measure is None:
        return None
    number = getattr(measure, "number", None)
    return int(number) if isinstance(number, int) else None


def add_part_note_errors(
    errors: list[dict],
    part_id: str,
    part_name: str,
) -> list[dict]:
    return errors


def musicxml_part_metadata(xml_path: Path) -> list[tuple[str, str]]:
    try:
        root = ElementTree.parse(xml_path).getroot()
        metadata = []
        for score_part in root.iter():
            if score_part.tag.rsplit("}", 1)[-1] != "score-part":
                continue
            part_id = score_part.attrib.get("id")
            name_element = next(
                (element for element in score_part
                 if element.tag.rsplit("}", 1)[-1] == "part-name"),
                None,
            )
            if part_id:
                metadata.append((part_id, name_element.text.strip()
                                 if name_element is not None and name_element.text
                                 else part_id))
        return metadata
    except Exception:
        return []


def normalize_score(path: Path) -> tuple[Optional[dict], list[dict]]:
    errors = validate_container(path)
    if errors:
        return None, errors

    parse_path = path
    tempdir = None
    if path.suffix.lower() == ".mxl":
        tempdir = tempfile.TemporaryDirectory(prefix="pw-musicxml-")
        try:
            with zipfile.ZipFile(path, "r") as archive:
                container = archive.read("META-INF/container.xml")
                root = ElementTree.fromstring(container)
                rootfile = next(
                    (element for element in root.iter()
                     if element.tag.rsplit("}", 1)[-1] == "rootfile"),
                    None,
                )
                if rootfile is None:
                    raise ValueError("MXL container.xml does not identify a rootfile")
                root_name = rootfile.attrib.get("full-path")
                if not root_name:
                    raise ValueError("MXL rootfile has no full-path")
                member = Path(root_name)
                if member.is_absolute() or ".." in member.parts:
                    raise ValueError("MXL rootfile path is unsafe")
                data = archive.read(root_name)
            parse_path = Path(tempdir.name) / member.name
            parse_path.write_bytes(data)
        except Exception as exc:
            tempdir.cleanup()
            return None, [diagnostic("MALFORMED_MXL", str(exc),
                                     partId=None, partName=None)]
    else:
        original_data = path.read_bytes()
        sanitized_data = MUSICXML_DOCTYPE.sub(b"", original_data)
        if sanitized_data != original_data:
            tempdir = tempfile.TemporaryDirectory(prefix="pw-musicxml-")
            parse_path = Path(tempdir.name) / path.name
            parse_path.write_bytes(sanitized_data)

    try:
        score = converter.parse(str(parse_path), forceSource=True)
        expanded = score.expandRepeats()
    except Exception as exc:
        if tempdir is not None:
            tempdir.cleanup()
        return None, [diagnostic("UNSUPPORTED_MUSICXML",
                                 f"Music21 could not interpret the score: {exc}",
                                 partId=None, partName=None)]

    errors: list[dict] = []
    import_parts = []
    part_metadata = musicxml_part_metadata(parse_path)

    staves = list(expanded.recurse().getElementsByClass(stream.PartStaff))
    xml_staff_numbers = set()
    try:
        xml_root = ElementTree.parse(parse_path).getroot()
        for staff_element in xml_root.iter():
            if staff_element.tag.rsplit("}", 1)[-1] == "staff":
                if staff_element.text and staff_element.text.strip():
                    xml_staff_numbers.add(staff_element.text.strip())
    except Exception:
        pass
    if len(xml_staff_numbers) > 1:
        for part_index, part in enumerate(expanded.parts):
            part_id = (part_metadata[part_index][0]
                       if part_index < len(part_metadata)
                       else str(part.id or f"part-{part_index + 1}"))
            part_name = (part_metadata[part_index][1]
                         if part_index < len(part_metadata)
                         else str(part.partName or part_id))
            errors.append(diagnostic(
                "UNSUPPORTED_MULTI_STAFF",
                "Multi-staff MusicXML parts are not supported.",
                partId=part_id, partName=part_name,
            ))
    if staves:
        for staff in staves:
            owner = staff.partName or staff.id
            errors.append(diagnostic(
                "UNSUPPORTED_MULTI_STAFF",
                "Multi-staff MusicXML parts are not supported.",
                partId=str(owner), partName=str(staff.partName or ""),
            ))
        tempdir_cleanup = getattr(tempdir, "cleanup", None)
        if tempdir_cleanup:
            tempdir_cleanup()
        return None, errors
    if len(xml_staff_numbers) > 1:
        tempdir_cleanup = getattr(tempdir, "cleanup", None)
        if tempdir_cleanup:
            tempdir_cleanup()
        return None, errors

    time_signatures = []
    seen_time_ticks = set()
    for ts in expanded.recurse().getElementsByClass(meter.TimeSignature):
        offset = ts.getOffsetInHierarchy(expanded)
        ticks = quarter_length_to_ticks(offset)
        if ticks is None:
            errors.append(diagnostic("UNSUPPORTED_RHYTHMIC_VALUE",
                                     "A time-signature offset is not exactly representable at 96 PPQ.",
                                     measureNumber=ts.measureNumber))
            continue
        if ts.denominator != 4 or ts.numerator <= 0:
            errors.append(diagnostic("INVALID_TIME_SIGNATURE",
                                     "Time-signature denominator must be 4 and numerator positive.",
                                     measureNumber=ts.measureNumber))
            continue
        if ticks not in seen_time_ticks:
            time_signatures.append({
                "tick": ticks,
                "numerator": ts.numerator,
                "denominator": 4,
            })
            seen_time_ticks.add(ticks)
    if not time_signatures:
        time_signatures = [{"tick": 0, "numerator": 4, "denominator": 4}]

    for part_index, part in enumerate(expanded.parts):
        if part_index < len(part_metadata):
            part_id = part_metadata[part_index][0]
            part_name = part_metadata[part_index][1]
        else:
            part_id = str(part.id or f"part-{part_index + 1}")
            part_name = str(part.partName or part_id)
        if len(list(part.recurse().getElementsByClass(stream.Voice))) > 1:
            errors.append(diagnostic(
                "UNSUPPORTED_POLYPHONY",
                "A part contains more than one simultaneous voice.",
                partId=part_id, partName=part_name,
            ))

        raw_notes = []
        for element in part.flatten().notesAndRests:
            if isinstance(element, note.Rest):
                continue
            if isinstance(element, chord.Chord):
                measure = measure_number(element)
                errors.append(diagnostic(
                    "UNSUPPORTED_CHORD",
                    "Chords are not supported; each MusicXML part must be monophonic.",
                    partId=part_id, partName=part_name,
                    measureNumber=measure,
                ))
                continue
            if not isinstance(element, note.Note):
                continue
            if getattr(element.pitch, "microtone", None) is not None:
                cents = getattr(element.pitch.microtone, "cents", 0)
                if cents:
                    errors.append(diagnostic(
                        "UNSUPPORTED_MICROTONE",
                        "Microtones are not supported.",
                        partId=part_id, partName=part_name,
                        measureNumber=measure_number(element),
                    ))
                    continue
            midi_pitch = element.pitch.midi
            if midi_pitch < 36 or midi_pitch > 83:
                errors.append(diagnostic(
                    "INVALID_PITCH",
                    f"MIDI pitch {midi_pitch} is outside the supported range 36–83.",
                    partId=part_id, partName=part_name,
                    measureNumber=measure_number(element),
                ))

            onset = quarter_length_to_ticks(element.offset)
            duration_ticks = quarter_length_to_ticks(element.duration.quarterLength)
            if onset is None or duration_ticks is None:
                errors.append(diagnostic(
                    "UNSUPPORTED_RHYTHMIC_VALUE",
                    "The note onset or duration is not exactly representable at 96 PPQ.",
                    partId=part_id, partName=part_name,
                    measureNumber=measure_number(element),
                ))
                continue
            if duration_ticks <= 0:
                errors.append(diagnostic(
                    "INVALID_DURATION",
                    "Note durations must be positive.",
                    partId=part_id, partName=part_name,
                    measureNumber=measure_number(element),
                ))
                continue
            raw_notes.append({
                "onset": onset,
                "duration": duration_ticks,
                "pitch": midi_pitch,
                "tie": element.tie.type if element.tie is not None else None,
                "measure": measure_number(element),
                "staccato": any(type(mark) is articulations.Staccato
                                 for mark in element.articulations),
            })

        raw_notes.sort(key=lambda item: (item["onset"], item["pitch"]))
        normalized_notes = []
        previous = None
        previous_end = -1
        for raw in raw_notes:
            if raw["onset"] < previous_end:
                errors.append(diagnostic(
                    "OVERLAPPING_NOTES",
                    "Notes overlap within an imported monophonic part.",
                    partId=part_id, partName=part_name,
                    measureNumber=raw["measure"],
                ))
            previous_end = max(previous_end, raw["onset"] + raw["duration"])
            tie = raw["tie"]
            should_extend = (
                previous is not None
                and previous["midiPitch"] == raw["pitch"]
                and tie in ("continue", "stop")
                and previous["_tie_open"]
            )
            if should_extend:
                previous["durationTicks"] += raw["duration"]
                previous["_tie_open"] = tie in ("start", "continue")
                previous["_staccato"] = raw["staccato"]
                previous["_last_duration"] = raw["duration"]
                continue

            normalized = {
                "id": f"{part_id}-note-{len(normalized_notes) + 1}",
                "sourcePartId": part_id,
                "onsetTick": raw["onset"],
                "durationTicks": raw["duration"],
                "midiPitch": raw["pitch"],
                "_tie_open": tie in ("start", "continue"),
                "_staccato": raw["staccato"],
                "_last_duration": raw["duration"],
            }
            normalized_notes.append(normalized)
            previous = normalized

        for index, item in enumerate(normalized_notes):
            item.pop("_tie_open", None)
            last_duration = item.pop("_last_duration")
            if item.pop("_staccato"):
                item["durationTicks"] -= last_duration // 2
            elif (index + 1 < len(normalized_notes)
                  and item["midiPitch"] == normalized_notes[index + 1]["midiPitch"]
                  and item["onsetTick"] + item["durationTicks"]
                  == normalized_notes[index + 1]["onsetTick"]):
                item["durationTicks"] = max(1, item["durationTicks"] - NOTE_GAP_TICKS)

        percussion = bool(normalized_notes) and all(
            48 <= item["midiPitch"] <= 63 for item in normalized_notes
        )
        import_parts.append({
            "id": part_id,
            "displayName": part_name,
            "notes": normalized_notes,
            "percussion": percussion,
            "sourceMetadata": {
                "musicXmlPartId": part_id,
                "musicXmlPartName": part_name,
            },
        })

    if expanded.parts:
        highest_end = 0
        for part in expanded.parts:
            end = part.flatten().highestTime
            ticks = quarter_length_to_ticks(end)
            if ticks is not None:
                highest_end = max(highest_end, ticks)
    else:
        highest_end = 0

    if tempdir is not None:
        tempdir.cleanup()
    if errors:
        return None, errors

    score_result = {
        "parts": import_parts,
        "timing": {
            "bpm": initial_tempo(score),
            "ticksPerQuarter": TICKS_PER_QUARTER,
            "durationTicks": highest_end,
            "timeSignatures": time_signatures,
        },
    }
    return score_result, []


def import_request(request: dict) -> dict:
    if request.get("protocolVersion") != PROTOCOL_VERSION:
        return {
            "protocolVersion": PROTOCOL_VERSION,
            "success": False,
            "status": "failure",
            "score": None,
            "diagnostics": [diagnostic(
                "UNSUPPORTED_PROTOCOL_VERSION",
                "The importer supports protocol version 1.",
                partId=None, partName=None,
            )],
        }
    operation = request.get("operation")
    input_path = request.get("inputPath")
    if operation != "importMusicXML" or not isinstance(input_path, str):
        return {
            "protocolVersion": PROTOCOL_VERSION,
            "success": False,
            "status": "failure",
            "score": None,
            "diagnostics": [diagnostic(
                "MALFORMED_REQUEST",
                "A request requires operation 'importMusicXML' and inputPath.",
                partId=None, partName=None,
            )],
        }
    path = Path(input_path)
    try:
        score, errors = normalize_score(path)
    except Exception as exc:
        return {
            "protocolVersion": PROTOCOL_VERSION,
            "success": False,
            "status": "failure",
            "score": None,
            "diagnostics": [diagnostic(
                "INTERNAL_IMPORTER_ERROR",
                f"Unexpected importer failure: {exc}",
                partId=None, partName=None,
            )],
        }
    if errors:
        return {
            "protocolVersion": PROTOCOL_VERSION,
            "success": False,
            "status": "failure",
            "score": None,
            "diagnostics": errors,
        }
    return {
        "protocolVersion": PROTOCOL_VERSION,
        "success": True,
        "status": "success",
        "score": score,
        "diagnostics": [],
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input")
    parser.add_argument("--request-json", action="store_true")
    parser.add_argument("--protocol-version", type=int)
    args = parser.parse_args()

    if args.request_json:
        try:
            request = json.load(sys.stdin)
        except json.JSONDecodeError as exc:
            response = {
                "protocolVersion": PROTOCOL_VERSION,
                "success": False,
                "status": "failure",
                "score": None,
                "diagnostics": [diagnostic(
                    "MALFORMED_REQUEST",
                    f"Could not parse request JSON: {exc}",
                    partId=None, partName=None,
                )],
            }
        else:
            response = import_request(request)
    elif args.input:
        response = import_request({
            "protocolVersion": args.protocol_version or PROTOCOL_VERSION,
            "operation": "importMusicXML",
            "inputPath": args.input,
        })
    else:
        response = {
            "protocolVersion": PROTOCOL_VERSION,
            "success": False,
            "status": "failure",
            "score": None,
            "diagnostics": [diagnostic(
                "MALFORMED_REQUEST",
                "Provide --input or --request-json.",
                partId=None, partName=None,
            )],
        }
    json.dump(response, sys.stdout, ensure_ascii=True, separators=(",", ":"))
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
