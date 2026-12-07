# drivenet

Splits files into encrypted blocks and spreads them across several Google Drive accounts, so their combined storage works as one private drive. It runs as a website and as a command line tool that share the same vault.

![drivenet](docs/screenshot.png)

## Features

- Files are split into blocks (5 MB by default) and encrypted with AES-256-GCM before they leave your machine. Each file has its own key, and every block is authenticated against its file and position.
- Each upload chooses whether to encrypt and which drives to use. One drive keeps a file whole, a group shares it. Unencrypted files are marked in the list and still have every block checked with SHA-256.
- Rename files and folders, move them between folders by dragging or from a picker, and move them to a different set of drives at any time. Renames and folder moves only change the index. A drive move copies the blocks that are not already on a chosen drive, then deletes the old ones.
- Removing a drive that holds data offers to move its blocks to the remaining drives first. Files pinned to a group stay inside that group where possible, and an interrupted move continues when you run it again.
- Unfinished uploads are journaled in the vault and continue from the last saved block when you upload the same file again.
- Deletes are journaled too, and a clean up action removes blocks that no file refers to.
- A small encrypted vault holds the account list and the file index. A copy lives in every account.
- The vault is locked with your password (scrypt). The password cannot be changed. Files are encrypted with a random master key that the vault stores wrapped by that password.
- The password is asked once per device and never stored or sent. After the first unlock the vault key stays on the device, wrapped by a non-extractable WebCrypto key in IndexedDB, for the time you pick in the settings (this tab, 1, 7 or 30 days, or off).
- One session opens the vault at a time. It holds a short lease and releases it when you lock or quit.
- The website runs in your browser. Python runs inside the page, and the only servers it talks to are Google's.

## Setup

Both programs sign in with the same Google client ID.

1. Create a Google Cloud project and enable the Google Drive API.
2. On the OAuth consent screen choose External, add yourself as a test user, and add the scope `https://www.googleapis.com/auth/drive.appdata`.
3. Create an OAuth client ID of type Web application.
4. Add these authorized JavaScript origins:
   - `http://localhost:8000` for the website
   - `http://localhost:8765` for the command line tool
5. Copy `example.env` to `.env` and set `GOOGLE_CLIENT_ID` to your client ID.

```bash
pip install -r requirements.txt
```

## Website

```bash
python dev_server.py
```

Open `http://localhost:8000`, sign in with Google and unlock or create your vault.

To host it, serve the `web/` folder with a `config.js` that sets `window.APP_CONFIG = { clientId: "..." }` and the headers from `web/_headers`. Add the site's origin to the OAuth client's authorized JavaScript origins.

## Command line

```bash
python main.py
```

It opens your browser to sign in, asks for the vault password, then shows a menu:

```
1> accounts        2> view tree        3> upload files      4> upload folder
5> download file   6> download folder  7> delete file       8> delete folder
9> search          10> settings        11> quit
```

Settings (block size, transfers per drive, password hardening) are stored in the vault and shared with the website. Remote paths look like `/folder/file.txt`.

## Layout

```
web/                  the website
web/core/             the engine, shared by the website and the command line tool
main.py               command line menu
storage_manager.py    connects the command line tool to the engine
account_manager.py    browser sign-in for the command line tool
dev_server.py         local web server
```

## License

MIT. See `LICENSE`. The site serves a privacy policy at `/privacy` and terms at `/terms`.
