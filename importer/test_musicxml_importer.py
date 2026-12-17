import json
import zipfile
from pathlib import Path

from importer import musicxml_importer
from importer.musicxml_importer import import_request, round_tempo


FIXTURES = Path(__file__).parent / "test_fixtures"


def import_fixture(name: str):
    return import_request({
        "protocolVersion": 1,
        "operation": "importMusicXML",
        "inputPath": str(FIXTURES / name),
    })


def test_single_part_normalizes_tempo_and_notes():
    response = import_fixture("single-part.musicxml")
    assert response["success"] is True
    score = response["score"]
    assert score["timing"]["bpm"] == 120
    assert score["timing"]["ticksPerQuarter"] == 96
    assert score["parts"][0]["id"] == "P1"
    assert score["parts"][0]["displayName"] == "Melody"
    assert score["parts"][0]["notes"][0]["onsetTick"] == 0
    assert score["parts"][0]["notes"][0]["durationTicks"] == 96
    assert score["parts"][0]["notes"][0]["midiPitch"] == 60


def test_tied_notes_are_combined():
    response = import_fixture("tied-notes.musicxml")
    assert response["success"] is True
    notes = response["score"]["parts"][0]["notes"]
    assert notes[0]["onsetTick"] == 0
    assert [note["durationTicks"] for note in notes] == [185, 89, 96]
    assert len(notes) == 3


def test_articulations_preserve_onsets_and_shorten_sounding_durations():
    response = import_fixture("articulations.musicxml")
    assert response["success"] is True
    score = response["score"]
    notes = score["parts"][0]["notes"]
    assert [note["onsetTick"] for note in notes] == [0, 96, 192, 384, 432, 437, 440, 536]
    assert [note["durationTicks"] for note in notes] == [89, 89, 185, 24, 3, 3, 96, 216]
    assert score["timing"]["durationTicks"] == 776


def test_repeated_notes_only_shorten_when_adjacent_and_not_staccato(tmp_path: Path):
    score_path = tmp_path / "repetitions.musicxml"
    score_path.write_text("""<?xml version="1.0"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Repetitions</part-name></score-part></part-list>
  <part id="P1"><measure number="1">
    <attributes><divisions>96</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>3</duration></note>
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>3</duration></note>
    <note><pitch><step>D</step><octave>4</octave></pitch><duration>96</duration></note>
    <note><rest/><duration>12</duration></note>
    <note><pitch><step>D</step><octave>4</octave></pitch><duration>96</duration></note>
    <note><pitch><step>D</step><octave>4</octave></pitch><duration>48</duration><notations><articulations><staccato/></articulations></notations></note>
    <note><pitch><step>D</step><octave>4</octave></pitch><duration>48</duration></note>
  </measure></part>
</score-partwise>""")
    response = import_request({
        "protocolVersion": 1,
        "operation": "importMusicXML",
        "inputPath": str(score_path),
    })
    assert response["success"] is True
    notes = response["score"]["parts"][0]["notes"]
    assert [note["onsetTick"] for note in notes] == [0, 3, 6, 114, 210, 258]
    assert [note["durationTicks"] for note in notes] == [1, 3, 96, 89, 24, 48]


def test_staccatissimo_is_not_treated_as_staccato(tmp_path: Path):
    source = (FIXTURES / "articulations.musicxml").read_text()
    score_path = tmp_path / "staccatissimo.musicxml"
    score_path.write_text(source.replace("<staccato/>", "<staccatissimo/>", 1))
    response = import_request({
        "protocolVersion": 1,
        "operation": "importMusicXML",
        "inputPath": str(score_path),
    })
    assert response["success"] is True
    assert response["score"]["parts"][0]["notes"][3]["durationTicks"] == 48


def test_staccato_rounds_only_the_final_tied_segment(tmp_path: Path):
    source = (FIXTURES / "articulations.musicxml").read_text()
    score_path = tmp_path / "odd-final-segment.musicxml"
    score_path.write_text(source.replace(
        '<duration>48</duration><tie type="stop"/><type>eighth</type>'
        '<notations><tied type="stop"/><articulations><staccato/>',
        '<duration>5</duration><tie type="stop"/><type>eighth</type>'
        '<notations><tied type="stop"/><articulations><staccato/>',
    ))
    response = import_request({
        "protocolVersion": 1,
        "operation": "importMusicXML",
        "inputPath": str(score_path),
    })
    assert response["success"] is True
    assert response["score"]["parts"][0]["notes"][-1]["durationTicks"] == 195


def test_shortening_notes_does_not_hide_notated_overlaps(tmp_path: Path):
    score_path = tmp_path / "overlap.musicxml"
    score_path.write_text("""<?xml version="1.0"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Overlap</part-name></score-part></part-list>
  <part id="P1"><measure number="1">
    <attributes><divisions>96</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>96</duration></note>
    <backup><duration>2</duration></backup>
    <note><pitch><step>D</step><octave>4</octave></pitch><duration>96</duration></note>
  </measure></part>
</score-partwise>""")
    response = import_request({
        "protocolVersion": 1,
        "operation": "importMusicXML",
        "inputPath": str(score_path),
    })
    assert response["success"] is False
    assert any(error["code"] == "OVERLAPPING_NOTES"
               for error in response["diagnostics"])


