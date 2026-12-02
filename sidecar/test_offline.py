"""Engine tests that need no model key and make no network calls.

    python -m pytest sidecar/test_offline.py -q

Run with the engine's Python (the packages in sidecar/requirements.txt plus pytest).
"""

from __future__ import annotations

import json
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

os.environ["GAIK_DESKTOP_TOKEN"] = "test-token"
# No provider may be configured here, whatever the developer's shell holds.
for name in (
    "AZURE_API_KEY",
    "AZURE_ENDPOINT",
    "OPENAI_API_KEY",
    "AITTA_API_KEY",
    "ANTHROPIC_API_KEY",
    "GOOGLE_API_KEY",
    "GEMINI_API_KEY",
):
    os.environ.pop(name, None)
os.environ["LLM_PROVIDER"] = "azure"
SIDECAR = Path(__file__).parent
sys.path.insert(0, str(SIDECAR))

import pymupdf  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from openpyxl import load_workbook  # noqa: E402

import server  # noqa: E402

AUTH = {"Authorization": "Bearer test-token"}


@pytest.fixture()
def client():
    return TestClient(server.app, raise_server_exceptions=False)


@pytest.fixture()
def text_pdf(tmp_path: Path) -> Path:
    doc = pymupdf.open()
    doc.new_page().insert_text(
        (72, 90), "INVOICE\nInvoice number: INV-1\nTotal due: 10,00 EUR\n" * 3
    )
    path = tmp_path / "invoice.pdf"
    doc.save(path)
    return path


@pytest.fixture()
def scanned_pdf(tmp_path: Path) -> Path:
    doc = pymupdf.open()
    doc.new_page()  # a page with no text layer
    path = tmp_path / "scan.pdf"
    doc.save(path)
    return path


def test_requests_without_the_token_are_refused(client):
    assert client.get("/health").status_code == 401
    assert (
        client.get("/health", headers={"Authorization": "Bearer wrong"}).status_code
        == 401
    )
    assert client.post("/parse", json={"path": "x"}).status_code == 401


def test_health_reports_no_model_without_keys(client):
    body = client.get("/health", headers=AUTH).json()
    assert body["ok"] is True
    assert body["configured"] is False
    assert body["gaik"]


def test_a_pdf_with_text_is_parsed_without_a_model(client, text_pdf):
    response = client.post(
        "/parse", headers=AUTH, json={"path": str(text_pdf), "mode": "auto"}
    )
    assert response.status_code == 200
    body = response.json()
    assert body["read"] == "local"
    assert "INV-1" in body["markdown"]


def test_a_text_file_is_read_as_it_is(client, tmp_path):
    note = tmp_path / "note.md"
    note.write_text("# Päiväkirja\nÄänite 1", encoding="utf-8")
    body = client.post("/parse", headers=AUTH, json={"path": str(note)}).json()
    assert body["markdown"] == "# Päiväkirja\nÄänite 1"


def test_a_scan_in_local_mode_is_a_clear_error(client, scanned_pdf):
    response = client.post(
        "/parse", headers=AUTH, json={"path": str(scanned_pdf), "mode": "local"}
    )
    assert response.status_code == 400
    assert "no text layer" in response.json()["error"]


def test_a_scan_without_a_key_asks_for_one(client, scanned_pdf):
    response = client.post(
        "/parse", headers=AUTH, json={"path": str(scanned_pdf), "mode": "auto"}
    )
    assert response.status_code == 400
    assert "Settings" in response.json()["error"]


@pytest.mark.parametrize(
    ("route", "body"),
    [
        ("/schema", {"requirements": "invoice number and total"}),
        ("/test-model", None),
    ],
)
def test_model_routes_ask_for_a_key(client, route, body):
    response = client.post(route, headers=AUTH, json=body)
    assert response.status_code == 400
    assert "Settings" in response.json()["error"]


def test_a_missing_file_is_named(client, tmp_path):
    response = client.post(
        "/parse", headers=AUTH, json={"path": str(tmp_path / "gone.pdf")}
    )
    assert response.status_code == 400
    assert response.json()["error"] == "File not found: gone.pdf"


def test_an_unknown_schema_is_a_clear_error(client, text_pdf):
    response = client.post(
        "/extract", headers=AUTH, json={"schema_id": "nope", "path": str(text_pdf)}
    )
    assert response.status_code == 400
    assert "Generate the fields again" in response.json()["error"]


