import asyncio
import io
import re
import zipfile

from . import fs_tree, settings as settings_module
from .drive_rest import DriveApi, FetchTransport, FetchVaultStorage
from .engine import Engine, StorageError
from .vault_sync import VaultSync

FOLDER_ZIP_LIMIT = 500 * 1024 * 1024


class App:
    def __init__(self, get_token, fetch, session=None):
        api = DriveApi(get_token, fetch)
        self.transport = FetchTransport(api)
        self.sync = VaultSync(FetchVaultStorage(api), session)
        self.vault = None
        self.engine = None

    def _start(self):
        self.engine = Engine(self.transport, self.vault, self._persist)

    async def _persist(self):
        await self.sync.save(self.vault)

    async def create(self, password, accounts):
        self.vault = await self.sync.create(password, list(accounts))
        self._start()

    async def unlock(self, password, accounts):
        self.vault = await self.sync.unlock(password, list(accounts))
        self._start()

    async def unlock_key(self, master_key, accounts):
        self.vault = await self.sync.unlock_with_key(master_key.encode("ascii"), list(accounts))
        self._start()

    def export_key(self):
        return self.vault.master_key.decode("ascii")

    async def begin(self, mine=""):
        await self.sync.begin(self.vault, mine)
        try:
            await self.engine.sweep()
        except Exception:
            pass

    def abandon(self):
        self.vault = None
        self.engine = None

    async def renew(self):
        await self.sync.save(self.vault)

    async def release(self):
        await self.sync.release(self.vault)
        self.vault = None
        self.engine = None

    async def add_account(self, account):
        if account not in self.vault.accounts:
            self.vault.accounts.append(account)
            await self.sync.save(self.vault)

    async def remove_account(self, account, migrate=False, progress=None, discard=False):
        if account not in self.vault.accounts:
            raise StorageError(f"{account} is not in this vault")
        if len(self.vault.accounts) == 1:
            raise StorageError("a vault needs at least one account")
        remaining = [a for a in self.vault.accounts if a != account]
        lost, own = [], []
        if discard:
            lost, own = self.engine.lose_account(account)
        else:
            await self.engine.sweep()
            held = self.state()["usage"].get(account, 0)
            if held and not migrate:
                raise StorageError(f"{account} still holds {held} blocks. move them to the other drives or delete those files first")
            if held:
                await self.engine.migrate(account, remaining, progress)
                await self.engine.sweep()
            if any(owner == account for _, owner in self.vault.trash):
                raise StorageError(f"{account} still has blocks waiting to be deleted. try again in a moment")
        try:
            await self.sync.storage.delete(account)
        except Exception as error:
            if not discard:
                raise StorageError(f"connect {account} first so its copy of the vault can be removed ({error})") from None
        self.vault.accounts.remove(account)
        self.engine.forget_account(account, remaining)
        await self.sync.save(self.vault)
        if discard:
            await self.engine.sweep(own)
        return lost

    async def relocate(self, paths, targets, progress=None):
        unknown = set(targets) - set(self.vault.accounts)
        if not targets or unknown:
            raise StorageError("choose at least one drive in this vault")
        chosen = [a for a in self.vault.accounts if a in set(targets)]
        moved = await self.engine.relocate(paths, chosen, progress)
        await self.engine.sweep()
        return moved

    async def rename(self, path, new_name):
        if not new_name or "/" in new_name:
            raise StorageError("enter a name without slashes")
        path = fs_tree.normalize(path)
        await self.engine.relink([(path, path.rsplit("/", 1)[0] + "/" + new_name)])

    async def move_items(self, paths, folder):
        folder = fs_tree.normalize(folder)
        node = fs_tree.get_node(self.vault.fs, folder)
        if node is None or node.get("type") != "dir":
            raise StorageError(f"not a folder: {folder}")
        await self.engine.relink([(path, folder.rstrip("/") + "/" + fs_tree.normalize(path).rsplit("/", 1)[1]) for path in paths])

    async def make_folder(self, path):
        await self.engine.make_folder(path)

    async def quota(self, accounts):
        accounts = [a for a in accounts if a in self.vault.accounts]
        found = await asyncio.gather(*(self.transport.quota(a) for a in accounts), return_exceptions=True)
        return {a: q for a, q in zip(accounts, found) if not isinstance(q, BaseException)}

    async def verify(self, deep=False, progress=None):
        return await self.engine.verify(deep, progress)

    def state(self):
        fs = self.vault.fs
        usage = {account: 0 for account in self.vault.accounts}
        files = []
        for path, node in fs_tree.iter_files(fs["root"]):
            files.append({"path": path, "size": node.get("size", 0), "encrypted": fs_tree.is_encrypted(node)})
            for _, account in node["chunks"]:
                usage[account] = usage.get(account, 0) + 1
        unfinished = []
        for path, entry in self.vault.pending.items():
            for _, account in entry["done"].values():
                usage[account] = usage.get(account, 0) + 1
            unfinished.append({
                "path": path, "size": entry["size"], "stamp": entry["stamp"],
                "done": len(entry["done"]), "total": entry["total"],
                "accounts": entry.get("accounts"), "encrypt": entry.get("encrypt", True),
            })
        return {
            "accounts": list(self.vault.accounts),
            "files": files,
            "usage": usage,
            "tree": fs_tree.outline(fs["root"]),
            "settings": dict(self.vault.settings),
            "limits": {key: list(bounds) for key, bounds in settings_module.LIMITS.items()},
            "unfinished": unfinished,
        }

    async def set_settings(self, values):
        self.vault.settings = settings_module.clean(values, self.vault.settings)
        self.engine.reset_limits()
        await self.sync.save(self.vault)

    async def discard_upload(self, remote_path):
        await self.engine.discard_pending(remote_path)

    async def clean_orphans(self):
        return await self.engine.clean_orphans(self.vault.accounts)

    def search(self, query, exact=False, use_regex=False, filter_type=None):
        try:
            found = fs_tree.search(self.vault.fs, query, exact, use_regex, filter_type)
        except re.error as exc:
            raise ValueError(f"invalid pattern: {exc}") from None
        return [{"path": r["path"], "name": r["name"], "type": r["type"], "size": r["size"]} for r in found]

    async def upload(self, read_at, size, remote_path, progress=None, stamp=0, accounts=None, encrypt=True):
        if accounts:
            unknown = set(accounts) - set(self.vault.accounts)
            if unknown:
                raise StorageError(f"not a drive in this vault: {', '.join(sorted(unknown))}")
            chosen = [a for a in self.vault.accounts if a in set(accounts)]
        else:
            chosen = list(self.vault.accounts)
        await self.engine.upload_file(read_at, size, remote_path, chosen, progress, stamp, bool(encrypt))

    async def download(self, remote_path, write, progress=None, start=0):
        await self.engine.download_file(remote_path, write, progress, start)

    async def download_folder(self, remote_path, progress=None):
        remote_path = fs_tree.normalize(remote_path)
        node = fs_tree.get_node(self.vault.fs, remote_path)
        if node is None or node.get("type") != "dir":
            raise StorageError(f"not a folder: {remote_path}")
        base = remote_path.rstrip("/")
        files = list(fs_tree.iter_files(node, base))
        if not files:
            raise StorageError("the folder is empty")
        if sum(file.get("size", 0) for _, file in files) > FOLDER_ZIP_LIMIT:
            raise StorageError("this folder is over 500 MB. download its files one at a time")
        parent = base.rsplit("/", 1)[0]
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_STORED) as archive:
            for path, _ in files:
                parts = []
                await self.engine.download_file(path, parts.append, progress)
                archive.writestr(path[len(parent) + 1:], b"".join(parts))
        return buffer.getvalue()

    async def delete_file(self, remote_path, progress=None):
        await self.engine.delete_file(remote_path, progress)

    async def delete_folder(self, remote_path, progress=None):
        await self.engine.delete_folder(remote_path, progress)
