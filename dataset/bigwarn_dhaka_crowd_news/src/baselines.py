"""Baseline experiments. Writes results/baselines.csv and results/clusters.csv.

Crowd task: predict crowd_level WITHOUT the counts that define it. crowd_level is cut from
total_crowd_around_me = 1 + BLE + Wi-Fi phones, so those counts and everything computed from them
(static/moving devices, density, exceeds_peak, mobility_state) are left out to avoid leakage.
All folds are grouped by visit, because scans inside one visit are near copies.
"""
from pathlib import Path

import pandas as pd
from sklearn.cluster import KMeans
from sklearn.compose import make_column_transformer
from sklearn.dummy import DummyClassifier
from sklearn.ensemble import RandomForestClassifier
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import balanced_accuracy_score, f1_score, roc_auc_score, silhouette_score
from sklearn.model_selection import GroupKFold, StratifiedGroupKFold, cross_val_predict
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler
from sklearn.tree import DecisionTreeClassifier

ROOT = Path(__file__).resolve().parents[1]
PROC, RES = ROOT / "data/processed", ROOT / "results"
SEED = 42
NUM = ["hour_dhaka", "speed_kmh", "accuracy_m", "wifi_ap_count", "cell_rsrp_dbm", "cell_rsrq_db", "cell_load_percent", "cell_tower_count"]
CAT = ["part_of_day", "is_weekend", "is_major_hub"]
rows = []


def pipe(model):
    prep = make_column_transformer(
        (make_pipeline(SimpleImputer(strategy="median"), StandardScaler()), NUM),
        (OneHotEncoder(handle_unknown="ignore"), CAT))
    return make_pipeline(prep, model)


def score(task, model, protocol, y, pred, proba=None, classes=None):
    auc = None
    if proba is not None:
        auc = roc_auc_score(y, proba[:, 1]) if len(classes) == 2 else roc_auc_score(y, proba, multi_class="ovr", labels=classes)
    rows.append({"task": task, "model": model, "protocol": protocol, "n": len(y), "macro_f1": f1_score(y, pred, average="macro"),
                 "balanced_accuracy": balanced_accuracy_score(y, pred), "roc_auc": auc})


def crowd():
    train, test = pd.read_csv(PROC / "train.csv"), pd.read_csv(PROC / "test.csv")
    assert not set(train.visit_id) & set(test.visit_id), "a visit is in both splits"
    full, X = pd.concat([train, test], ignore_index=True), NUM + CAT
    models = {"majority class": DummyClassifier(),
              "logistic regression": LogisticRegression(max_iter=2000, class_weight="balanced"),
              "decision tree": DecisionTreeClassifier(max_depth=5, class_weight="balanced", random_state=SEED),
              "random forest": RandomForestClassifier(300, min_samples_leaf=5, class_weight="balanced", random_state=SEED, n_jobs=-1)}
    for name, model in models.items():
        m = pipe(model).fit(train[X], train.crowd_level)
        score("crowd_level", name, "held-out visits", test.crowd_level, m.predict(test[X]), m.predict_proba(test[X]), m.classes_)
        cv = StratifiedGroupKFold(5, shuffle=True, random_state=SEED)
        score("crowd_level", name, "5-fold CV on training visits", train.crowd_level,
              cross_val_predict(pipe(model), train[X], train.crowd_level, groups=train.visit_id, cv=cv))
        score("crowd_level", name, "unseen areas (5 area folds)", full.crowd_level,
              cross_val_predict(pipe(model), full[X], full.crowd_level, groups=full.area, cv=GroupKFold(5)))


def clusters():
    d = pd.read_csv(PROC / "crowd_scans.csv")
    feats = ["raw_ble_count", "wifi_mobile_count", "wifi_ap_count", "cell_load_percent", "static_percent", "speed_kmh"]
    Z = make_pipeline(SimpleImputer(strategy="median"), StandardScaler()).fit_transform(d[feats])
    out = []
    for k in range(2, 8):
        labels = KMeans(k, n_init=10, random_state=SEED).fit_predict(Z)
        out.append({"k": k, "silhouette": silhouette_score(Z, labels), "smallest_cluster": pd.Series(labels).value_counts().min()})
    pd.DataFrame(out).round(3).to_csv(RES / "clusters.csv", index=False)


def news():
    """is_disruption is a keyword-rule label, so this shows learnability of the RULE, not of the truth."""
    d = pd.read_csv(PROC / "news_articles.csv", usecols=["headline", "is_disruption", "ingested_at", "repeat_headline"])
    d = d[~d.repeat_headline].sort_values("ingested_at")
    cut = int(len(d) * .8)
    train, test = d.iloc[:cut], d.iloc[cut:]
    for name, model in {"majority class": DummyClassifier(), "TF-IDF + logistic regression": LogisticRegression(max_iter=1000, class_weight="balanced")}.items():
        m = make_pipeline(TfidfVectorizer(token_pattern=r"[^\s\W]+(?:[^\s]*[^\s\W])?", min_df=3, max_features=30000), model).fit(train.headline, train.is_disruption)
        score("news is_disruption (rule label)", name, "last 20% by time", test.is_disruption, m.predict(test.headline), m.predict_proba(test.headline), m.classes_)


if __name__ == "__main__":
    crowd(); clusters(); news()
    out = pd.DataFrame(rows).round(3)
    out.to_csv(RES / "baselines.csv", index=False)
    print(out.to_string(index=False)); print(pd.read_csv(RES / "clusters.csv").to_string(index=False))