def test_a_saved_flat_field_list_is_restored_without_a_model(client):
    requirements = {
        "use_case_name": "invoice",
        "fields": [
            {
                "field_name": "invoice_number",
                "field_type": "str",
                "description": "Number",
                "required": True,
            },
            {
                "field_name": "total",
                "field_type": "float",
                "description": "Total",
                "required": False,
            },
        ],
    }
    response = client.post(
        "/schema/restore",
        headers=AUTH,
        json={"requirements": "x", "requirements_json": requirements},
    )
    assert response.status_code == 200
    assert [f["name"] for f in response.json()["fields"]] == ["invoice_number", "total"]


def test_a_saved_field_list_with_a_repeated_group_is_restored(client):
    def field(name: str) -> dict:
        return {
            "field_name": name,
            "field_type": "str",
            "description": name,
            "required": False,
        }

    requirements = {
        "structure_type": "parent_with_nested_list",
        "parent_requirements": {
            "use_case_name": "invoice",
            "fields": [field("invoice_number")],
        },
        "children": [
            {
                "container_name": "line_items",
                "container_description": "Invoice lines",
                "requirements": {
                    "use_case_name": "line",
                    "fields": [field("item_name"), field("quantity")],
                },
            }
        ],
    }
    response = client.post(
        "/schema/restore",
        headers=AUTH,
        json={"requirements": "x", "requirements_json": requirements},
    )
    assert response.status_code == 200
    fields = response.json()["fields"]
    assert [f["name"] for f in fields] == ["invoice_number", "line_items"]
    assert [c["name"] for c in fields[1]["children"]] == ["item_name", "quantity"]


def test_excel_export_writes_one_sheet_per_group(client, tmp_path):
    target = tmp_path / "out.xlsx"
    sheets = [
        {
            "name": "Results",
            "columns": ["File", "Total"],
            "rows": [["a.pdf", 12.5], ["b.pdf", None]],
        },
        {
            "name": "Line/items: [x]",
            "columns": ["File", "Item"],
            "rows": [["a.pdf", {"nested": "ä"}]],
        },
    ]
    response = client.post(
        "/export/xlsx", headers=AUTH, json={"path": str(target), "sheets": sheets}
    )
    assert response.status_code == 200
    book = load_workbook(target)
    assert book.sheetnames == ["Results", "Lineitems x"]
    assert [c.value for c in book["Results"][2]] == ["a.pdf", 12.5]
    assert book["Lineitems x"]["B2"].value == '{"nested": "ä"}'


def test_a_key_never_appears_in_an_error_message(monkeypatch):
    monkeypatch.setenv("AZURE_API_KEY", "super-secret-key-123")
    message = server._provider_message(
        RuntimeError("Illegal header value b'Bearer super-secret-key-123'")
    )
    assert "super-secret-key-123" not in message
    assert "[hidden]" in message


def test_excel_export_drops_control_characters(client, tmp_path):
    target = tmp_path / "ctl.xlsx"
    sheets = [{"name": "R", "columns": ["Text"], "rows": [["page one\x0cpage two"]]}]
    response = client.post(
        "/export/xlsx", headers=AUTH, json={"path": str(target), "sheets": sheets}
    )
    assert response.status_code == 200
    assert load_workbook(target)["R"]["A2"].value == "page onepage two"


def test_a_broken_saved_field_list_is_a_clear_error(client):
    response = client.post(
        "/schema/restore",
        headers=AUTH,
        json={"requirements": "x", "requirements_json": {"fields": "nope"}},
    )
    assert response.status_code == 400
    assert "Generate the fields again" in response.json()["error"]


def test_excel_export_keeps_text_that_starts_with_equals_as_text(client, tmp_path):
    target = tmp_path / "eq.xlsx"
    rows = [["plain", 1]] * 2000 + [["ok", '=HYPERLINK("x")']]
    sheets = [{"name": "R", "columns": ["Text", "=Total"], "rows": rows}]
    response = client.post(
        "/export/xlsx", headers=AUTH, json={"path": str(target), "sheets": sheets}
    )
    assert response.status_code == 200
    book = load_workbook(target)["R"]
    for cell, value in ((book["B1"], "=Total"), (book["B2002"], '=HYPERLINK("x")')):
        assert cell.value == value
        assert cell.data_type == "s"
    assert book["B2"].value == 1


