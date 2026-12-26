# BigWarn Dhaka crowd scans and disruption news

Original data collected by the group in Dhaka, 11–26 December 2026.

| File in `data/processed/` | One row is | Rows |
|---|---|---|
| `crowd_scans.csv` (**primary**) | one phone scan of nearby devices | 3,159 |
| `train.csv`, `test.csv` | the same scans, split by visit | 2,627 / 532 |
| `crowd_area_hourly.csv` | one area in one hour | see file |
| `news_articles.csv` (secondary) | one news article | 53,305 |

**Main task:** classify `crowd_level` (low, moderate, high) from time, place type, cell signal and router count.
**Other tasks:** cluster scans, find unusual scans, classify disruption headlines.

## Rebuild
```
pip install -r src/requirements.txt
./run_all.sh
```
`src/collect.py` (cloud download) and `src/deidentify.py` need the group's private files. All later steps start from `data/raw/`.

## Use it correctly
- Split by `visit_id`, never by row. Scans are about 2.5 seconds apart.
- Do not predict `crowd_level` from device counts, `density_per_100m2`, `exceeds_peak`, `mobility_state` or the static and moving counts. They come from the same total.
- `total_crowd_around_me` counts devices, not people.
- News labels come from keyword rules and have not yet been checked by people.

## Results (macro-F1)
| Model | New visits | 5-fold CV | Unseen areas |
|---|---|---|---|
| Majority class | 0.21 | 0.21 | 0.14 |
| Logistic regression | 0.68 | 0.46 | 0.30 |
| Decision tree | 0.51 | 0.57 | 0.18 |
| Random forest | 0.57 | 0.56 | 0.17 |

The models carry over to new visits but not to new areas. Scores vary between splits because there are only 68 visits.

See `datasheet.md`, `docs/data_dictionary.csv` and `ethics/anonymisation_note.md`.
