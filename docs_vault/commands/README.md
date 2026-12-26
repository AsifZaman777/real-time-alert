# Command vault

Copy a command from here instead of remembering it. **Assignment** and **production** run on the same server but are separate.

| | Assignment | Production |
|---|---|---|
| Git branch | `assignment/data-mining` | `main` |
| Deploy script | `deploy_assignment.sh` | `deploy.sh` |
| Server folder | `~/real-time-alert-assignment` | `~/real-time-alert` |
| Services | `bigwarn-assignment-*` | `bigwarn-*` |
| Data | Server disk | Server disk for 2 days, then R2 |

## Set up each new terminal

The commands below use these shortcuts, so run this first:

```bash
cd /Users/sabihakhairohi/Projects/news-alert/real-time-alert
KEY=~/Downloads/bigwarn-vm_key.pem
SERVER=asifdev777@172.198.62.94
```

Check which branch you are on before you deploy:

```bash
git rev-parse --abbrev-ref HEAD
```

---

## 1. Assignment: use these now

### Deploy backend changes
Needed only after changing code in `backend/`. Do not run it while someone is scanning.
```bash
git checkout assignment/data-mining
./backend/deploy_assignment.sh --check
./backend/deploy_assignment.sh $SERVER $KEY
```

### Check that it is running
```bash
ssh -i $KEY $SERVER "sudo systemctl status bigwarn-assignment-scraper bigwarn-assignment-api bigwarn-assignment-tunnel --no-pager"
```

### Check that data is being saved
"Running" does not prove that data is saved. Run this twice, a few minutes apart: the news count should grow. The scan file appears after the first scan of the day.
```bash
ssh -i $KEY $SERVER "wc -l ~/real-time-alert-assignment/backend/data/logs/*.jsonl ~/real-time-alert-assignment/backend/data/crowd/*.jsonl"
```

### Watch live logs (stop with Ctrl+C)
```bash
ssh -i $KEY $SERVER "sudo journalctl -u bigwarn-assignment-scraper -f"
```

### Get the address for the phone app
```bash
ssh -i $KEY $SERVER "sudo journalctl -u bigwarn-assignment-tunnel --no-pager | grep -oE 'https://[a-zA-Z0-9.-]+\.trycloudflare\.com' | tail -n 1"
```

### Build the BigWarn Study phone app
Needs about 5 GB of free disk. Rebuild whenever the address changes.
```bash
./mobile/build_assignment_apk.sh https://ADDRESS-FROM-ABOVE
```
The app is saved as `~/Downloads/bigwarn-assignment.apk`.

### Release the Study app on the website
Copies the built app to the download page of this branch. Pushing makes Vercel publish it.
```bash
cp ~/Downloads/bigwarn-assignment.apk frontend/public/downloads/bigwarn-study.apk
git add frontend/public/downloads/bigwarn-study.apk
git commit -m "Release BigWarn Study app"
git push origin assignment/data-mining
```

### Every evening while collecting
This copies the new data to the laptop, cleans it, then shows which areas still need visits.
```bash
cd dataset/bigwarn_dhaka_crowd_news
python3 src/collect.py $SERVER
./run_all.sh --from-private
python3 src/progress.py
cd ../..
```

### After both people finish labelling
```bash
(cd dataset/bigwarn_dhaka_crowd_news && python3 src/agreement.py)
```

---

## 2. Production: use these only from `main`

### Deploy
First save the crowd scans. The `deploy.sh` on `main` deletes scan files on the server that are not on this laptop. The last line brings you back to the assignment.
```bash
mkdir -p ~/bigwarn-crowd-backup
scp -i $KEY "${SERVER}:real-time-alert/backend/data/crowd/*.jsonl" ~/bigwarn-crowd-backup/
git checkout main
./backend/deploy.sh $SERVER $KEY
git checkout assignment/data-mining
```

### Check that it is running
```bash
ssh -i $KEY $SERVER "sudo systemctl status bigwarn-scraper bigwarn-api bigwarn-tunnel --no-pager"
```

### Check that news is being saved
Today's file should be listed and growing.
```bash
ssh -i $KEY $SERVER "ls -la ~/real-time-alert/backend/data/logs/"
```

### Watch live logs (stop with Ctrl+C)
```bash
ssh -i $KEY $SERVER "sudo journalctl -u bigwarn-scraper -f"
```

### Restart after a problem
```bash
ssh -i $KEY $SERVER "sudo systemctl restart bigwarn-scraper bigwarn-api"
```

### Get the address
```bash
ssh -i $KEY $SERVER "sudo journalctl -u bigwarn-tunnel --no-pager | grep -oE 'https://[a-zA-Z0-9.-]+\.trycloudflare\.com' | tail -n 1"
```

---

## 3. Do not run

| Command or action | Why |
|---|---|
| `deploy.sh` for the assignment | It replaces **production**. The assignment branch blocks it. |
| `systemctl restart` on `bigwarn-tunnel` or `bigwarn-assignment-tunnel` | The address changes, and every phone app built with the old one stops working. |
| `git clean -fdx` or "Discard all changes" in VS Code | It can delete the dataset and labelling sheets. Git has no copy of them. |
| `git add -f` on anything in `dataset/` | It would publish private scan data. |
| Clearing all of R2 from the admin page | By default it also deletes the file the production scraper is writing, so news is lost until the scraper restarts. |
| `git branch -D assignment/data-mining` before the steps below | The assignment code would be lost. |

---

## 4. When the assignment is over

Only after your final marks:

1. Run `collect.py` one last time.
2. Copy the whole `dataset/` folder to an external drive or Google Drive.
3. Bring the bug fixes over to `main`.
4. Stop the assignment server. Its data stay on the server.
   ```bash
   ssh -i $KEY $SERVER "sudo systemctl disable --now bigwarn-assignment-scraper bigwarn-assignment-api bigwarn-assignment-tunnel"
   ```
5. Delete the branch.