@pytest.mark.parametrize("mode", ["auto", "vision"])
def test_a_password_protected_pdf_is_a_clear_error(client, tmp_path, mode):
    doc = pymupdf.open()
    doc.new_page().insert_text((72, 90), "Secret invoice " * 20)
    path = tmp_path / "locked.pdf"
    doc.save(path, encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="u", owner_pw="o")
    response = client.post(
        "/parse", headers=AUTH, json={"path": str(path), "mode": mode}
    )
    assert response.status_code == 400
    assert "password protected" in response.json()["error"]


def test_a_pdf_is_a_scan_only_when_it_has_no_text_at_all(tmp_path, scanned_pdf):
    doc = pymupdf.open()
    doc.new_page()  # a cover page without text
    doc.new_page().insert_text((72, 90), "Plenty of text on page two. " * 20)
    path = tmp_path / "cover.pdf"
    doc.save(path)
    assert not server.has_no_text(path)  # the classifier reads its text
    assert server.has_no_text(scanned_pdf)


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _engine_env(port: int) -> dict[str, str]:
    return {
        **os.environ,
        "GAIK_DESKTOP_TOKEN": "test-token",
        "GAIK_DESKTOP_PORT": str(port),
        "GAIK_DESKTOP_WATCH_PARENT": "1",
    }


def _request(port: int, method: str, route: str, body=None, timeout: float = 60):
    data = None if body is None else json.dumps(body).encode()
    headers = {"authorization": "Bearer test-token"}
    if data:
        headers["content-type"] = "application/json"
    request = urllib.request.Request(
        f"http://127.0.0.1:{port}{route}", data=data, method=method, headers=headers
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.status


def _wait_for_health(port: int, seconds: float = 60) -> None:
    deadline = time.time() + seconds
    while time.time() < deadline:
        try:
            if _request(port, "GET", "/health", timeout=5) == 200:
                return
        except OSError:
            time.sleep(0.3)
    raise AssertionError("the engine did not start")


def test_the_engine_answers_while_it_watches_its_parent(tmp_path):
    """Runs the engine as the app does. A parent watch that reads stdin made the
    first Excel export (it imports numpy) hang for good on Windows."""
    port = _free_port()
    engine = subprocess.Popen(
        [sys.executable, str(SIDECAR / "server.py")],
        env=_engine_env(port),
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        _wait_for_health(port)
        body = {
            "path": str(tmp_path / "out.xlsx"),
            "sheets": [{"name": "R", "columns": ["Total"], "rows": [[1]]}],
        }
        assert _request(port, "POST", "/export/xlsx", body) == 200
        assert (tmp_path / "out.xlsx").stat().st_size > 0
    finally:
        engine.kill()
        engine.communicate()


PARENT = """
import os, subprocess, sys
engine = subprocess.Popen([sys.executable, sys.argv[1]], stdin=subprocess.PIPE,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print(engine.pid, flush=True)
sys.stdin.readline()  # the test says when to go
os._exit(0)  # leaves the engine behind, as a crash of the app would
"""


def test_the_engine_stops_when_its_parent_is_gone():
    port = _free_port()
    parent = subprocess.Popen(
        [sys.executable, "-c", PARENT, str(SIDECAR / "server.py")],
        env=_engine_env(port),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    engine_pid = None
    try:
        engine_pid = int(parent.stdout.readline())
        _wait_for_health(port)
        parent.communicate("go\n", timeout=30)
        deadline = time.time() + 20
        while time.time() < deadline:
            try:
                # Windows refuses a closed local port only after about 2 s of retries.
                _request(port, "GET", "/health", timeout=5)
            except urllib.error.HTTPError:
                pass  # something still answers
            except (urllib.error.URLError, OSError) as exc:
                if isinstance(getattr(exc, "reason", exc), ConnectionError):
                    return  # the port refuses connections: the engine is gone
                # a timeout: the engine is still there, only not answering
            time.sleep(0.5)
        raise AssertionError("the engine outlived its parent")
    finally:
        if parent.poll() is None:
            parent.kill()
            parent.communicate()
        if engine_pid is not None:
            try:
                os.kill(engine_pid, signal.SIGTERM)
            except OSError:
                pass


def test_blank_classes_do_not_count(client, text_pdf):
    response = client.post(
        "/classify", headers=AUTH, json={"path": str(text_pdf), "classes": ["a", "  "]}
    )
    assert response.status_code == 400
    assert response.json()["error"] == "Add at least two classes."
