"""Read the latest stable release only on an explicit user request."""

from contextlib import closing
import http.client
import json
import re

from . import __version__

_REPO = "huyimu0201-gif/NaiWa-coach"
_URL = f"https://github.com/{_REPO}"
_LIMIT = 128 * 1024


def _version(tag):
    # Official releases use numeric tags, optionally prefixed with v.
    if not isinstance(tag, str) or not re.fullmatch(
        r"[vV]?[0-9]{1,9}(?:\.[0-9]{1,9}){0,2}", tag
    ):
        raise ValueError("Invalid release tag")
    parts = tuple(map(int, tag.lstrip("vV").split(".")))
    return parts + (0,) * (3 - len(parts))


def check_update():
    result = dict(
        current_version=__version__,
        latest_version="",
        has_update=False,
        release_url=f"{_URL}/releases",
        upgrade_cmd=f"pip install --upgrade git+{_URL}.git",
    )
    try:
        # A direct request never follows redirects or retries on another host.
        with closing(http.client.HTTPSConnection("api.github.com", timeout=4)) as conn:
            conn.request(
                "GET",
                f"/repos/{_REPO}/releases/latest",
                headers={
                    "User-Agent": "naiwa-coach",
                    "Accept": "application/vnd.github+json",
                },
            )
            with conn.getresponse() as response:
                if response.status == 404:
                    return dict(result, message="GitHub 暂无正式发布版本。")
                if response.status in (403, 429):
                    return dict(result, message="GitHub 请求受限，请稍后再试。")
                if response.status != 200:
                    return dict(
                        result, message="GitHub 暂时无法提供版本信息，请稍后再试。"
                    )
                if response.length is not None and response.length > _LIMIT:
                    return dict(result, message="GitHub 返回的版本信息过大。")
                body = response.read(_LIMIT)
                if len(body) == _LIMIT and not response.isclosed():
                    return dict(result, message="GitHub 返回的版本信息过大。")
        release = json.loads(body.decode("utf-8"))
        tag = release.get("tag_name") if isinstance(release, dict) else None
        newer = _version(tag) > _version(__version__)
        return dict(
            result,
            latest_version=tag.lstrip("vV"),
            has_update=newer,
            release_url=f"{_URL}/releases/tag/{tag}",
        )
    except (OSError, http.client.HTTPException):
        return dict(result, message="无法连接 GitHub，请检查网络或稍后再试。")
    except (ValueError, RecursionError):
        return dict(result, message="无法识别 GitHub 返回的版本信息。")
