# Collection plan

The number targets are our suggestions for a balanced dataset. The rubric itself asks only for at least 1,000 records.

## Before the first scan
1. Teacher approves `protocol_DRAFT.md`. Fill it in, then save the signed copy as `protocol.pdf`.
2. Every phone owner signs `../ethics/consent_template.md`.
3. Deploy this branch beside production with `backend/deploy_assignment.sh` (never `deploy.sh`, which replaces production). Its data stay on the server disk, so the cloud limit does not apply and nothing needs clearing. Then build the phone app with `EXPO_PUBLIC_BIGWARN_FEED_URL` set to the assignment address, or scans will still go to production.
4. Put the first collection day in `collection_window.json`, for example `"start": "2026-12-28"`. Earlier data are then left out of the dataset.
5. Pilot: collect 5-10% of the target, run the steps under "Every evening", and write down what you changed.

## Each visit
- Keep the app open for **2 minutes**, then move on. A longer stay adds near-identical scans, not new information.
- Visit each area **at least 5 times**, at **2 or more times of day**, on weekdays and on Friday or Saturday.
- Include quiet, moderate and crowded places. Aim for 16 or more areas.
- Use at least 2 phones. No phone should make more than 60% of the scans.
- Avoid scanning at home. It adds little and shows where you live.

## Every evening
```
python3 src/collect.py user@server
./run_all.sh --from-private
python3 src/progress.py
```
Write any change from the protocol in `deviations.csv` the same day.

## After the last day
1. Set `"end"` in `collection_window.json` and rebuild.
2. Run `src/make_labelling_sheets.py`. The present sheets come from the trial data, and existing sheets are never overwritten, so move them away first. Two people then label the new ones.
3. Update the numbers written in `README.md`, `datasheet.md`, `deviations.csv` and the text cells of `src/eda.ipynb`. They describe the trial data from 11-26 December.
