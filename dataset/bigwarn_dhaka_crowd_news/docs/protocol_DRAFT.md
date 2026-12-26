# Dataset Creation Protocol: DRAFT, NOT YET APPROVED

> Data in this folder were collected 11–26 December 2026. If approval came later, they must be declared as collected before approval (rubric section 7). Do not backdate this form.

| Item | Entry |
|---|---|
| Group ID and members | **TO FILL** |
| Working title | BigWarn Dhaka crowd scans and disruption news |
| Problem and task | Estimate how crowded a Dhaka location is from phone context signals. Task: classification of `crowd_level`. Secondary: clustering, outlier detection |
| Unit of observation | One phone scan |
| Attributes and target | See `data_dictionary.csv`; target `crowd_level` |
| Target size | At least 1,000 scans after cleaning. **Suggested:** at least 5 visits in each of 16 or more areas, because visits matter more than scans |
| Sources and permission | Group's own phones (consent form attached). News portals and Google News feeds (terms to be checked, see `ethics/source_permissions.csv`) |
| Population, frame, method, window | Public places in Dhaka. **Suggested:** stratify by area type (hub or not) and part of day. Window: **TO FILL** |
| Instruments | BigWarn Android app; `live_news_stream.py` |
| Labelling plan | `crowd_level` by fixed rule. News: 602 articles labelled independently by two people using `annotation_guide.md`; target Cohen's kappa 0.60 or more |
| Personal data | Collector's location; nearby device and Wi-Fi names. Removed as described in `ethics/anonymisation_note.md` |
| Pilot | **TO FILL.** 5–10% of target size. Check repeated readings, missing cell signal and GPS accuracy |
| Risks and fallback | One phone only: add at least two more phones. Portal blocks access: drop that portal |
| Planned licence | CC BY-NC 4.0 for the group's own data |
| Contribution of each member | **TO FILL** |

Course teacher signature and date: ______________________
