import json

import js
from pyodide.ffi import to_js
from pyodide.http import pyfetch

from core.app import App

session = None
report = None


async def fetch(method, url, headers, body):
    options = {"method": method, "headers": headers}
    if body is not None:
        options["body"] = body
    response = await pyfetch(url, **options)
    return response.status, await response.bytes()


def _progress(done, total, idx=-1):
    report(done, total, idx)


def start(get_token, on_progress, session_id=None):
    global session, report
    report = on_progress
    session = App(get_token, fetch, session_id or None)


async def create(password, accounts_json):
    await session.create(password, json.loads(accounts_json))


async def open_vault(password, accounts_json):
    await session.unlock(password, json.loads(accounts_json))


async def open_with_key(key, accounts_json):
    await session.unlock_key(key, json.loads(accounts_json))


def export_key():
    return session.export_key()


async def begin_session(mine=""):
    await session.begin(mine or "")


def abandon():
    session.abandon()


async def release():
    await session.release()


async def renew():
    await session.renew()


async def add_account(email):
    await session.add_account(email)


def state():
    return json.dumps(session.state())


async def upload(file, remote_path, options_json=""):
    async def read_at(offset, n):
        buffer = await file.slice(offset, offset + n).arrayBuffer()
        return buffer.to_bytes()

    options = json.loads(options_json) if options_json else {}
    await session.upload(
        read_at, int(file.size), remote_path, _progress, int(file.lastModified),
        options.get("accounts"), options.get("encrypt", True),
    )


async def download(remote_path):
    parts = []
    await session.download(remote_path, lambda data: parts.append(to_js(data)), _progress)
    options = to_js({"type": "application/octet-stream"}, dict_converter=js.Object.fromEntries)
    return js.Blob.new(to_js(parts), options)


async def download_folder(remote_path):
    data = await session.download_folder(remote_path, _progress)
    options = to_js({"type": "application/zip"}, dict_converter=js.Object.fromEntries)
    return js.Blob.new(to_js([to_js(data)]), options)


async def delete_file(remote_path):
    await session.delete_file(remote_path, _progress)


async def delete_folder(remote_path):
    await session.delete_folder(remote_path, _progress)


async def remove_account(email, migrate=False, discard=False):
    return json.dumps(await session.remove_account(email, bool(migrate), _progress, bool(discard)))


async def relocate(paths_json, targets_json):
    return await session.relocate(json.loads(paths_json), json.loads(targets_json), _progress)


async def rename(path, new_name):
    await session.rename(path, new_name)


async def move_items(paths_json, folder):
    await session.move_items(json.loads(paths_json), folder)


async def make_folder(path):
    await session.make_folder(path)


async def verify(deep=False):
    return json.dumps(await session.verify(bool(deep), _progress))


async def quota(accounts_json):
    return json.dumps(await session.quota(json.loads(accounts_json)))


def search(query, exact, use_regex, filter_type):
    return json.dumps(session.search(query, exact, use_regex, filter_type or None))


async def set_settings(values_json):
    await session.set_settings(json.loads(values_json))


async def discard_upload(remote_path):
    await session.discard_upload(remote_path)


async def clean_orphans():
    return await session.clean_orphans()
