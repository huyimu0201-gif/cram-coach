import http.client
import json
from unittest.mock import MagicMock

import pytest

from cram_coach import updates


@pytest.fixture
def github(monkeypatch):
    connection = MagicMock()
    monkeypatch.setattr(http.client, "HTTPSConnection", connection)
    monkeypatch.setattr(updates, "__version__", "5.9.0")
    response = connection.return_value.getresponse.return_value.__enter__.return_value
    response.status = 200
    response.length = None
    return connection, response


@pytest.mark.parametrize(
    "tag, newer",
    [("v5.10.0", True), ("5.9.0", False), ("v5.9", False), ("4.99.0", False)],
)
def test_update(github, tag, newer):
    connection, response = github
    response.read.return_value = json.dumps(
        {"tag_name": tag, "html_url": "https://example.invalid/"}
    ).encode()
    connection.assert_not_called()
    result = updates.check_update()
    connection.assert_called_once_with("api.github.com", timeout=4)
    conn = connection.return_value
    conn.request.assert_called_once()
    assert conn.request.call_args.args == (
        "GET",
        "/repos/huyimu0201-gif/NaiWa-coach/releases/latest",
    )
    assert conn.request.call_args.kwargs["headers"]["User-Agent"] == "naiwa-coach"
    response.read.assert_called_once_with(128 * 1024)
    conn.close.assert_called_once()
    assert result == {
        "current_version": "5.9.0",
        "latest_version": tag.lstrip("v"),
        "has_update": newer,
        "release_url": f"https://github.com/huyimu0201-gif/NaiWa-coach/releases/tag/{tag}",
        "upgrade_cmd": "pip install --upgrade git+https://github.com/huyimu0201-gif/NaiWa-coach.git",
    }


@pytest.mark.parametrize(
    "status, hint",
    [(404, "暂无"), (403, "受限"), (429, "受限"), (302, "稍后"), (503, "稍后")],
)
def test_update_http_error(github, status, hint):
    connection, response = github
    response.status = status
    result = updates.check_update()
    assert hint in result["message"]
    assert not result["has_update"]
    response.read.assert_not_called()
    connection.return_value.request.assert_called_once()


@pytest.mark.parametrize(
    "error", [OSError, TimeoutError, http.client.BadStatusLine("bad")]
)
def test_update_network_error(github, error):
    connection, _ = github
    connection.return_value.getresponse.side_effect = error
    assert "网络" in updates.check_update()["message"]
    connection.return_value.close.assert_called_once()


@pytest.mark.parametrize(
    "body", [b"\xff", b"oops", b"[]", b"{}", b'{"tag_name":"../5.9"}']
)
def test_update_invalid_release(github, body):
    _, response = github
    response.read.return_value = body
    assert "无法识别" in updates.check_update()["message"]


def test_update_size_limit(github):
    _, response = github
    response.length = 128 * 1024 + 1
    assert "过大" in updates.check_update()["message"]
    response.read.assert_not_called()
    response.length = None
    response.isclosed.return_value = False
    response.read.return_value = b" " * (128 * 1024)
    assert "过大" in updates.check_update()["message"]
    response.read.assert_called_once_with(128 * 1024)
