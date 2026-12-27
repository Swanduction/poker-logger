# Running the live app

The live app is its own copy of the code, run by a systemd user service in WSL. Changing the development checkout doesn't change it: only `scripts/live/update` does, and it builds what is on GitHub.

| What | Where |
|---|---|
| Live folder | `~/apps/poker-logger`: a clone, the running release and the one that ran before it, and `current`, a link to the running one |
| Settings | `~/.config/poker-logger/live.env` |
| Service | `poker-logger`, on 127.0.0.1 port 4310 |

Run the WSL commands from the development checkout, `~/code/poker-logger`, in a normal WSL shell (the scripts need Node and pnpm).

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

## Connect your Google Sheet

Until you do this, the app shows made-up data. It needs the Google Cloud project with the **Google Sheets API** turned on, and a service account (a robot Google account) for the live app, here called `poker-logger-live`.

1. In Google Sheets, open your sheet and choose **File → Version history → Name current version**. Call it `Before poker-logger`, so that you can go back to it.
2. Check that the app will find its way around the sheet:

   | Tab | Row 1 |
   |---|---|
   | `Sessions + Summary` | A1 `Date`, B1 `Duration (hrs)`, C1 `Amount` |
   | `Withdrawals/Deposits` | A1 `Date`, B1 `Amount` |

   The Sessions must be in a Google Sheets table named `Sessions` that starts in column A, and the smoothing rate in column K beside the label `EWMA Smoothing Rate` in column J. The app checks the tabs, their row 1 and the smoothing rate each time it loads, and the table when you add a Session. If one isn't right it says what to put right, and it never guesses which column is which.
3. In [Google Cloud Console](https://console.cloud.google.com/), under **IAM & Admin → Service Accounts → poker-logger-live → Keys**, choose **Add key → Create new key → JSON**. It downloads once.
4. In WSL, move the key beside your settings and let nobody else read it. Fill in your Windows user name and the file's name:

   ```sh
   mv "/mnt/c/Users/<you>/Downloads/<file>.json" ~/.config/poker-logger/live-key.json
   chmod 600 ~/.config/poker-logger/live-key.json
   ```

   Moving it leaves no copy in Downloads. Whoever has this file can change your sheet, so never paste what is in it anywhere. If it gets out or is lost, delete the key in the console and make another.
5. In Google Sheets, choose **Share** and add the account's email address as **Editor**. The address is on the account's page in the console.
6. Add the settings by hand: `scripts/live/install` never changes a settings file that is already there. In `~/.config/poker-logger/live.env`, take out the line `POKER_LOGGER_SHEET=fake` and add these three:

   ```sh
   POKER_LOGGER_SHEET=google
   POKER_LOGGER_SHEET_ID=<the ID>
   POKER_LOGGER_GOOGLE_KEY_FILE=/home/<you>/.config/poker-logger/live-key.json
   ```

   The ID is the long part of the sheet's address, between `/d/` and `/edit`. The key's path must be written out from `/`: `~` doesn't work there. `echo ~/.config/poker-logger/live-key.json` prints it, with your WSL user name.
7. Restart the app: `systemctl --user restart poker-logger`.

Then open it on the phone. "Made-up data" is gone, and the all-time Profit, hours, Hourly Rate, BB/hour and Bankroll are the sheet's own. If it says what is wrong instead, put that right and tap **Try again**. If it doesn't open at all, see its log under **Look at it**.

Good to know:

- An entry you made while the app showed made-up data can't reach your sheet: **Retry** says why, and you can discard it.
- An entry you saved before the app had loaded anything doesn't say which sheet it is for. If the phone still holds it, the app asks whether it is for your own sheet, also when you edit it. Tap **Yes, save it** only if it is real; otherwise discard it.
- You can go on typing in the sheet yourself, but not while a save is under way. Something typed in the same cell in that moment can be overwritten, by a new row or by a correction. After a save with no answer, the moment lasts three minutes.

To go back to made-up data, set `POKER_LOGGER_SHEET=fake` again and restart the app. The other two settings may stay. Your sheet keeps everything that was saved.

## Update

```sh
scripts/live/update
```

It builds the newest `main` beside the running release, switches to it, checks that it answers and prints the commit it left running. To build something else, name a branch on GitHub, a tag or a commit: `scripts/live/update --ref <ref>`.

The phone uses the new version the next time the app is opened there with a connection; entries kept on the phone stay.

When it fails it says which step failed. The release that was running keeps running, or is put back if the new one doesn't answer. Ctrl-C is safe too. If an update is killed outright, or WSL shuts down during one, the next update first goes back to the last release that answered, unless the new one answers by then. If the fetch fails every time, it prints how to make a new clone. `scripts/live/update --help` lists the time limits.

An update restarts the app, so what **Change a setting** says about saves holds for it too.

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

**Don't restart or update the app while a save is under way.** If it happened, or if a save had no answer shortly before, wait three minutes before you save that entry again. Google can still write it for about that long. The app holds back every later save until then, but a restart makes it forget to, and the same entry could end up in your sheet twice.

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

3. `~/.config/poker-logger` holds your settings and, once your sheet is connected, the key to it. Look at what is in it before you delete it: `ls ~/.config/poker-logger`. Then delete the key in Google Cloud Console too, and take the account's address off your sheet under **Share**.
4. If nothing else of yours needs to run without a WSL window: `loginctl disable-linger`.

Your Google Sheet is not part of any of this and is left as it is.