def test_changing_meters_preserve_measure_boundaries():
    response = import_fixture("changing-meters.musicxml")
    assert response["success"] is True
    signatures = response["score"]["timing"]["timeSignatures"]
    assert signatures == [
        {"tick": 0, "numerator": 4, "denominator": 4},
        {"tick": 384, "numerator": 3, "denominator": 4},
        {"tick": 672, "numerator": 2, "denominator": 4},
    ]


def test_triplet_is_exactly_32_ticks_per_eighth():
    response = import_fixture("triplet.musicxml")
    assert response["success"] is True
    notes = response["score"]["parts"][0]["notes"]
    assert [note["onsetTick"] for note in notes] == [0, 32, 64]
    assert [note["durationTicks"] for note in notes] == [32, 32, 32]


def test_repeat_expansion_reorders_playback():
    response = import_fixture("repeat.musicxml")
    assert response["success"] is True
    notes = response["score"]["parts"][0]["notes"]
    assert [note["onsetTick"] for note in notes] == [0, 96, 192, 288, 384, 480]


def test_invalid_chord_is_reported():
    response = import_fixture("invalid-chord.musicxml")
    assert response["success"] is False
    assert any(error["code"] == "UNSUPPORTED_CHORD"
               for error in response["diagnostics"])


def test_invalid_pitch_is_reported():
    response = import_fixture("invalid-pitch.musicxml")
    assert response["success"] is False
    assert any(error["code"] == "INVALID_PITCH"
               for error in response["diagnostics"])


def test_malformed_xml_is_reported():
    response = import_fixture("malformed.musicxml")
    assert response["success"] is False
    assert any(error["code"] in {"MALFORMED_XML", "UNSUPPORTED_MUSICXML"}
               for error in response["diagnostics"])


def test_standard_musicxml_doctype_is_removed_before_parsing(tmp_path: Path, monkeypatch):
    score = tmp_path / "score.musicxml"
    xml = (FIXTURES / "single-part.musicxml").read_text()
    score.write_text(xml.replace(
        '?>',
        '?>\n<!DOCTYPE score-partwise PUBLIC '
        '"-//Recordare//DTD MusicXML 4.0 Partwise//EN" '
        '"http://www.musicxml.org/dtds/partwise.dtd">',
        1,
    ))
    original_parse = musicxml_importer.converter.parse

    def parse_without_doctype(path, **kwargs):
        assert b"<!DOCTYPE" not in Path(path).read_bytes()
        return original_parse(path, **kwargs)

    monkeypatch.setattr(musicxml_importer.converter, "parse", parse_without_doctype)
    response = import_request({
        "protocolVersion": 1,
        "operation": "importMusicXML",
        "inputPath": str(score),
    })
    assert response["success"] is True
    assert response["score"]["parts"][0]["notes"][0]["midiPitch"] == 60


def test_doctype_with_internal_entities_is_rejected(tmp_path: Path):
    score = tmp_path / "score.musicxml"
    score.write_text(
        '<!DOCTYPE score-partwise [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>'
        '<score-partwise>&xxe;</score-partwise>'
    )
    response = import_request({
        "protocolVersion": 1,
        "operation": "importMusicXML",
        "inputPath": str(score),
    })
    assert response["success"] is False
    assert response["diagnostics"][0]["code"] == "UNSAFE_XML"


def test_mxl_archive_is_supported(tmp_path: Path):
    mxl = tmp_path / "score.mxl"
    with zipfile.ZipFile(mxl, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("META-INF/container.xml", """<?xml version="1.0"?>
<container><rootfiles><rootfile full-path="score.musicxml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>""")
        archive.writestr("score.musicxml", (FIXTURES / "single-part.musicxml").read_text())
    response = import_request({
        "protocolVersion": 1,
        "operation": "importMusicXML",
        "inputPath": str(mxl),
    })
    assert response["success"] is True


def test_tempo_rounding_is_independent_and_half_up():
    assert round_tempo(None) == 120
    assert round_tempo(45) == 60
    assert round_tempo(44) == 30
    assert round_tempo(75) == 90
    assert round_tempo(225) == 240


def test_duplicate_part_names_keep_distinct_stable_ids():
    response = import_fixture("duplicate-part-names.musicxml")
    assert response["success"] is True
    assert [part["id"] for part in response["score"]["parts"]] == ["P1", "P2"]
    assert [part["displayName"] for part in response["score"]["parts"]] == ["Lead", "Lead"]


def test_multi_staff_part_is_rejected():
    response = import_fixture("multi-staff.musicxml")
    assert response["success"] is False
