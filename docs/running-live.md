# Running the live app

The live app is its own copy of the code, run by a systemd user service in WSL. Changing the development checkout doesn't change it: only `scripts/live/update` does, and it builds what is on GitHub.

| What | Where |
|---|---|
| Live folder | `~/apps/poker-logger`: a clone, the running release and the one that ran before it, and `current`, a link to the running one |
| Settings | `~/.config/poker-logger/live.env` |
| Service | `poker-logger`, on 127.0.0.1 port 4310 |

Run the WSL commands from the development checkout, `~/code/poker-logger`, in a normal WSL shell (the scripts need Node and pnpm).

**Before the app is merged to `main`** (while `~/code/poker-logger/scripts/live` doesn't exist), run them from the spec branch's checkout, `/home/skhutch/code/poker-logger/.claude/worktrees/PL-1`, and add `--ref PL-1` to every update: `scripts/live/update --ref PL-1`. Once it is merged, drop both.

## Install

1. In WSL, prepare the folder, the settings file and the service:

   ```sh
   scripts/live/install
   ```

2. If it prints a `loginctl enable-linger` command, run that once. Without it the app stops whenever no WSL window is open.
3. Open `~/.config/poker-logger/live.env` and set `POKER_LOGGER_LOGIN` to your Tailscale login, exactly as Tailscale shows it. The app won't start without it.
4. Build and start the app: see **Update**.
5. Start WSL with Windows. In WSL, print the script's Windows path:

   ```sh
   wslpath -w scripts/live/windows-startup.ps1
   ```

   In Windows PowerShell, put that path in place of `<path>`. The first command only shows the task it would register; the second registers and starts it:

   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File "<path>" -Print
   powershell.exe -ExecutionPolicy Bypass -File "<path>"
   ```

6. In Windows PowerShell, let your own Tailscale devices reach the app over HTTPS:

   ```powershell
   tailscale serve --bg 4310
   ```

Running `scripts/live/install` again is safe: it keeps your settings. Run it again after upgrading Node, then restart the service, because the service names the Node it was installed with.

## Update

```sh
scripts/live/update
```

It builds the newest `main` beside the running release, switches to it, checks that it answers and prints the commit it left running. To build something else, name a branch on GitHub, a tag or a commit: `scripts/live/update --ref <ref>`.

The phone uses the new version the next time the app is opened there with a connection; entries kept on the phone stay.

When it fails it says which step failed. The release that was running keeps running, or is put back if the new one doesn't answer. Ctrl-C is safe too. If an update is killed outright, or WSL shuts down during one, the next update first goes back to the last release that answered. `scripts/live/update --help` lists the time limits.

## Look at it

```sh
systemctl --user status poker-logger                    # is it running?
git -C ~/apps/poker-logger/current log -1 --oneline     # which commit?
journalctl --user -u poker-logger -n 50                 # its log; add -f to follow it
loginctl show-user "$USER" --property=Linger            # Linger=yes: it runs with no window open
```

## Change a setting

Edit `~/.config/poker-logger/live.env`, then:

```sh
systemctl --user restart poker-logger
```

## Stop

```sh
systemctl --user stop poker-logger             # until WSL next starts, or you start it
systemctl --user start poker-logger
systemctl --user disable --now poker-logger    # stays off, also after a restart
systemctl --user enable --now poker-logger     # undoes that
```

## Remove everything

1. In Windows PowerShell, stop Tailscale passing requests on, and remove the startup task (`<path>` as in **Install**):

   ```powershell
   tailscale serve --https=443 off
   powershell.exe -ExecutionPolicy Bypass -File "<path>" -Remove
   ```

2. In WSL, remove the service and the live folder:

   ```sh
   systemctl --user disable --now poker-logger
   rm ~/.config/systemd/user/poker-logger.service
   systemctl --user daemon-reload
   rm -rf ~/apps/poker-logger
   ```

3. `~/.config/poker-logger` holds your settings. Look at what is in it before you delete it: `ls ~/.config/poker-logger`.
4. If nothing else of yours needs to run without a WSL window: `loginctl disable-linger`.

Your Google Sheet is not part of any of this and is left as it is.
