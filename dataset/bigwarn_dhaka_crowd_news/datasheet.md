# Datasheet

Follows the question groups in Gebru et al., "Datasheets for Datasets" (2021).

## Motivation
Road users in Dhaka have little open data on how crowded a place is right now, or whether a disruption is nearby. This dataset pairs phone-based crowd scans with disruption news. **Group to fill in:** members, course, funding.

## Composition
- **Crowd scans:** 3,844 collected, 3,159 after cleaning, from 68 visits to 16 Dhaka areas. Classes: 1,421 high, 966 moderate, 772 low.
- **News:** 53,305 articles from 44 portals (40,567 Bangla, 12,738 English); 3,170 are rule-tagged as disruptions.
- **Missing values:** cell signal where the phone sent none, and news counts for scans before 14 December, when a full 24 hours of news did not yet exist.

## Collection
- **Crowd:** the BigWarn Android app, open on a volunteer's phone, scans Bluetooth, Wi-Fi, cell signal and GPS about every 2.5 seconds and sends counts to the server.
- **News:** an automated collector reads portal pages and feeds. 29,699 records came through Google News feeds and have a headline only.
- **Sampling:** convenience sampling. The collector scanned places on their own route. It was not random or stratified.

## Cleaning
Counts and reasons are in `results/quality_audit.csv`. In short:
- 685 scans that exactly repeated the previous one were dropped.
- 9 hidden missing cell readings were set to missing.
- 29,699 publish times that were 6 hours early were corrected.
- 1 duplicate article was dropped.

High crowd counts were kept because they come from busy places.

## Known limits
1. **One phone made 99.7% of the scans.** Results may depend on that phone's radio.
2. **Mirpur-13 and Bashundhara hold 77% of scans.** Ten areas have only one or two visits.
3. **There is no head count to compare with.** `crowd_level` is a device-count level, and its cut-offs (10 and 25) are choices based on the app's rules.
4. **No scans on 16 December, and few late at night outside Mirpur-13.**
5. **News labels are unverified keyword matches.** Headline-only articles are tagged less often (3.5% against 9.1%).
6. **Models fail in unseen areas** (best macro-F1 0.30).

## Uses
Suitable for teaching, crowd-level classification, clustering and method studies. Not suitable for policing, tracking people, safety-critical decisions or claims about Dhaka as a whole.

## Distribution and maintenance
See `LICENSE`. **Group to fill in:** where it will be hosted, contact person, update plan.
