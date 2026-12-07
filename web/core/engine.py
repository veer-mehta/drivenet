import asyncio
import hashlib
import inspect
import time

from . import fs_tree
from .blockcrypt import PLAIN, SCHEME, BlockError, new_file_id
from .vault import VaultLocked

CHECKPOINT_BLOCKS = 64
CHECKPOINT_SECONDS = 30


class StorageError(Exception):
    pass


def block_name(owner, idx):
    return f"{owner['fid']}.{idx}"


async def _resolve(value):
    return await value if inspect.isawaitable(value) else value


class Engine:
    def __init__(self, transport, vault, persist):
        self.transport = transport
        self.vault = vault
        self._persist = persist
        self._semaphores = {}
        self._unsaved = 0
        self._saved_at = time.monotonic()

    @property
    def fs(self):
        return self.vault.fs

    def reset_limits(self):
        self._semaphores = {}

    def _limit(self, account):
        if account not in self._semaphores:
            self._semaphores[account] = asyncio.Semaphore(self.vault.settings["transfers"])
        return self._semaphores[account]

    async def _save(self):
        await _resolve(self._persist())
        self._unsaved = 0
        self._saved_at = time.monotonic()

    async def _checkpoint(self, force=False):
        self._unsaved += 1
        if not force and self._unsaved < CHECKPOINT_BLOCKS and time.monotonic() - self._saved_at < CHECKPOINT_SECONDS:
            return
        try:
            await self._save()
        except VaultLocked:
            raise
        except Exception:
            if force:
                raise

    def _get_file(self, remote_path):
        node = fs_tree.get_node(self.fs, remote_path)
        if node is None:
            raise StorageError(f"not found: {remote_path}")
        if node.get("type") != "file":
            raise StorageError(f"not a file: {remote_path}")
        return node

    def _begin(self, remote_path, name, size, stamp, accounts, encrypt):
        pending = self.vault.pending
        block_size = int(self.vault.settings["block_mb"] * 1024 * 1024)
        entry = pending.get(remote_path)
        if (
            entry and entry["size"] == size and entry["stamp"] == stamp
            and entry.get("accounts", accounts) == accounts and entry.get("encrypt", True) == encrypt
        ):
            entry.setdefault("accounts", list(accounts))
            entry.setdefault("encrypt", encrypt)
            return entry
        if entry:
            self.vault.trash.extend(entry["done"].values())
        entry = {
            "fid": new_file_id(),
            "name": name,
            "size": size,
            "stamp": stamp,
            "block_size": block_size,
            "total": (size + block_size - 1) // block_size,
            "accounts": list(accounts),
            "encrypt": encrypt,
            "hashes": {},
            "done": {},
            "started": time.time(),
        }
        pending[remote_path] = entry
        return entry

    async def upload_file(self, read_at, size, remote_path, accounts, progress=None, stamp=0, encrypt=True):
        if not accounts:
            raise StorageError("no accounts available")
        try:
            remote_path = fs_tree.normalize(remote_path)
            fs_tree.check_parents(self.fs, remote_path)
        except ValueError as error:
            raise StorageError(str(error)) from None
        name = remote_path.rsplit("/", 1)[1]
        if not name:
            raise StorageError("a file needs a name")
        existing = fs_tree.get_node(self.fs, remote_path)
        if existing is not None and existing.get("type") != "file":
            raise StorageError(f"{remote_path} is a folder")

        entry = self._begin(remote_path, name, size, stamp, list(accounts), bool(encrypt))
        fid, total, block_size, done = entry["fid"], entry["total"], entry["block_size"], entry["done"]
        placement, encrypted, hashes = entry["accounts"], entry["encrypt"], entry.setdefault("hashes", {})
        await self._checkpoint(force=True)

        async def send_block(idx):
            if str(idx) in done:
                return
            account = placement[idx % len(placement)]
            async with self._limit(account):
                data = await _resolve(read_at(idx * block_size, block_size))
                if len(data) != min(block_size, size - idx * block_size):
                    raise StorageError("the file changed while it was uploading")
                if encrypted:
                    payload = self.vault.cipher.seal(fid, idx, total, data)
                else:
                    payload = data
                    hashes[str(idx)] = hashlib.sha256(data).hexdigest()
                drive_id = await self.transport.upload(
                    account, f"{fid}.{idx}", payload, {"type": "chunk", "order": str(idx)}
                )
            done[str(idx)] = [drive_id, account]
            if progress:
                progress(len(done), total, idx)
            await self._checkpoint()

        if progress:
            for count, saved in enumerate(sorted(done, key=int), 1):
                progress(count, total, int(saved))
        tasks = [asyncio.ensure_future(send_block(i)) for i in range(total)]
        try:
            await asyncio.gather(*tasks)
        except BaseException as error:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            try:
                await self._checkpoint(force=True)
            except Exception:
                pass
            if isinstance(error, VaultLocked) or not isinstance(error, Exception):
                raise
            raise StorageError(
                f"upload stopped at {len(done)} of {total} blocks ({error}). choose the same file again to continue"
            ) from error

        node = {
            "type": "file",
            "name": name,
            "size": size,
            "cipher": SCHEME if encrypted else PLAIN,
            "fid": fid,
            "block_size": block_size,
            "accounts": list(placement),
            "chunks": [done[str(i)] for i in range(total)],
            "timestamp": time.time(),
        }
        if not encrypted:
            node["hashes"] = [hashes[str(i)] for i in range(total)]
        replaced = list(existing.get("chunks", [])) if existing else []
        fs_tree.add_file(self.fs, remote_path, node)
        del self.vault.pending[remote_path]
        self.vault.trash.extend(replaced)
        try:
            await self._save()
        except BaseException:
            self.vault.pending[remote_path] = entry
            for chunk in replaced:
                self.vault.trash.remove(chunk)
            if existing is None:
                fs_tree.remove_node(self.fs, remote_path)
            else:
                fs_tree.add_file(self.fs, remote_path, existing)
            raise
        await self.sweep()

    async def download_file(self, remote_path, write, progress=None, start=0):
        remote_path = fs_tree.normalize(remote_path)
        node = self._get_file(remote_path)
        chunks = node["chunks"]
        total = len(chunks)
        block_size = node["block_size"]
        start = max(0, min(start, total))
        skipped = min(node.get("size", 0), start * block_size)
        written = [0]
        ready = {}
        next_to_write = start
        done = start
        flush_lock = asyncio.Lock()

        async def fetch_block(idx):
            nonlocal next_to_write, done
            drive_id, account = chunks[idx]
            async with self._limit(account):
                raw = await self.transport.download(account, drive_id)
            data = self._decode(node, idx, raw, remote_path)
            async with flush_lock:
                ready[idx] = data
                while next_to_write in ready:
                    block = ready.pop(next_to_write)
                    await _resolve(write(block))
                    written[0] += len(block)
                    next_to_write += 1
                done += 1
            if progress:
                progress(done, total, idx)

        tasks = [asyncio.ensure_future(fetch_block(i)) for i in range(start, total)]
        try:
            await asyncio.gather(*tasks)
        except BaseException:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise
        if written[0] != node.get("size", written[0] + skipped) - skipped:
            raise StorageError(f"{remote_path} came back {written[0] + skipped} bytes, expected {node['size']}")

    def _decode(self, node, idx, raw, label="this file"):
        scheme = node.get("cipher")
        try:
            if scheme == PLAIN:
                if hashlib.sha256(raw).hexdigest() != node["hashes"][idx]:
                    raise BlockError("hash mismatch")
                return raw
            if scheme == SCHEME:
                return self.vault.cipher.open(node.get("fid"), idx, len(node["chunks"]), raw)
            raise BlockError("unsupported format")
        except BlockError:
            raise StorageError(f"block {idx + 1} of {label} failed its integrity check") from None

    async def verify(self, deep=False, progress=None):
        accounts = list(self.vault.accounts)
        listings = await asyncio.gather(*(self.transport.list_chunks(a) for a in accounts), return_exceptions=True)
        listed = {a: set(ids) for a, ids in zip(accounts, listings) if not isinstance(ids, BaseException)}
        unreachable = [a for a in accounts if a not in listed]
        problems, jobs, checked = {}, [], 0
        for path, node in fs_tree.iter_files(self.fs["root"]):
            for idx, (drive_id, account) in enumerate(node["chunks"]):
                if account not in listed:
                    continue
                checked += 1
                if drive_id not in listed[account]:
                    problems.setdefault(path, {"missing": [], "damaged": []})["missing"].append(idx + 1)
                elif deep:
                    jobs.append((path, node, idx, drive_id, account))
        done = 0

        async def inspect_block(job):
            nonlocal done
            path, node, idx, drive_id, account = job
            try:
                async with self._limit(account):
                    raw = await self.transport.download(account, drive_id)
                self._decode(node, idx, raw)
            except StorageError:
                problems.setdefault(path, {"missing": [], "damaged": []})["damaged"].append(idx + 1)
            except Exception:
                problems.setdefault(path, {"missing": [], "damaged": []})["missing"].append(idx + 1)
            done += 1
            if progress:
                progress(done, len(jobs), idx)

        await asyncio.gather(*(inspect_block(job) for job in jobs))
        return {
            "checked": checked,
            "deep": bool(deep),
            "unreachable": unreachable,
            "problems": [{"path": p, **{k: sorted(v) for k, v in found.items()}} for p, found in sorted(problems.items())],
        }

    def lose_account(self, account):
        lost, survivors, own = [], [], []
        for path, node in list(fs_tree.iter_files(self.fs["root"])):
            if any(owner == account for _, owner in node["chunks"]):
                fs_tree.remove_node(self.fs, path)
                lost.append(path)
                for chunk in node["chunks"]:
                    (own if chunk[1] == account else survivors).append(chunk)
        for path, entry in list(self.vault.pending.items()):
            if any(owner == account for _, owner in entry["done"].values()):
                del self.vault.pending[path]
                lost.append(path)
                for chunk in entry["done"].values():
                    (own if chunk[1] == account else survivors).append(chunk)
        own += [chunk for chunk in self.vault.trash if chunk[1] == account]
        self.vault.trash = [chunk for chunk in self.vault.trash if chunk[1] != account] + survivors
        return lost, own

    async def _purge(self, chunks, progress=None):
        total = len(chunks)
        done = 0

        async def drop(idx, chunk):
            nonlocal done
            drive_id, account = chunk
            async with self._limit(account):
                await self.transport.delete(account, drive_id)
            done += 1
            if progress:
                progress(done, total, idx)

        outcomes = await asyncio.gather(*(drop(i, c) for i, c in enumerate(chunks)), return_exceptions=True)
        gone = [c for c, outcome in zip(chunks, outcomes) if not isinstance(outcome, BaseException)]
        self.vault.trash = [c for c in self.vault.trash if c not in gone]
        return total - len(gone)

    async def sweep(self, extra=()):
        return await self._purge(list(self.vault.trash) + list(extra))

    async def _retire(self, chunks, restore):
        self.vault.trash.extend(chunks)
        try:
            await self._save()
        except BaseException:
            for chunk in chunks:
                self.vault.trash.remove(chunk)
            restore()
            raise

    async def delete_file(self, remote_path, progress=None):
        remote_path = fs_tree.normalize(remote_path)
        node = self._get_file(remote_path)
        fs_tree.remove_node(self.fs, remote_path)
        await self._retire(node["chunks"], lambda: fs_tree.add_file(self.fs, remote_path, node))
        await self._purge(node["chunks"], progress)

    async def delete_folder(self, remote_path, progress=None):
        remote_path = fs_tree.normalize(remote_path)
        node = fs_tree.get_node(self.fs, remote_path)
        if node is None:
            raise StorageError(f"not found: {remote_path}")
        if node.get("type") != "dir":
            raise StorageError(f"not a folder: {remote_path}")
        if remote_path == "/":
            raise StorageError("refusing to delete the root folder")

        chunks = [chunk for _, file in fs_tree.iter_files(node, remote_path) for chunk in file["chunks"]]
        abandoned = {p: e for p, e in self.vault.pending.items() if p.startswith(remote_path + "/")}
        for path in abandoned:
            del self.vault.pending[path]
            chunks += list(abandoned[path]["done"].values())
        parent, name = remote_path.rsplit("/", 1)
        siblings = fs_tree.get_node(self.fs, parent or "/")["children"]
        siblings.pop(name)

        def restore():
            siblings[name] = node
            self.vault.pending.update(abandoned)

        await self._retire(chunks, restore)
        await self._purge(chunks, progress)

    async def discard_pending(self, remote_path):
        entry = self.vault.pending.get(remote_path)
        if entry is None:
            raise StorageError(f"no unfinished upload for {remote_path}")
        del self.vault.pending[remote_path]
        chunks = list(entry["done"].values())
        await self._retire(chunks, lambda: self.vault.pending.__setitem__(remote_path, entry))
        await self._purge(chunks)

    async def _move_blocks(self, jobs, progress=None):
        total, finished = len(jobs), 0

        async def move(job):
            nonlocal finished
            slot, key, name, idx, source, target = job
            old_id = slot[key][0]
            async with self._limit(source):
                raw = await self.transport.download(source, old_id)
            async with self._limit(target):
                new_id = await self.transport.upload(target, name, raw, {"type": "chunk", "order": str(idx)})
            slot[key] = [new_id, target]
            self.vault.trash.append([old_id, source])
            finished += 1
            if progress:
                progress(finished, total, idx)
            await self._checkpoint()

        tasks = [asyncio.ensure_future(move(job)) for job in jobs]
        try:
            await asyncio.gather(*tasks)
        except BaseException as error:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            try:
                await self._checkpoint(force=True)
            except Exception:
                pass
            if isinstance(error, VaultLocked) or not isinstance(error, Exception):
                raise
            raise StorageError(f"moved {finished} of {total} blocks, then stopped ({error}). try again to continue") from error
        return total

    async def migrate(self, account, remaining, progress=None):
        jobs, touched = [], []
        for _, node in fs_tree.iter_files(self.fs["root"]):
            allowed = [a for a in node.get("accounts", []) if a in remaining] or list(remaining)
            moving = [i for i, (_, owner) in enumerate(node["chunks"]) if owner == account]
            for i in moving:
                jobs.append((node["chunks"], i, block_name(node, i), i, account, allowed[len(jobs) % len(allowed)]))
            if moving:
                touched.append((node, allowed))
        for entry in self.vault.pending.values():
            allowed = [a for a in entry.get("accounts", []) if a in remaining] or list(remaining)
            entry["accounts"] = allowed
            for key, (_, owner) in list(entry["done"].items()):
                if owner == account:
                    jobs.append((entry["done"], key, block_name(entry, key), int(key), account, allowed[len(jobs) % len(allowed)]))
        total = await self._move_blocks(jobs, progress)
        for node, allowed in touched:
            node["accounts"] = allowed
        await self._save()
        return total

    def _unfinished_under(self, path):
        return any(p == path or p.startswith(path + "/") for p in self.vault.pending)

    async def relink(self, pairs):
        pairs = [(fs_tree.normalize(src), fs_tree.normalize(dst)) for src, dst in pairs]
        pairs = [(src, dst) for src, dst in pairs if src != dst]
        taken = set()
        for src, dst in pairs:
            if src == "/" or dst == "/":
                raise StorageError("the root folder cannot be renamed or moved")
            if fs_tree.get_node(self.fs, src) is None:
                raise StorageError(f"not found: {src}")
            if dst.startswith(src + "/"):
                raise StorageError("a folder cannot be moved into itself")
            if dst in taken or fs_tree.get_node(self.fs, dst) is not None or self._unfinished_under(dst):
                raise StorageError(f"{dst} already exists")
            if self._unfinished_under(src):
                raise StorageError(f"finish or discard the unfinished upload in {src} first")
            fs_tree.check_parents(self.fs, dst)
            taken.add(dst)
        applied = []
        for src, dst in pairs:
            node = fs_tree.remove_node(self.fs, src)
            fs_tree.add_file(self.fs, dst, node)
            old = node.get("name")
            if old is not None:
                node["name"] = dst.rsplit("/", 1)[1]
            applied.append((src, dst, node, old))
        try:
            await self._save()
        except BaseException:
            for src, dst, node, old in reversed(applied):
                fs_tree.remove_node(self.fs, dst)
                fs_tree.add_file(self.fs, src, node)
                if old is not None:
                    node["name"] = old
            raise

    async def make_folder(self, remote_path):
        remote_path = fs_tree.normalize(remote_path)
        if remote_path == "/" or fs_tree.get_node(self.fs, remote_path) is not None or self._unfinished_under(remote_path):
            raise StorageError(f"{remote_path} already exists")
        fs_tree.check_parents(self.fs, remote_path)
        fs_tree.add_file(self.fs, remote_path, {"type": "dir", "children": {}})
        try:
            await self._save()
        except BaseException:
            fs_tree.remove_node(self.fs, remote_path)
            raise

    async def relocate(self, remote_paths, targets, progress=None):
        targets = list(targets)
        nodes = []
        for path in remote_paths:
            path = fs_tree.normalize(path)
            node = fs_tree.get_node(self.fs, path)
            if node is None:
                raise StorageError(f"not found: {path}")
            nodes += [node] if node.get("type") == "file" else [file for _, file in fs_tree.iter_files(node, path)]
        jobs = []
        for node in nodes:
            load = {t: sum(1 for _, owner in node["chunks"] if owner == t) for t in targets}
            for i, (_, owner) in enumerate(node["chunks"]):
                if owner not in load:
                    target = min(targets, key=load.__getitem__)
                    load[target] += 1
                    jobs.append((node["chunks"], i, block_name(node, i), i, owner, target))
        total = await self._move_blocks(jobs, progress)
        for node in nodes:
            node["accounts"] = list(targets)
        await self._save()
        return total

    def forget_account(self, account, remaining):
        for _, node in fs_tree.iter_files(self.fs["root"]):
            if "accounts" in node:
                node["accounts"] = [a for a in node["accounts"] if a != account] or list(remaining)
        for entry in self.vault.pending.values():
            entry["accounts"] = [a for a in entry.get("accounts", []) if a != account] or list(remaining)

    def _referenced(self):
        held = {(drive_id, account) for _, node in fs_tree.iter_files(self.fs["root"]) for drive_id, account in node["chunks"]}
        held.update((drive_id, account) for entry in self.vault.pending.values() for drive_id, account in entry["done"].values())
        held.update((drive_id, account) for drive_id, account in self.vault.trash)
        return held

    async def clean_orphans(self, accounts):
        await self._save()
        held = self._referenced()
        found = await asyncio.gather(*(self.transport.list_chunks(a) for a in accounts), return_exceptions=True)
        stray = [
            [drive_id, account]
            for account, ids in zip(accounts, found) if not isinstance(ids, BaseException)
            for drive_id in ids if (drive_id, account) not in held
        ]
        await self._purge(stray)
        return len(stray)
