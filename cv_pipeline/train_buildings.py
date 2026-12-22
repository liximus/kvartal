"""Train compact classifiers from surveyed OSM examples with spatial validation.

Run python -m cv_pipeline.train_buildings --output /tmp/building_model.json
Only normalized network coefficients and aggregate counts are exported.
"""
from __future__ import annotations

import argparse
import json
import warnings
from collections import Counter
from pathlib import Path

import numpy as np
from sklearn.exceptions import ConvergenceWarning
from sklearn.neural_network import MLPClassifier
from sklearn.preprocessing import StandardScaler

from data_core.audit import paths
from data_core.fusion.building_model import VERSION, features


def split(cx, cy):
    # Adjacent blocks of 3 x 3 chunks stay together. The final test partition
    # does not participate in fitting, early stopping or threshold selection.
    return ((cx//3)*17+(cy//3)*31+4) % 10


def fit(x, y, folds, task):
    train = folds < 7
    calibration = folds == 7
    test = folds >= 8
    scale = StandardScaler().fit(x[train])
    data = scale.transform(x)
    net = MLPClassifier(hidden_layer_sizes=(32, 16), random_state=17, early_stopping=True,
                        max_iter=160, n_iter_no_change=14, alpha=.025, learning_rate_init=.003)
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', ConvergenceWarning)
        net.fit(data[train], y[train])
    prob = net.predict_proba(data)
    scores = prob.max(axis=1)
    predicted = net.classes_[prob.argmax(axis=1)]
    correct = y == predicted
    limits, accepted = {}, np.zeros(len(y), dtype=bool)
    for name in net.classes_:
        for t in (.76, .8, .84, .88, .92, .95, .97, .99):
            select = (scores >= t) & (predicted == name)
            cal = select & calibration
            if (cal.sum() >= 22 and correct[cal].mean() >= .88 and name != 'other'
                    and (task != 'levels' or name in ('1','2','3','4','5','9','12','14','16','17'))):
                limits[str(name)] = t
                accepted |= select
                break
    chosen = test & accepted
    metrics = dict(train=int(train.sum()), calibration=int(calibration.sum()), test=int(test.sum()),
                   accepted=int(chosen.sum()), correct=int(correct[chosen].sum()))
    print(task, metrics, limits, Counter(predicted[chosen]), flush=True)
    return dict(mean=scale.mean_.tolist(), scale=scale.scale_.tolist(), classes=net.classes_.tolist(),
                layers=[[w.round(7).tolist(), b.round(7).tolist()] for w, b in zip(net.coefs_, net.intercepts_)],
                limits=limits, validation=metrics)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    rows = {'type': [], 'levels': []}
    for path in paths():
        t = json.loads(path.read_bytes())
        if not t['buildings']:
            continue
        x1, x2, types, levels = features(t)
        fold = split(t['chunk']['cx'], t['chunk']['cy'])
        for i, b in enumerate(t['buildings']):
            p = b['passport']
            if (b['geometry_source'] != 'osm' or p.get('landmark') or len(b['sections']) != 1
                    or b['sections'][0].get('part_id') or b['sections'][0]['base_m'] > .01):
                continue
            if p.get('type_source') == 'osm':
                rows['type'].append((x1[i], types[i] or 'other', fold))
            if p.get('levels_source') == 'osm':
                n = int(levels[i])
                rows['levels'].append((x2[i], str(n) if n <= 17 else 'other', fold))
    models = {}
    for task, records in rows.items():
        x, y, folds = map(np.asarray, zip(*records))
        models[task] = fit(x,y,folds,task)
        if task == 'type':
            # The last column is the building's surveyed floor count. Train
            # independently without it instead of treating missing as zero.
            models['type_no_levels'] = fit(x[:, :-1],y,folds,'type_no_levels')
    args.output.write_text(json.dumps(dict(version=VERSION, models=models), separators=(',', ':'))+'\n')


if __name__ == "__main__":
    main()
