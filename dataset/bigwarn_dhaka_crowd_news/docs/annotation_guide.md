# News labelling guide

Two people label `labelling/annotator_1.csv` and `labelling/annotator_2.csv` **separately**. Do not discuss answers or open `labelling_key.csv` until both are finished.

For each row, read the headline and open the link if it is unclear. Write **one** label in `label`.

| Label | Use when the article reports |
|---|---|
| `gunfire` | shooting, bomb or cocktail blast |
| `murder` | killing, body found, stabbing, abduction, armed robbery |
| `fire` | a building, vehicle or area burning |
| `clash` | groups or police fighting, vandalism |
| `blockade` | a road, rail or ferry route blocked |
| `strike` | hartal or work stoppage |
| `procession` | rally, march, human chain |
| `accident` | road, rail or river crash |
| `waterlogging` | flooded streets |
| `power_outage` | loss of electricity |
| `none` | anything else |

## Rules
1. The event must be **recent and real**. Court verdicts, old cases, anniversaries, opinion and films are `none`.
2. If several fit, choose the one that most affects people nearby at that moment.
3. Outside Bangladesh is `none`.
4. Vehicle or boat collisions are `accident`, even when the Bangla word is সংঘর্ষ.

## Edge cases from this data
| Headline (short) | Label | Why |
|---|---|---|
| Launch and trawler collide in fog | `accident` | সংঘর্ষ here means a collision |
| Three get death penalty for Barishal family killing | `none` | court verdict |
| "Alo-2" tells a story of resilience | `none` | a feature, not a fire |
| Human chain for freelancers in Dinajpur | `procession` | public gathering |

When both are done, run `python3 src/agreement.py`. If kappa is below 0.60, discuss the differences, improve this guide and label a **new** sample.
